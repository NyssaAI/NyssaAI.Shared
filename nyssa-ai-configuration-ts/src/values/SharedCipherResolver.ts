// Responsibility: Define the shared-namespace AES-256-GCM cipher resolver callback contract.
// Public interface:
// `-- SharedCipherResolver
//     `-- call(namespace, createIfMissing)

import type { Result } from "@nyssa-ai/result";
import type { IConfigurationCipher } from "../encryption/IConfigurationCipher.js";

/**
 * Resolves an AES-256-GCM cipher for a shared namespace, returning null when the namespace is not shared
 * or when read-only resolution finds no provisioned shared key yet.
 */
export type SharedCipherResolver = (
  namespace: string,
  createIfMissing: boolean
) => Promise<Result<IConfigurationCipher | null>>;
