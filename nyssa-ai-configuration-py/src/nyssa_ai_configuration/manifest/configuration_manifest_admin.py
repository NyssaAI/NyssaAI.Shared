# Responsibility: Administrative operations for manifest metadata, application CRUD, shared namespaces, vault operations, and health checks.
# Public interface:
# `-- ConfigurationManifestAdmin
#     +-- attach_shared_namespace(manifest_path, application_name, namespace, lock_timeout_ms)
#     +-- check_health(manifest_path)
#     +-- delete_vault_secret(manifest_path, vault_name, secret_id, keyring, vault_factories)
#     +-- list_application_namespaces(manifest_path, application_name)
#     +-- read_manifest(manifest_path)
#     +-- register_shared_namespace(manifest_path, namespace, file_path, lock_timeout_ms)
#     +-- remove_application(manifest_path, application_name, lock_timeout_ms)
#     +-- rename_vault_secret(manifest_path, vault_name, secret_id, new_key, keyring, vault_factories)
#     +-- scan_vault(manifest_path, vault_name, keyring, vault_factories)
#     +-- set_application(manifest_path, application_name, configuration_directory, lock_timeout_ms, manifest_lock_timeout_ms)
#     +-- set_application_broker_override(manifest_path, application_name, use_broker, lock_timeout_ms)
#     +-- set_broker_policy(manifest_path, is_enabled, endpoint, lock_timeout_ms)
#     +-- share_namespace(manifest_path, namespace, application_name, source_application_name, lock_timeout_ms)
#     `-- unshare_namespace(manifest_path, namespace, application_name, lock_timeout_ms)
"""Manifest administration API for metadata, applications, shared namespaces, vault operations, and health checks."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Final

from nyssa_ai_result import Result, fail, ok

from nyssa_ai_configuration.cloud_key_vaults.cloud_key_vault_factory import CloudKeyVaultFactory
from nyssa_ai_configuration.cloud_key_vaults.types import VaultSecretMetadata
from nyssa_ai_configuration.keyring.keyring import Keyring
from nyssa_ai_configuration.manifest.configuration_manifest_reader import ConfigurationManifestReader
from nyssa_ai_configuration.manifest.manifest_application_manager import ManifestApplicationManager
from nyssa_ai_configuration.manifest.manifest_broker_writer import ManifestBrokerWriter
from nyssa_ai_configuration.manifest.manifest_health_checker import ManifestHealthChecker
from nyssa_ai_configuration.manifest.manifest_namespace_sharer import ManifestNamespaceSharer
from nyssa_ai_configuration.manifest.manifest_vault_scanner import ManifestVaultScanner
from nyssa_ai_configuration.manifest.namespace_registry import NamespaceRegistry
from nyssa_ai_configuration.manifest.types import (
    ManifestApplicationInfo,
    ManifestHealthReport,
    ManifestNamespaceInfo,
    ManifestSnapshot,
    ManifestVaultInfo,
)
from nyssa_ai_configuration.values.types import ConfigurationRemoval

_DEFAULT_LOCK_TIMEOUT_MS: Final[int] = 10000


class ConfigurationManifestAdmin:
    """Administrative operations for reading manifest metadata, managing applications, sharing namespaces, and scanning vaults."""

    @staticmethod
    def set_broker_policy(
        manifest_path: str | Path,
        is_enabled: bool,
        endpoint: str | None = None,
        lock_timeout_ms: int = 10000,
    ) -> Result[None]:
        """Update global broker policy settings in manifest_path under lock."""
        return ManifestBrokerWriter.set_broker_policy(
            manifest_path=manifest_path,
            is_enabled=is_enabled,
            endpoint=endpoint,
            lock_timeout_ms=lock_timeout_ms,
        )

    @staticmethod
    def set_application_broker_override(
        manifest_path: str | Path,
        application_name: str,
        use_broker: bool | None,
        lock_timeout_ms: int = 10000,
    ) -> Result[None]:
        """Set or clear an application's per-application useBroker override in manifest_path under lock."""
        return ManifestBrokerWriter.set_application_broker_override(
            manifest_path=manifest_path,
            application_name=application_name,
            use_broker=use_broker,
            lock_timeout_ms=lock_timeout_ms,
        )

    @staticmethod
    def read_manifest(manifest_path: str | Path) -> Result[ManifestSnapshot]:
        """Read manifest metadata without unsealing vault secrets, returning an empty snapshot when absent."""
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")

        resolved = Path(text_path).resolve()
        if not resolved.exists():
            return ok(ManifestSnapshot())

        read_res = ConfigurationManifestReader.read_manifest(resolved)
        if not read_res.ok:
            return read_res

        doc = read_res.value
        applications = tuple(
            ManifestApplicationInfo(
                name=app_name,
                configuration_directory=entry.configuration_directory,
                use_broker=entry.use_broker,
                effective_use_broker=entry.effective_use_broker,
                lock_timeout_ms=entry.lock_timeout_ms,
                shared_namespaces=entry.shared_namespaces,
            )
            for app_name, entry in sorted(doc.applications.items(), key=lambda kv: kv[0])
        )
        key_vaults = tuple(
            ManifestVaultInfo(
                name=vault_name,
                kind=entry.kind,
                endpoint=entry.endpoint,
                credential=entry.credential,
                cache_ttl_seconds=entry.cache_ttl_seconds,
                settings=dict(entry.settings),
                secret_key_names=tuple(sorted(entry.secrets.keys())),
            )
            for vault_name, entry in sorted(doc.key_vaults.items(), key=lambda kv: kv[0])
        )
        return ok(
            ManifestSnapshot(
                applications=applications,
                broker=doc.broker,
                key_vaults=key_vaults,
                namespace_registry=dict(doc.namespace_registry),
            )
        )

    @staticmethod
    def set_application(
        manifest_path: str | Path,
        application_name: str,
        configuration_directory: str | Path | None = None,
        lock_timeout_ms: int | None = None,
        manifest_lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Create or update an application in manifest_path while preserving sharedNamespaces and omitted fields."""
        return ManifestApplicationManager.set_application(
            manifest_path=manifest_path,
            application_name=application_name,
            configuration_directory=configuration_directory,
            lock_timeout_ms=lock_timeout_ms,
            manifest_lock_timeout_ms=manifest_lock_timeout_ms,
        )

    @staticmethod
    def remove_application(
        manifest_path: str | Path,
        application_name: str,
        lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Remove an application from manifest_path and clean up unreferenced namespaceRegistry entries."""
        return ManifestApplicationManager.remove_application(
            manifest_path=manifest_path,
            application_name=application_name,
            lock_timeout_ms=lock_timeout_ms,
        )

    @staticmethod
    def list_application_namespaces(
        manifest_path: str | Path,
        application_name: str,
    ) -> Result[list[ManifestNamespaceInfo]]:
        """List namespaces owned by an application or opted into via sharedNamespaces."""
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        if not application_name or not application_name.strip():
            return fail("manifest: application name must not be blank", "Validation")

        resolved = Path(text_path).resolve()
        read_res = ConfigurationManifestReader.read_manifest(resolved)
        if not read_res.ok:
            return read_res

        doc = read_res.value
        section = doc.applications.get(application_name)
        if section is None:
            return fail(f"manifest: '{resolved}' has no section for '{application_name}'", "NotFound")
        if not section.effective_use_broker and (
            not section.configuration_directory or not section.configuration_directory.strip()
        ):
            return fail(
                f"manifest: the section for '{application_name}' in '{resolved}' names no configurationDirectory",
                "NotFound",
            )

        entries: dict[str, ManifestNamespaceInfo] = {}
        if section.configuration_directory and section.configuration_directory.strip():
            app_dir = Path(section.configuration_directory)
            if app_dir.is_dir():
                for child in app_dir.iterdir():
                    if not child.is_file() or child.suffix != ".json":
                        continue
                    name = child.stem
                    if not name or name.startswith(".") or name.lower() == "config-manifest":
                        continue
                    entries[name] = ManifestNamespaceInfo(namespace=name, is_shared=False, exists_on_disk=True)

        for shared_name in section.shared_namespaces:
            rel_path = doc.namespace_registry.get(shared_name)
            exists = bool(rel_path is not None and NamespaceRegistry.resolve_path(resolved, rel_path).is_file())
            entries[shared_name] = ManifestNamespaceInfo(namespace=shared_name, is_shared=True, exists_on_disk=exists)

        return ok(sorted(entries.values(), key=lambda item: item.namespace))

    @staticmethod
    def register_shared_namespace(
        manifest_path: str | Path,
        namespace: str,
        file_path: str,
        lock_timeout_ms: int | None = None,
    ) -> Result[None]:
        """Register or update a shared namespace file path in root namespaceRegistry under lock."""
        return ManifestNamespaceSharer.register_shared_namespace(
            manifest_path=manifest_path,
            namespace=namespace,
            file_path=file_path,
            lock_timeout_ms=lock_timeout_ms,
        )

    @staticmethod
    def attach_shared_namespace(
        manifest_path: str | Path,
        application_name: str,
        namespace: str,
        lock_timeout_ms: int | None = None,
    ) -> Result[None]:
        """Opt an application declared in the manifest into a registered shared namespace."""
        return ManifestNamespaceSharer.attach_shared_namespace(
            manifest_path=manifest_path,
            application_name=application_name,
            namespace=namespace,
            lock_timeout_ms=lock_timeout_ms,
        )

    @staticmethod
    def share_namespace(
        manifest_path: str | Path,
        namespace: str,
        application_name: str,
        source_application_name: str | None = None,
        lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Share namespace with application_name using shared/<namespace>.json, optionally promoting source app file."""
        return ManifestNamespaceSharer.share_namespace(
            manifest_path=manifest_path,
            namespace=namespace,
            application_name=application_name,
            source_application_name=source_application_name,
            lock_timeout_ms=lock_timeout_ms,
        )

    @staticmethod
    def unshare_namespace(
        manifest_path: str | Path,
        namespace: str,
        application_name: str,
        lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Detach namespace from application_name and remove unreferenced namespaceRegistry entry."""
        return ManifestNamespaceSharer.unshare_namespace(
            manifest_path=manifest_path,
            namespace=namespace,
            application_name=application_name,
            lock_timeout_ms=lock_timeout_ms,
        )

    @staticmethod
    def scan_vault(
        manifest_path: str | Path,
        vault_name: str,
        keyring: Keyring | None = None,
        vault_factories: Sequence[CloudKeyVaultFactory] | None = None,
    ) -> Result[list[VaultSecretMetadata]]:
        """Unseal vault_name from manifest_path and return metadata-only VaultSecretMetadata entries sorted by key."""
        return ManifestVaultScanner.scan_vault(
            manifest_path=manifest_path,
            vault_name=vault_name,
            keyring=keyring,
            vault_factories=vault_factories,
        )

    @staticmethod
    def rename_vault_secret(
        manifest_path: str | Path,
        vault_name: str,
        secret_id: str,
        new_key: str,
        keyring: Keyring | None = None,
        vault_factories: Sequence[CloudKeyVaultFactory] | None = None,
    ) -> Result[None]:
        """Unseal vault_name from manifest_path and rename a secret in place by its provider-native identifier."""
        return ManifestVaultScanner.rename_vault_secret(
            manifest_path=manifest_path,
            vault_name=vault_name,
            secret_id=secret_id,
            new_key=new_key,
            keyring=keyring,
            vault_factories=vault_factories,
        )

    @staticmethod
    def delete_vault_secret(
        manifest_path: str | Path,
        vault_name: str,
        secret_id: str,
        keyring: Keyring | None = None,
        vault_factories: Sequence[CloudKeyVaultFactory] | None = None,
    ) -> Result[ConfigurationRemoval]:
        """Unseal vault_name from manifest_path and delete a secret directly by its provider-native identifier."""
        return ManifestVaultScanner.delete_vault_secret(
            manifest_path=manifest_path,
            vault_name=vault_name,
            secret_id=secret_id,
            keyring=keyring,
            vault_factories=vault_factories,
        )

    @staticmethod
    def check_health(manifest_path: str | Path) -> Result[ManifestHealthReport]:
        """Inspect manifest_path permissions, structure, and directories without decrypting secrets."""
        return ManifestHealthChecker.check_health(manifest_path)
