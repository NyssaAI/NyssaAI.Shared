// Responsibility: Export the public surface of @nyssa-ai/configuration.
// Public interface:
// +-- CloudKeyVaultBitwarden
// +-- CloudKeyVaultCaching
// +-- ConfigurationClient
// +-- ConfigurationManifestAdmin
// +-- ConfigurationManifestReader
// +-- ConfigurationManifestWriter
// +-- ConfigurationStore
// +-- InMemoryKeyring
// +-- KeyringDefault
// +-- KeyringOsPlatform
// +-- KeyringProtectedFile
// +-- KeyringSystemdCreds
// +-- SecretCacheInMemory
// +-- VaultProviderBitwarden
// +-- VaultProviderCaching
// +-- VaultProviderFactoryBitwarden
// `-- index

import { ConfigurationClient as ConfigurationClientClass } from "./ConfigurationClient.js";
import { InMemoryKeyring as InMemoryKeyringClass } from "./keyring/InMemoryKeyring.js";
import { KeyringDefault as KeyringDefaultClass } from "./keyring/KeyringDefault.js";
import { KeyringOsPlatform as KeyringOsPlatformClass } from "./keyring/KeyringOsPlatform.js";
import { KeyringProtectedFile as KeyringProtectedFileClass } from "./keyring/KeyringProtectedFile.js";
import { KeyringSystemdCreds as KeyringSystemdCredsClass } from "./keyring/KeyringSystemdCreds.js";
import { ConfigurationManifestAdmin as ConfigurationManifestAdminClass } from "./manifest/ConfigurationManifestAdmin.js";
import { ConfigurationManifestReader as ConfigurationManifestReaderClass } from "./manifest/ConfigurationManifestReader.js";
import { ConfigurationManifestWriter as ConfigurationManifestWriterClass } from "./manifest/ConfigurationManifestWriter.js";
import { ConfigurationStore as ConfigurationStoreClass } from "./values/ConfigurationStore.js";
import { SecretCacheInMemory as SecretCacheInMemoryClass } from "./vault/SecretCacheInMemory.js";
import { VaultProviderCaching as VaultProviderCachingClass } from "./vault/VaultProviderCaching.js";
import { VaultProviderBitwarden as VaultProviderBitwardenClass } from "./vault/bitwarden/VaultProviderBitwarden.js";
import { VaultProviderFactoryBitwarden as VaultProviderFactoryBitwardenClass } from "./vault/bitwarden/VaultProviderFactoryBitwarden.js";

/** Primary configuration client orchestrating manifest, keyring, vaults, OAuth, and namespace documents. */
export const ConfigurationClient = ConfigurationClientClass;

/** Administrative operations for reading manifest metadata, health, vault scanning, and shared namespaces. */
export const ConfigurationManifestAdmin = ConfigurationManifestAdminClass;

/** Configuration manifest reader and validator. */
export const ConfigurationManifestReader = ConfigurationManifestReaderClass;

/** Atomic cross-process configuration manifest writer. */
export const ConfigurationManifestWriter = ConfigurationManifestWriterClass;

/** Underlying namespace document and provider store. */
export const ConfigurationStore = ConfigurationStoreClass;

/** In-memory keyring implementation for isolated tests. */
export const InMemoryKeyring = InMemoryKeyringClass;

/** Default master-key generation and validation helper. */
export const KeyringDefault = KeyringDefaultClass;

/** OS platform keyring adapter. */
export const KeyringOsPlatform = KeyringOsPlatformClass;

/** Protected local file keyring adapter for headless environments. */
export const KeyringProtectedFile = KeyringProtectedFileClass;

/** systemd credentials keyring adapter. */
export const KeyringSystemdCreds = KeyringSystemdCredsClass;

/** Process-local in-memory secret cache with TTL expiration. */
export const SecretCacheInMemory = SecretCacheInMemoryClass;

/** Caching decorator for external cloud key vault providers. */
export const VaultProviderCaching = VaultProviderCachingClass;

/** Cross-language parity alias for VaultProviderCaching. */
export const CloudKeyVaultCaching = VaultProviderCachingClass;

/** External cloud key vault provider backed by Bitwarden Secrets Manager (`bws`). */
export const VaultProviderBitwarden = VaultProviderBitwardenClass;

/** Cross-language parity alias for VaultProviderBitwarden. */
export const CloudKeyVaultBitwarden = VaultProviderBitwardenClass;

/** Factory constructing VaultProviderBitwarden instances from VaultOptions. */
export const VaultProviderFactoryBitwarden = VaultProviderFactoryBitwardenClass;

/** Package barrel index reference. */
export const index = ConfigurationClientClass;
