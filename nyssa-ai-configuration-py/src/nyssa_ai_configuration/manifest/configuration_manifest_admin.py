# Responsibility: Administrative operations for reading manifest metadata and managing registered shared namespaces.
# Public interface:
# `-- ConfigurationManifestAdmin
#     +-- attach_shared_namespace(manifest_path, application_name, namespace, lock_timeout_ms)
#     +-- list_application_namespaces(manifest_path, application_name)
#     +-- read_manifest(manifest_path)
#     `-- register_shared_namespace(manifest_path, namespace, file_path, lock_timeout_ms)
"""Manifest administration API for reading metadata and managing shared namespaces."""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Final

from nyssa_ai_configuration.file_security.directory_safety import DirectorySafety
from nyssa_ai_configuration.file_security.file_lock import FileLock
from nyssa_ai_configuration.file_security.protected_file_system import ProtectedFileSystem
from nyssa_ai_configuration.manifest.configuration_manifest_reader import ConfigurationManifestReader
from nyssa_ai_configuration.manifest.configuration_manifest_writer import ConfigurationManifestWriter
from nyssa_ai_configuration.manifest.namespace_registry import NamespaceRegistry
from nyssa_ai_configuration.manifest.types import (
    ManifestApplicationInfo,
    ManifestNamespaceInfo,
    ManifestSnapshot,
    ManifestVaultInfo,
)
from nyssa_ai_result import Result, fail, ok

_DEFAULT_LOCK_TIMEOUT_MS: Final[int] = 10000
_ADMIN_LOGGER: Final[logging.Logger] = logging.getLogger("nyssa_ai_configuration.manifest_admin")


class ConfigurationManifestAdmin:
    """Administrative operations for reading manifest metadata and managing registered shared namespaces."""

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
                key_vaults=key_vaults,
                namespace_registry=dict(doc.namespace_registry),
            )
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
        if not section.configuration_directory or not section.configuration_directory.strip():
            return fail(
                f"manifest: the section for '{application_name}' in '{resolved}' names no configurationDirectory",
                "NotFound",
            )

        entries: dict[str, ManifestNamespaceInfo] = {}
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
            exists = bool(
                rel_path is not None and NamespaceRegistry.resolve_path(resolved, rel_path).is_file()
            )
            entries[shared_name] = ManifestNamespaceInfo(
                namespace=shared_name,
                is_shared=True,
                exists_on_disk=exists,
            )

        return ok(sorted(entries.values(), key=lambda item: item.namespace))

    @staticmethod
    def register_shared_namespace(
        manifest_path: str | Path,
        namespace: str,
        file_path: str,
        lock_timeout_ms: int | None = None,
    ) -> Result[None]:
        """Register or update a shared namespace file path in root namespaceRegistry under lock."""
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        if not NamespaceRegistry.is_valid_namespace_name(namespace):
            return fail(f"manifest: '{namespace}' is not a valid namespace identifier", "Validation")
        if not isinstance(file_path, str) or not file_path.strip() or any(ord(c) < 32 or ord(c) == 127 for c in file_path):
            return fail(
                "manifest: shared namespace file path was blank or contained control characters",
                "Validation",
            )
        timeout_val = lock_timeout_ms if lock_timeout_ms is not None else _DEFAULT_LOCK_TIMEOUT_MS
        if timeout_val <= 0:
            return fail("lockTimeoutMs must be a positive integer.", "Validation")

        resolved = Path(text_path).resolve()
        resolved_target = NamespaceRegistry.resolve_path(resolved, file_path)
        if os.path.normcase(str(resolved_target)) == os.path.normcase(str(resolved)):
            return fail("manifest: shared namespace target cannot equal manifest path", "Validation")

        prep_res = ConfigurationManifestWriter._prepare_parent(resolved)
        if not prep_res.ok:
            return prep_res

        lock = FileLock(resolved, timeout_ms=timeout_val)
        acq = lock.acquire()
        if not acq.ok:
            return acq
        try:
            existing_res = ConfigurationManifestWriter._load_existing(resolved)
            if not existing_res.ok:
                return existing_res
            existing_doc, apps_dict, namespace_registry = existing_res.value
            namespace_registry[namespace] = file_path
            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, namespace_registry
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res
            _ADMIN_LOGGER.debug("Registered shared namespace %s", namespace)
            return ok(None)
        finally:
            lock.release()

    @staticmethod
    def attach_shared_namespace(
        manifest_path: str | Path,
        application_name: str,
        namespace: str,
        lock_timeout_ms: int | None = None,
    ) -> Result[None]:
        """Opt an application declared in the manifest into a registered shared namespace."""
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        if not application_name or not application_name.strip():
            return fail("manifest: application name must not be blank", "Validation")
        if not NamespaceRegistry.is_valid_namespace_name(namespace):
            return fail(f"manifest: '{namespace}' is not a valid namespace identifier", "Validation")
        timeout_val = lock_timeout_ms if lock_timeout_ms is not None else _DEFAULT_LOCK_TIMEOUT_MS
        if timeout_val <= 0:
            return fail("lockTimeoutMs must be a positive integer.", "Validation")

        resolved = Path(text_path).resolve()
        if not resolved.exists():
            return fail(f"manifest: no manifest at '{resolved}'", "NotFound")

        parent_safe = DirectorySafety.verify(resolved.parent)
        if not parent_safe.ok:
            return parent_safe

        lock = FileLock(resolved, timeout_ms=timeout_val)
        acq = lock.acquire()
        if not acq.ok:
            return acq
        try:
            existing_res = ConfigurationManifestWriter._load_existing(resolved)
            if not existing_res.ok:
                return existing_res
            existing_doc, apps_dict, namespace_registry = existing_res.value
            if namespace not in namespace_registry:
                return fail(f"manifest: '{namespace}' missing from namespaceRegistry", "NotFound")
            raw_section = apps_dict.get(application_name)
            if not isinstance(raw_section, dict):
                return fail(f"manifest: '{resolved}' has no section for '{application_name}'", "NotFound")

            raw_shared = raw_section.get("sharedNamespaces")
            current_shared: list[str] = (
                [str(item) for item in raw_shared] if isinstance(raw_shared, list) else []
            )
            if namespace in current_shared:
                return ok(None)

            updated_section = dict(raw_section)
            updated_section["sharedNamespaces"] = [*current_shared, namespace]
            apps_dict[application_name] = updated_section
            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, namespace_registry
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res
            _ADMIN_LOGGER.debug("Attached shared namespace %s to %s", namespace, application_name)
            return ok(None)
        finally:
            lock.release()
