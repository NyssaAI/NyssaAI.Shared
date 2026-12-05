# Responsibility: Manage application registration, updates, and removal in config-manifest.json under exclusive lock.
# Public interface:
# `-- ManifestApplicationManager
#     +-- prune_unreferenced_namespaces(apps_dict, namespace_registry)
#     +-- remove_application(manifest_path, application_name, lock_timeout_ms)
#     `-- set_application(manifest_path, application_name, configuration_directory, lock_timeout_ms, manifest_lock_timeout_ms)
"""Manifest application CRUD operations preserving shared namespaces and cleaning unreferenced registry entries."""

from __future__ import annotations

import time
from collections.abc import Mapping
from pathlib import Path
from typing import Final, final

from nyssa_ai_result import Result, fail, ok

from nyssa_ai_configuration.file_security.directory_safety import DirectorySafety
from nyssa_ai_configuration.file_security.file_lock import FileLock
from nyssa_ai_configuration.file_security.protected_file_system import ProtectedFileSystem
from nyssa_ai_configuration.logging.configuration_log import ConfigurationLog
from nyssa_ai_configuration.manifest.configuration_manifest_writer import ConfigurationManifestWriter

_DEFAULT_LOCK_TIMEOUT_MS: Final[int] = 10000


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


@final
class ManifestApplicationManager:
    """Creates, updates, and removes application sections inside config-manifest.json."""

    @staticmethod
    def set_application(
        manifest_path: str | Path,
        application_name: str,
        configuration_directory: str | Path | None = None,
        lock_timeout_ms: int | None = None,
        manifest_lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Create or update an application entry in manifest_path and ensure its configuration directory exists."""
        started = time.monotonic()
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        if not isinstance(application_name, str) or not application_name.strip():
            return fail("manifest: application name must not be blank", "Validation")
        if "/" in application_name or "\\" in application_name or _has_control_chars(application_name):
            return fail("manifest: application name contains forbidden characters", "Validation")
        seg_res = DirectorySafety.validate_segment(application_name, "application_name")
        if not seg_res.ok:
            return seg_res
        if configuration_directory is not None:
            raw_cfg = str(configuration_directory)
            if not raw_cfg.strip() or _has_control_chars(raw_cfg):
                return fail("manifest: configurationDirectory must not be blank or contain control characters", "Validation")
        if lock_timeout_ms is not None and (isinstance(lock_timeout_ms, bool) or lock_timeout_ms <= 0):
            return fail("lockTimeoutMs must be a positive integer.", "Validation")
        if isinstance(manifest_lock_timeout_ms, bool) or manifest_lock_timeout_ms <= 0:
            return fail("manifestLockTimeoutMs must be a positive integer.", "Validation")

        resolved_manifest = Path(text_path).resolve()
        prep_res = ConfigurationManifestWriter._prepare_parent(resolved_manifest)
        if not prep_res.ok:
            return prep_res

        lock = FileLock(resolved_manifest, timeout_ms=manifest_lock_timeout_ms)
        acq = lock.acquire()
        if not acq.ok:
            return acq
        try:
            existing_res = ConfigurationManifestWriter._load_existing(resolved_manifest)
            if not existing_res.ok:
                return existing_res
            existing_doc, apps_dict, namespace_registry = existing_res.value

            existing_entry = existing_doc.applications.get(application_name)
            raw_section = apps_dict.get(application_name)
            updated_section: dict[str, object] = dict(raw_section) if isinstance(raw_section, dict) else {}

            if configuration_directory is not None:
                stored_dir = str(configuration_directory).strip()
                dir_candidate = Path(stored_dir)
                resolved_dir = (
                    dir_candidate.resolve()
                    if dir_candidate.is_absolute()
                    else (resolved_manifest.parent / dir_candidate).resolve()
                )
                updated_section["configurationDirectory"] = stored_dir
            elif existing_entry is not None and existing_entry.configuration_directory.strip():
                resolved_dir = Path(existing_entry.configuration_directory)
            else:
                updated_section["configurationDirectory"] = application_name
                resolved_dir = (resolved_manifest.parent / application_name).resolve()

            if lock_timeout_ms is not None:
                updated_section.pop("lockTimeout", None)
                updated_section["lockTimeoutMs"] = lock_timeout_ms
            elif existing_entry is None:
                updated_section["lockTimeoutMs"] = _DEFAULT_LOCK_TIMEOUT_MS

            dir_safe = DirectorySafety.verify(resolved_dir)
            if not dir_safe.ok:
                return dir_safe
            dir_res = ProtectedFileSystem.create_directory(resolved_dir)
            if not dir_res.ok:
                return dir_res

            apps_dict[application_name] = updated_section
            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, namespace_registry, existing_doc.broker
            )
            write_res = ProtectedFileSystem.create_file(resolved_manifest, serialized)
            if not write_res.ok:
                return write_res

            ConfigurationLog.completed(
                "manifest.set_application", "success", (time.monotonic() - started) * 1000.0, "none", "filesystem", 1
            )
            return ok(None)
        finally:
            lock.release()

    @staticmethod
    def remove_application(
        manifest_path: str | Path,
        application_name: str,
        lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Remove an application entry from manifest_path and prune unreferenced namespaceRegistry entries."""
        started = time.monotonic()
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        if not isinstance(application_name, str) or not application_name.strip():
            return fail("manifest: application name must not be blank", "Validation")
        if isinstance(lock_timeout_ms, bool) or lock_timeout_ms <= 0:
            return fail("lockTimeoutMs must be a positive integer.", "Validation")

        resolved = Path(text_path).resolve()
        if not resolved.exists():
            return fail(f"manifest: no manifest at '{resolved}'", "NotFound")
        parent_safe = DirectorySafety.verify(resolved.parent)
        if not parent_safe.ok:
            return parent_safe

        lock = FileLock(resolved, timeout_ms=lock_timeout_ms)
        acq = lock.acquire()
        if not acq.ok:
            return acq
        try:
            if not resolved.exists():
                return fail(f"manifest: no manifest at '{resolved}'", "NotFound")
            existing_res = ConfigurationManifestWriter._load_existing(resolved)
            if not existing_res.ok:
                return existing_res
            existing_doc, apps_dict, namespace_registry = existing_res.value
            if application_name not in apps_dict:
                return fail(f"manifest: '{resolved}' has no section for '{application_name}'", "NotFound")

            apps_dict.pop(application_name, None)
            cleaned_registry = ManifestApplicationManager.prune_unreferenced_namespaces(apps_dict, namespace_registry)
            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, cleaned_registry, existing_doc.broker
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res

            ConfigurationLog.completed(
                "manifest.remove_application", "success", (time.monotonic() - started) * 1000.0, "none", "filesystem", 1
            )
            return ok(None)
        finally:
            lock.release()

    @staticmethod
    def prune_unreferenced_namespaces(
        apps_dict: Mapping[str, object],
        namespace_registry: Mapping[str, object],
    ) -> dict[str, object]:
        """Return only namespace_registry entries referenced by at least one application's sharedNamespaces."""
        referenced: set[str] = set()
        for sec in apps_dict.values():
            if isinstance(sec, dict):
                raw_shared = sec.get("sharedNamespaces")
                if isinstance(raw_shared, list):
                    referenced.update(str(item) for item in raw_shared)
        return {k: v for k, v in namespace_registry.items() if k in referenced}
