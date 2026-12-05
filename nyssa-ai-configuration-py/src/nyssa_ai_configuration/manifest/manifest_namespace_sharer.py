# Responsibility: Share, unshare, register, and attach namespaces across manifest applications with automatic registry management.
# Public interface:
# `-- ManifestNamespaceSharer
#     +-- attach_shared_namespace(manifest_path, application_name, namespace, lock_timeout_ms)
#     +-- register_shared_namespace(manifest_path, namespace, file_path, lock_timeout_ms)
#     +-- share_namespace(manifest_path, namespace, application_name, source_application_name, lock_timeout_ms)
#     `-- unshare_namespace(manifest_path, namespace, application_name, lock_timeout_ms)
"""Path-free shared namespace promotion, attachment, detachment, and registry cleanup."""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Final, final

from nyssa_ai_result import Result, fail, ok

from nyssa_ai_configuration.file_security.directory_safety import DirectorySafety
from nyssa_ai_configuration.file_security.file_lock import FileLock
from nyssa_ai_configuration.file_security.protected_file_system import ProtectedFileSystem
from nyssa_ai_configuration.logging.configuration_log import ConfigurationLog
from nyssa_ai_configuration.manifest.configuration_manifest_writer import ConfigurationManifestWriter
from nyssa_ai_configuration.manifest.namespace_registry import NamespaceRegistry

_DEFAULT_LOCK_TIMEOUT_MS: Final[int] = 10000


def _attach_namespace_to_section(apps_dict: dict[str, object], app_name: str, namespace: str) -> None:
    raw_section = apps_dict.get(app_name)
    if not isinstance(raw_section, dict):
        return
    raw_shared = raw_section.get("sharedNamespaces")
    current_shared: list[str] = [str(item) for item in raw_shared] if isinstance(raw_shared, list) else []
    if namespace in current_shared:
        return
    updated_section = dict(raw_section)
    updated_section["sharedNamespaces"] = [*current_shared, namespace]
    apps_dict[app_name] = updated_section


@final
class ManifestNamespaceSharer:
    """Implements register, attach, share_namespace, and unshare_namespace operations under manifest lock."""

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
            return fail("manifest: shared namespace file path was blank or contained control characters", "Validation")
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
                existing_doc.key_vaults, apps_dict, namespace_registry, existing_doc.broker
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res
            ConfigurationLog.completed("manifest.register_shared_namespace", "success", 0.0, "none", "filesystem", 1)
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
            current_shared: list[str] = [str(item) for item in raw_shared] if isinstance(raw_shared, list) else []
            if namespace in current_shared:
                return ok(None)

            _attach_namespace_to_section(apps_dict, application_name, namespace)
            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, namespace_registry, existing_doc.broker
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res
            ConfigurationLog.completed("manifest.attach_shared_namespace", "success", 0.0, "none", "filesystem", 1)
            return ok(None)
        finally:
            lock.release()

    @staticmethod
    def share_namespace(
        manifest_path: str | Path,
        namespace: str,
        application_name: str,
        source_application_name: str | None = None,
        lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Register shared/<namespace>.json when needed, optionally promote source app file, and attach namespace."""
        started = time.monotonic()
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        if not NamespaceRegistry.is_valid_namespace_name(namespace):
            return fail(f"manifest: '{namespace}' is not a valid namespace identifier", "Validation")
        if not isinstance(application_name, str) or not application_name.strip():
            return fail("manifest: application name must not be blank", "Validation")
        if source_application_name is not None and (
            not isinstance(source_application_name, str) or not source_application_name.strip()
        ):
            return fail("manifest: source application name must not be blank", "Validation")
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

            if application_name not in existing_doc.applications:
                return fail(f"manifest: '{resolved}' has no section for '{application_name}'", "NotFound")
            if source_application_name is not None and source_application_name not in existing_doc.applications:
                return fail(f"manifest: '{resolved}' has no section for '{source_application_name}'", "NotFound")

            reg_rel_path = existing_doc.namespace_registry.get(namespace)
            if reg_rel_path is None:
                reg_rel_path = f"shared/{namespace}.json"
                namespace_registry[namespace] = reg_rel_path

            shared_file = NamespaceRegistry.resolve_path(resolved, reg_rel_path)
            if os.path.normcase(str(shared_file)) == os.path.normcase(str(resolved)):
                return fail("manifest: shared namespace target cannot equal manifest path", "Validation")

            shared_dir_safe = DirectorySafety.verify(shared_file.parent)
            if not shared_dir_safe.ok:
                return shared_dir_safe
            shared_dir_res = ProtectedFileSystem.create_directory(shared_file.parent)
            if not shared_dir_res.ok:
                return shared_dir_res

            moved_from_source: Path | None = None
            if source_application_name is not None:
                raw_src_dir = existing_doc.applications[source_application_name].configuration_directory
                if raw_src_dir.strip():
                    src_dir = Path(raw_src_dir)
                    src_file = (src_dir / f"{namespace}.json").resolve()
                    if src_file.is_file() and not shared_file.exists():
                        src_dir_safe = DirectorySafety.verify(src_dir)
                        if not src_dir_safe.ok:
                            return src_dir_safe
                        src_file_safe = DirectorySafety.verify_file(src_file)
                        if not src_file_safe.ok:
                            return src_file_safe
                        try:
                            src_content = src_file.read_text(encoding="utf-8")
                        except OSError as exc:
                            return fail(f"manifest: failed to read source namespace file '{src_file}': {exc}", "Forbidden", exc)
                        copied_res = ProtectedFileSystem.create_file(shared_file, src_content)
                        if not copied_res.ok:
                            return copied_res
                        moved_from_source = src_file
                _attach_namespace_to_section(apps_dict, source_application_name, namespace)

            _attach_namespace_to_section(apps_dict, application_name, namespace)

            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, namespace_registry, existing_doc.broker
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res

            if moved_from_source is not None and shared_file.is_file():
                try:
                    moved_from_source.unlink()
                except OSError as exc:
                    return fail(f"manifest: failed to remove migrated source file '{moved_from_source}': {exc}", "Forbidden", exc)

            ConfigurationLog.completed(
                "manifest.share_namespace", "success", (time.monotonic() - started) * 1000.0, "none", "filesystem", 1
            )
            return ok(None)
        finally:
            lock.release()

    @staticmethod
    def unshare_namespace(
        manifest_path: str | Path,
        namespace: str,
        application_name: str,
        lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Detach namespace from application_name and remove namespaceRegistry entry when zero applications reference it."""
        started = time.monotonic()
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        if not NamespaceRegistry.is_valid_namespace_name(namespace):
            return fail(f"manifest: '{namespace}' is not a valid namespace identifier", "Validation")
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

            raw_section = apps_dict.get(application_name)
            if not isinstance(raw_section, dict):
                return fail(f"manifest: '{resolved}' has no section for '{application_name}'", "NotFound")

            raw_shared = raw_section.get("sharedNamespaces")
            current_shared: list[str] = [str(item) for item in raw_shared] if isinstance(raw_shared, list) else []
            remaining_shared = [item for item in current_shared if item != namespace]
            updated_section = dict(raw_section)
            if remaining_shared:
                updated_section["sharedNamespaces"] = remaining_shared
            else:
                updated_section.pop("sharedNamespaces", None)
            apps_dict[application_name] = updated_section

            still_referenced = any(
                isinstance(sec, dict)
                and isinstance(sec.get("sharedNamespaces"), list)
                and namespace in sec["sharedNamespaces"]
                for sec in apps_dict.values()
            )
            if not still_referenced:
                namespace_registry.pop(namespace, None)

            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, namespace_registry, existing_doc.broker
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res

            ConfigurationLog.completed(
                "manifest.unshare_namespace", "success", (time.monotonic() - started) * 1000.0, "none", "filesystem", 1
            )
            return ok(None)
        finally:
            lock.release()
