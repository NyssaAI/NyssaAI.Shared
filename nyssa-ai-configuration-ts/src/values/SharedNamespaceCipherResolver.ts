// Responsibility: Lazily resolve per-namespace AES-256-GCM ciphers for opted-in sharedNamespaces and seal/open entries with legacy app-cipher fallback.
// Public interface:
// `-- SharedNamespaceCipherResolver
//     +-- createResolver(sharedNamespaces, keyring)
//     +-- openAesLocalValue(appCipher, sharedCipherResolver, ciphertext, namespace, key)
//     `-- sealAesLocalValue(appCipher, sharedCipherResolver, plaintext, namespace, key)

import { Error as ResultError, ok, fail, type Result } from "@nyssa-ai/result";
import { ConfigurationCipherAesGcm } from "../encryption/ConfigurationCipherAesGcm.js";
import type { IConfigurationCipher } from "../encryption/IConfigurationCipher.js";
import type { IKeyring } from "../keyring/IKeyring.js";
import { KeyringDefault } from "../keyring/KeyringDefault.js";
import type { SharedCipherResolver } from "./SharedCipherResolver.js";

/**
 * Resolves shared-namespace keyring custody slots (`_shared/<namespace>`) and seals/opens `aesLocal` values
 * using `shared/<namespace>` AAD with read fallback to the caller's application cipher.
 */
export class SharedNamespaceCipherResolver {
  public static createResolver(sharedNamespaces: ReadonlySet<string>, keyring: IKeyring): SharedCipherResolver {
    return async (namespace: string, createIfMissing: boolean): Promise<Result<IConfigurationCipher | null>> => {
      if (!sharedNamespaces.has(namespace)) {
        return ok(null);
      }

      const sharedAccount = `_shared/${namespace}`;
      let keyBuf: Buffer;

      if (createIfMissing) {
        const keyRes = await KeyringDefault.getOrCreateKey(sharedAccount, keyring);
        if (!keyRes.ok) {
          return fail(this.keyUnavailable(namespace, sharedAccount, keyRes.message, keyRes.category));
        }
        keyBuf = keyRes.value;
      } else {
        const keyRes = await KeyringDefault.getKey(sharedAccount, keyring);
        if (!keyRes.ok) {
          return fail(this.keyUnavailable(namespace, sharedAccount, keyRes.message, keyRes.category));
        }
        if (keyRes.value === null) {
          return ok(null);
        }
        keyBuf = keyRes.value;
      }

      try {
        const cipherRes = ConfigurationCipherAesGcm.create(keyBuf);
        return cipherRes.ok ? ok(cipherRes.value) : cipherRes;
      } finally {
        keyBuf.fill(0);
      }
    };
  }

  public static async sealAesLocalValue(
    appCipher: IConfigurationCipher | undefined,
    sharedCipherResolver: SharedCipherResolver | undefined,
    plaintext: string,
    namespace: string,
    key: string
  ): Promise<Result<string>> {
    if (!appCipher) {
      return fail("Cannot encrypt entry: no cipher configured.", "Unavailable");
    }

    if (sharedCipherResolver !== undefined) {
      const sharedRes = await sharedCipherResolver(namespace, true);
      if (!sharedRes.ok) return sharedRes;
      if (sharedRes.value !== null) {
        return sharedRes.value.seal(plaintext, `shared/${namespace}`, key);
      }
    }

    return appCipher.seal(plaintext, namespace, key);
  }

  public static async openAesLocalValue(
    appCipher: IConfigurationCipher | undefined,
    sharedCipherResolver: SharedCipherResolver | undefined,
    ciphertext: string,
    namespace: string,
    key: string
  ): Promise<Result<string>> {
    if (!appCipher) {
      return fail("Cannot decrypt entry: no cipher configured.", "Unavailable");
    }

    if (sharedCipherResolver !== undefined) {
      const sharedRes = await sharedCipherResolver(namespace, false);
      if (!sharedRes.ok) return sharedRes;
      if (sharedRes.value !== null) {
        const opened = sharedRes.value.open(ciphertext, `shared/${namespace}`, key);
        if (opened.ok) return opened;
        const fallback = appCipher.open(ciphertext, namespace, key);
        return fallback.ok ? fallback : opened;
      }
    }

    return appCipher.open(ciphertext, namespace, key);
  }

  private static keyUnavailable(
    scopeName: string,
    keyAccount: string,
    causeMessage: string,
    category: string | undefined
  ): ResultError {
    return ResultError.fromMessages(
      "The application's encryption key is not available.",
      `configuration: the encryption key for '${scopeName}' at keyring service '${KeyringDefault.SERVICE_NAME}', entry '${keyAccount}' could not be obtained: ${causeMessage}; the application needs a reachable credential store`,
      category ?? "Unavailable"
    );
  }
}
