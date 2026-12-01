// Responsibility: External cloud key vault provider backed by the Bitwarden Secrets Manager CLI (bws).
// Public interface:
// `-- VaultProviderBitwarden
//     +-- ACCESS_TOKEN_ENV
//     +-- DEFAULT_BINARY
//     +-- ORGANIZATION_ID_ENV
//     +-- SERVER_URL_ENV
//     +-- deleteSecret(secretName, signal)
//     +-- deleteSecretById(secretId, signal)
//     +-- getSecret(secretName, signal)
//     +-- listSecrets(signal)
//     +-- name
//     +-- new(options, getCredential, commandRunner)
//     +-- recovery
//     +-- renameSecret(secretId, newKey, signal)
//     +-- setSecret(secretName, secretValue, signal)
//     `-- setSecretListedCallback(callback)

import { ok, fail, type Result } from "@nyssa-ai/result";
import type { VaultOptions } from "../../manifest/VaultOptions.js";
import type { ConfigurationRemoval } from "../../values/ConfigurationRemoval.js";
import type { IVaultProvider } from "../IVaultProvider.js";
import type { CloudKeyVaultRecovery } from "../CloudKeyVaultRecovery.js";
import type { VaultSecretMetadata } from "../VaultSecretMetadata.js";
import type { BwsSecretEntry } from "./Types.js";
import { defaultBwsCommandRunner, type BwsCommandRunner } from "./BwsCommandRunner.js";

/**
 * VaultProviderBitwarden implements IVaultProvider by invoking the Bitwarden Secrets Manager CLI (`bws`).
 */
export class VaultProviderBitwarden {
  public static readonly DEFAULT_BINARY = "bws";
  public static readonly ACCESS_TOKEN_ENV = "BWS_ACCESS_TOKEN";
  public static readonly ORGANIZATION_ID_ENV = "BWS_ORGANIZATION_ID";
  public static readonly SERVER_URL_ENV = "BWS_SERVER_URL";

  public readonly name: string;
  public readonly recovery: CloudKeyVaultRecovery | undefined = undefined;

  private readonly _projectId: string | undefined;
  private readonly _organizationId: string | undefined;
  private readonly _serverUrl: string | undefined;
  private readonly _binaryPath: string;
  private readonly _staticAccessToken: string | undefined;
  private readonly _hasCredential: boolean;
  private readonly _getCredential: ((signal?: AbortSignal) => Promise<Result<string>>) | undefined;
  private readonly _runner: BwsCommandRunner;
  private _onSecretListed: ((secretKey: string, secretValue: string) => void) | undefined;

  public constructor(
    options: VaultOptions,
    getCredential?: (signal?: AbortSignal) => Promise<Result<string>>,
    commandRunner?: BwsCommandRunner
  ) {
    this.name = options.name;
    const settings = options.settings ?? {};
    const secrets = options.secrets ?? {};
    this._projectId = VaultProviderBitwarden.readNonBlank(settings["projectId"]);
    this._organizationId = VaultProviderBitwarden.readNonBlank(settings["organizationId"]);
    this._serverUrl =
      VaultProviderBitwarden.readNonBlank(options.endpoint) ??
      VaultProviderBitwarden.readNonBlank(settings["serverUrl"]) ??
      VaultProviderBitwarden.readNonBlank(settings["apiUrl"]);
    this._binaryPath =
      VaultProviderBitwarden.readNonBlank(settings["cliPath"]) ??
      VaultProviderBitwarden.readNonBlank(settings["bwsCliPath"]) ??
      VaultProviderBitwarden.DEFAULT_BINARY;
    this._staticAccessToken =
      VaultProviderBitwarden.readNonBlank(secrets["accessToken"]) ??
      VaultProviderBitwarden.readNonBlank(secrets["machineAccessToken"]);
    this._hasCredential =
      VaultProviderBitwarden.readNonBlank(options.credential) !== undefined && getCredential !== undefined;
    this._getCredential = getCredential;
    this._runner = commandRunner ?? defaultBwsCommandRunner;
  }

  public setSecretListedCallback(callback: ((secretKey: string, secretValue: string) => void) | undefined): void {
    this._onSecretListed = callback;
  }

  public async getSecret(secretName: string, signal?: AbortSignal): Promise<Result<string>> {
    signal?.throwIfAborted();
    const envRes = await this.resolveEnvironment(signal);
    if (!envRes.ok) return envRes;

    const listRes = await this.fetchSecretEntries(envRes.value, signal);
    if (!listRes.ok) return listRes;

    this.notifyListedSecrets(listRes.value);
    const match = VaultProviderBitwarden.findMatchingItem(listRes.value, secretName);
    if (!match || !match.id) {
      return fail(
        `vault: '${secretName}' was not found in Bitwarden Secrets Manager provider '${this.name}'`,
        "NotFound"
      );
    }

    if (typeof match.value === "string") {
      return ok(match.value);
    }

    const outRes = await this._runner(
      this._binaryPath,
      ["secret", "get", match.id, "--output", "json"],
      envRes.value,
      signal
    );
    if (!outRes.ok) return outRes;

    try {
      const parsed = JSON.parse(outRes.value) as BwsSecretEntry;
      if (typeof parsed?.value !== "string") {
        return fail(`vault: '${this.name}' returned a secret payload without a string value.`, "Unavailable");
      }
      return ok(parsed.value);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return fail(`vault: '${this.name}' returned invalid JSON: ${msg}`, "Unavailable");
    }
  }

  public async setSecret(secretName: string, secretValue: string, signal?: AbortSignal): Promise<Result<void>> {
    signal?.throwIfAborted();
    const envRes = await this.resolveEnvironment(signal);
    if (!envRes.ok) return envRes;

    const listRes = await this.fetchSecretEntries(envRes.value, signal);
    if (!listRes.ok) return listRes;

    const existing = VaultProviderBitwarden.findMatchingItem(listRes.value, secretName);
    let args: readonly string[];
    if (existing?.id) {
      args = ["secret", "edit", existing.id, "--value", secretValue, "--output", "json"];
    } else {
      if (!this._projectId) {
        return fail(
          `vault: '${this.name}' requires settings['projectId'] to create secrets in Bitwarden Secrets Manager.`,
          "Validation"
        );
      }
      args = ["secret", "create", secretName, secretValue, this._projectId, "--output", "json"];
    }

    const writeRes = await this._runner(this._binaryPath, args, envRes.value, signal);
    return writeRes.ok ? ok(undefined) : writeRes;
  }

  public async deleteSecret(
    secretName: string,
    signal?: AbortSignal
  ): Promise<Result<{ readonly deleted: boolean; readonly retained: boolean }>> {
    signal?.throwIfAborted();
    const envRes = await this.resolveEnvironment(signal);
    if (!envRes.ok) return envRes;

    const listRes = await this.fetchSecretEntries(envRes.value, signal);
    if (!listRes.ok) return listRes;

    const existing = VaultProviderBitwarden.findMatchingItem(listRes.value, secretName);
    if (!existing?.id) {
      return ok({ deleted: false, retained: false });
    }

    const delRes = await this._runner(this._binaryPath, ["secret", "delete", existing.id], envRes.value, signal);
    return delRes.ok ? ok({ deleted: true, retained: false }) : delRes;
  }

  /** Lists non-sensitive secret metadata in Bitwarden Secrets Manager sorted by ordinal key without exposing values. */
  public async listSecrets(signal?: AbortSignal): Promise<Result<readonly VaultSecretMetadata[]>> {
    signal?.throwIfAborted();
    const envRes = await this.resolveEnvironment(signal);
    if (!envRes.ok) return envRes;

    const listRes = await this.fetchSecretEntries(envRes.value, signal);
    if (!listRes.ok) return listRes;

    const metadata: VaultSecretMetadata[] = [];
    for (const item of listRes.value) {
      const rawId = typeof item.id === "string" ? item.id.trim() : "";
      const rawKeyCandidate = typeof item.key === "string" ? item.key : item.slug;
      const rawKey = typeof rawKeyCandidate === "string" ? rawKeyCandidate.trim() : "";
      if (rawId.length === 0 || rawKey.length === 0) continue;

      let projId: string | undefined;
      if ("projectId" in item || "project_id" in item) {
        const candidate = "projectId" in item ? item.projectId : item.project_id;
        projId = typeof candidate === "string" && candidate.trim().length > 0 ? candidate.trim() : undefined;
      } else {
        projId = this._projectId;
      }

      metadata.push({
        id: rawId,
        key: rawKey,
        ...(projId !== undefined ? { projectId: projId } : {})
      });
    }

    metadata.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return ok(metadata);
  }

  /** Renames a secret's key in place by its Bitwarden UUID without reading or altering its secret value. */
  public async renameSecret(secretId: string, newKey: string, signal?: AbortSignal): Promise<Result<void>> {
    signal?.throwIfAborted();
    if (VaultProviderBitwarden.isBlankOrControl(secretId)) {
      return fail(`vault: '${this.name}' secretId must not be blank or contain control characters`, "Validation");
    }
    if (VaultProviderBitwarden.isBlankOrControl(newKey)) {
      return fail(`vault: '${this.name}' newKey must not be blank or contain control characters`, "Validation");
    }

    const envRes = await this.resolveEnvironment(signal);
    if (!envRes.ok) return envRes;

    const edited = await this._runner(
      this._binaryPath,
      ["secret", "edit", "--key", newKey.trim(), "--output", "none", secretId.trim()],
      envRes.value,
      signal
    );
    return edited.ok ? ok(undefined) : edited;
  }

  /** Deletes a secret directly by its Bitwarden UUID and reports no remote retention. */
  public async deleteSecretById(secretId: string, signal?: AbortSignal): Promise<Result<ConfigurationRemoval>> {
    signal?.throwIfAborted();
    if (VaultProviderBitwarden.isBlankOrControl(secretId)) {
      return fail(`vault: '${this.name}' secretId must not be blank or contain control characters`, "Validation");
    }

    const envRes = await this.resolveEnvironment(signal);
    if (!envRes.ok) return envRes;

    const deleted = await this._runner(this._binaryPath, ["secret", "delete", secretId.trim()], envRes.value, signal);
    return deleted.ok ? ok({ remoteValueRemains: false }) : deleted;
  }

  private notifyListedSecrets(items: readonly BwsSecretEntry[]): void {
    const callback = this._onSecretListed;
    if (!callback) return;
    for (const item of items) {
      if (typeof item.value !== "string") continue;
      if (typeof item.id === "string" && item.id.trim().length > 0) {
        callback(item.id.trim(), item.value);
      }
      const rawKey = item.key ?? item.slug;
      if (typeof rawKey === "string" && rawKey.trim().length > 0) {
        const trimmed = rawKey.trim();
        callback(trimmed, item.value);
        if (trimmed.includes(".") && !trimmed.includes("/")) {
          callback(trimmed.replace(".", "/"), item.value);
        }
      }
    }
  }

  private async resolveEnvironment(signal?: AbortSignal): Promise<Result<Readonly<Record<string, string>>>> {
    let token = this._staticAccessToken;
    if (this._hasCredential && this._getCredential) {
      const credRes = await this._getCredential(signal);
      if (!credRes.ok) return credRes;
      token = credRes.value;
    }

    if (!token || token.trim().length === 0) {
      return fail(
        `vault: '${this.name}' requires either keyVault.credential or secrets['accessToken'].`,
        "Validation"
      );
    }

    const env: Record<string, string> = { [VaultProviderBitwarden.ACCESS_TOKEN_ENV]: token };
    if (this._organizationId) env[VaultProviderBitwarden.ORGANIZATION_ID_ENV] = this._organizationId;
    if (this._serverUrl) env[VaultProviderBitwarden.SERVER_URL_ENV] = this._serverUrl;
    return ok(env);
  }

  private async fetchSecretEntries(
    env: Readonly<Record<string, string>>,
    signal?: AbortSignal
  ): Promise<Result<readonly BwsSecretEntry[]>> {
    const args = this._projectId
      ? ["secret", "list", this._projectId, "--output", "json"]
      : ["secret", "list", "--output", "json"];
    const res = await this._runner(this._binaryPath, args, env, signal);
    if (!res.ok) {
      if (res.message.includes("404") && res.message.toLowerCase().includes("not found")) {
        return ok([]);
      }
      return res;
    }

    try {
      const parsed = JSON.parse(res.value) as unknown;
      if (!Array.isArray(parsed)) {
        return fail(`vault: '${this.name}' returned non-array JSON for secret list.`, "Unavailable");
      }
      return ok(parsed as readonly BwsSecretEntry[]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return fail(`vault: '${this.name}' returned invalid JSON for secret list: ${msg}`, "Unavailable");
    }
  }

  private static findMatchingItem(items: readonly BwsSecretEntry[], secretName: string): BwsSecretEntry | undefined {
    const dotName = secretName.replace("/", ".");
    return items.find((item) => {
      const resolvedKey = item.key ?? item.slug ?? "";
      return resolvedKey === secretName || resolvedKey === dotName || item.id === secretName;
    });
  }

  private static readNonBlank(value?: string): string | undefined {
    const trimmed = value?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  private static isBlankOrControl(value: string): boolean {
    if (!value || value.trim().length === 0) return true;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
    }
    return false;
  }
}

const _typeCheck: IVaultProvider = null as unknown as VaultProviderBitwarden;
void _typeCheck;
