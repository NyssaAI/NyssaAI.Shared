# Responsibility: Define immutable manifest, vault option, bootstrap option, and manifest-admin metadata structures.
# Public interface:
# +-- ApplicationManifestEntry
# |   +-- configuration_directory
# |   +-- effective_use_broker
# |   +-- lock_timeout_ms
# |   +-- namespace_files
# |   +-- shared_namespaces
# |   `-- use_broker
# +-- BootstrapOptions
# |   +-- allow_local_manifest_discovery
# |   +-- application_name
# |   +-- auto_provision_application
# |   +-- bypass_broker
# |   +-- configuration_directory
# |   +-- home_directory
# |   +-- key_vault
# |   +-- key_vaults
# |   +-- lock_timeout_ms
# |   +-- manifest_path
# |   +-- runtime_root
# |   `-- systemd_credential_name
# +-- ConfigurationManifestDocument
# |   +-- applications
# |   +-- broker
# |   +-- key_vaults
# |   +-- namespace_registry
# |   `-- version
# +-- ManifestApplicationInfo
# |   +-- configuration_directory
# |   +-- effective_use_broker
# |   +-- lock_timeout_ms
# |   +-- name
# |   +-- shared_namespaces
# |   `-- use_broker
# +-- ManifestBrokerInfo
# |   +-- endpoint
# |   `-- is_enabled
# +-- ManifestHealthReport
# |   +-- application_count
# |   +-- exists
# |   +-- is_private_file
# |   +-- issues
# |   +-- manifest_path
# |   +-- shared_namespace_count
# |   `-- vault_count
# +-- ManifestNamespaceInfo
# |   +-- exists_on_disk
# |   +-- is_shared
# |   `-- namespace
# +-- ManifestSecretEnvelope
# |   +-- encrypted
# |   +-- provider
# |   `-- value
# +-- ManifestSnapshot
# |   +-- applications
# |   +-- broker
# |   +-- key_vaults
# |   `-- namespace_registry
# +-- ManifestVaultInfo
# |   +-- cache_ttl_seconds
# |   +-- credential
# |   +-- endpoint
# |   +-- kind
# |   +-- name
# |   +-- secret_key_names
# |   `-- settings
# +-- VaultManifestEntry
# |   +-- cache_ttl_seconds
# |   +-- credential
# |   +-- endpoint
# |   +-- kind
# |   +-- name
# |   +-- secrets
# |   `-- settings
# `-- VaultOptions
#     +-- cache_ttl_seconds
#     +-- credential
#     +-- endpoint
#     +-- kind
#     +-- name
#     +-- secrets
#     `-- settings
"""Manifest and bootstrap option data structures."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class ManifestSecretEnvelope:
    """Encrypted FormatVersion 2 secret envelope stored under keyVaults.<name>.secrets in config-manifest.json."""

    value: str = field(repr=False)
    encrypted: bool = True
    provider: str = "aesLocal"


@dataclass(frozen=True, slots=True)
class VaultManifestEntry:
    """Parsed root keyVaults.<name> entry in config-manifest.json with encrypted secret envelopes."""

    name: str
    kind: str
    endpoint: str | None = None
    credential: str | None = None
    settings: Mapping[str, str] = field(default_factory=dict)
    secrets: Mapping[str, ManifestSecretEnvelope] = field(default_factory=dict, repr=False)
    cache_ttl_seconds: int | None = None


@dataclass(frozen=True, slots=True)
class VaultOptions:
    """Configuration options for an external cloud key vault provider (secrets omitted from repr)."""

    name: str
    kind: str
    endpoint: str | None = None
    credential: str | None = None
    settings: Mapping[str, str] = field(default_factory=dict)
    secrets: Mapping[str, str] = field(default_factory=dict, repr=False)
    cache_ttl_seconds: int | None = None


@dataclass(frozen=True, slots=True)
class ManifestBrokerInfo:
    """Configuration broker settings in config-manifest.json."""

    is_enabled: bool = False
    endpoint: str | None = None


@dataclass(frozen=True, slots=True)
class ApplicationManifestEntry:

    configuration_directory: str
    use_broker: bool | None = None
    effective_use_broker: bool = False
    lock_timeout_ms: int = 10000
    namespace_files: Mapping[str, str] = field(default_factory=dict)
    shared_namespaces: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ConfigurationManifestDocument:
    """Parsed version 1 configuration manifest document."""

    version: int = 1
    broker: ManifestBrokerInfo = field(default_factory=ManifestBrokerInfo)
    applications: Mapping[str, ApplicationManifestEntry] = field(default_factory=dict)
    key_vaults: Mapping[str, VaultManifestEntry] = field(default_factory=dict)
    namespace_registry: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class ManifestApplicationInfo:
    """Non-sensitive metadata describing one application entry in a configuration manifest."""

    name: str
    configuration_directory: str
    use_broker: bool | None = None
    effective_use_broker: bool = False
    lock_timeout_ms: int | None = None
    shared_namespaces: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ManifestVaultInfo:
    """Non-sensitive metadata describing a shared root keyVaults entry without exposing secret values."""

    name: str
    kind: str
    endpoint: str | None = None
    credential: str | None = None
    cache_ttl_seconds: int | None = None
    settings: Mapping[str, str] = field(default_factory=dict)
    secret_key_names: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ManifestNamespaceInfo:
    """Non-sensitive summary of a configuration namespace belonging to or shared with an application."""

    namespace: str
    is_shared: bool = False
    exists_on_disk: bool = False


@dataclass(frozen=True, slots=True)
class ManifestSnapshot:
    """Read-only snapshot of a configuration manifest's non-sensitive metadata."""

    applications: tuple[ManifestApplicationInfo, ...] = ()
    broker: ManifestBrokerInfo = field(default_factory=ManifestBrokerInfo)
    key_vaults: tuple[ManifestVaultInfo, ...] = ()
    namespace_registry: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class ManifestHealthReport:
    """Non-sensitive health and structural diagnostic summary of a configuration manifest."""

    manifest_path: str
    exists: bool
    is_private_file: bool
    application_count: int = 0
    vault_count: int = 0
    shared_namespace_count: int = 0
    issues: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class BootstrapOptions:
    """Caller-supplied bootstrap options resolved alongside config-manifest.json."""

    application_name: str
    manifest_path: str | None = None
    home_directory: str | None = None
    configuration_directory: str | None = None
    lock_timeout_ms: int | None = None
    key_vault: VaultOptions | None = None
    key_vaults: Sequence[VaultOptions] = ()
    systemd_credential_name: str | None = None
    auto_provision_application: bool = True
    allow_local_manifest_discovery: bool = True
    bypass_broker: bool = False
    runtime_root: str | None = None
