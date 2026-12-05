// Responsibility: Instantiate and wrap configured external vault providers and extract credential/OAuth wiring maps.
// Public interface:
// `-- ManifestVaultBuilder
//     `-- buildProviders(effectiveVaults, options, sharedSecretCache, resolveCredential)

import { fail, ok, type Result } from "@nyssa-ai/result";
import type { ConfigurationOptions } from "../ConfigurationOptions.js";
import type { VaultOptions } from "./VaultOptions.js";
import type { OAuthOptions } from "../oauth/OAuthOptions.js";
import type { IVaultProvider } from "../vault/IVaultProvider.js";
import type { IVaultProviderFactory } from "../vault/IVaultProviderFactory.js";
import type { SecretCache } from "../vault/SecretCache.js";
import { VaultProviderCaching } from "../vault/VaultProviderCaching.js";
import { VaultProviderFactoryBitwarden } from "../vault/bitwarden/VaultProviderFactoryBitwarden.js";

/**
 * Instantiates registered vault providers, wraps them in caching decorators, and resolves OAuth credential bindings.
 */
export class ManifestVaultBuilder {
  public static buildProviders(
    effectiveVaults: ReadonlyMap<string, VaultOptions>,
    options: ConfigurationOptions,
    sharedSecretCache: SecretCache,
    resolveCredential: (vaultName: string, signal?: AbortSignal) => Promise<Result<string>>
  ): Result<{
    readonly vaultProviders: Map<string, IVaultProvider>;
    readonly vaultCredentials: Map<string, { readonly namespace: string; readonly key: string }>;
    readonly vaultAuth: Map<
      string,
      { readonly namespace: string; readonly key: string; readonly options?: OAuthOptions | undefined }
    >;
  }> {
    const vaultProviders = new Map<string, IVaultProvider>();
    const vaultCredentials = new Map<string, { readonly namespace: string; readonly key: string }>();
    const vaultAuth = new Map<
      string,
      { readonly namespace: string; readonly key: string; readonly options?: OAuthOptions | undefined }
    >();

    const factories = options.vaultFactories ?? [];

    for (const effectiveVault of effectiveVaults.values()) {
      if (effectiveVault.credential !== undefined && effectiveVault.credential.trim().length > 0) {
        const cleanedCred = effectiveVault.credential.startsWith("oauth://")
          ? effectiveVault.credential.slice("oauth://".length)
          : effectiveVault.credential;
        const parts = cleanedCred.split("/");
        vaultCredentials.set(effectiveVault.name, { namespace: parts[0]!, key: parts[1]! });
      }

      let matchingFactory: IVaultProviderFactory | undefined = factories.find((f) => f.kind === effectiveVault.kind);
      if (
        !matchingFactory &&
        (effectiveVault.kind === VaultProviderFactoryBitwarden.DEFAULT_KIND ||
          effectiveVault.kind === VaultProviderFactoryBitwarden.SHORT_KIND ||
          effectiveVault.kind === VaultProviderFactoryBitwarden.LEGACY_KIND)
      ) {
        matchingFactory = new VaultProviderFactoryBitwarden(effectiveVault.kind);
      }
      if (!matchingFactory) {
        return fail(`No IVaultProviderFactory registered for vault kind '${effectiveVault.kind}'.`, "Validation");
      }

      const normalizedVault: VaultOptions = {
        ...effectiveVault,
        settings: effectiveVault.settings ?? {},
        secrets: effectiveVault.secrets ?? {}
      };
      const vaultName = normalizedVault.name;
      const providerRes = matchingFactory.create(normalizedVault, (sig) => resolveCredential(vaultName, sig));
      if (!providerRes.ok) return providerRes;

      const wrappedProvider = VaultProviderCaching.wrap(
        providerRes.value,
        normalizedVault,
        sharedSecretCache,
        options.clock
      );
      if (!wrappedProvider.ok) return wrappedProvider;

      vaultProviders.set(vaultName, wrappedProvider.value);

      const credAddress = vaultCredentials.get(vaultName);
      if (credAddress !== undefined) {
        let authOpts: OAuthOptions | undefined;
        if (matchingFactory.authorization) {
          const authRes = matchingFactory.authorization(normalizedVault);
          if (!authRes.ok) return authRes;
          authOpts = authRes.value;
        }
        vaultAuth.set(vaultName, {
          namespace: credAddress.namespace,
          key: credAddress.key,
          ...(authOpts !== undefined ? { options: authOpts } : {})
        });
      }
    }

    return ok({ vaultProviders, vaultCredentials, vaultAuth });
  }
}
