# Responsibility: Manage global broker policy and per-application useBroker overrides in config-manifest.json under lock.
# Public interface:
# `-- ManifestBrokerWriter
#     +-- set_application_broker_override(manifest_path, application_name, use_broker, lock_timeout_ms)
#     `-- set_broker_policy(manifest_path, is_enabled, endpoint, lock_timeout_ms)
"""Broker policy and per-application override writer for config-manifest.json."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Final, final

from nyssa_ai_result import Result, fail, ok

from nyssa_ai_configuration.file_security.directory_safety import DirectorySafety
from nyssa_ai_configuration.file_security.file_lock import FileLock
from nyssa_ai_configuration.file_security.protected_file_system import ProtectedFileSystem
from nyssa_ai_configuration.logging.configuration_log import ConfigurationLog
from nyssa_ai_configuration.manifest.configuration_manifest_writer import ConfigurationManifestWriter
from nyssa_ai_configuration.manifest.types import ManifestBrokerInfo

_DEFAULT_LOCK_TIMEOUT_MS: Final[int] = 10000


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


@final
class ManifestBrokerWriter:
    """Updates global broker policy and per-application broker overrides under exclusive manifest lock."""

    @staticmethod
    def set_broker_policy(
        manifest_path: str | Path,
        is_enabled: bool,
        endpoint: str | None = None,
        lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Update global broker settings under lock, omitting the broker section when disabled with null endpoint."""
        started = time.monotonic()
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        if not isinstance(is_enabled, bool):
            return fail("manifest: broker isEnabled must be a boolean", "Validation")
        if endpoint is not None and (
            not isinstance(endpoint, str) or not endpoint.strip() or _has_control_chars(endpoint)
        ):
            return fail(
                "manifest: broker endpoint must be non-blank and must not contain control characters",
                "Validation",
            )
        if isinstance(lock_timeout_ms, bool) or lock_timeout_ms <= 0:
            return fail("lockTimeoutMs must be a positive integer.", "Validation")

        resolved = Path(text_path).resolve()
        prep_res = ConfigurationManifestWriter._prepare_parent(resolved)
        if not prep_res.ok:
            return prep_res

        lock = FileLock(resolved, timeout_ms=lock_timeout_ms)
        acq = lock.acquire()
        if not acq.ok:
            return acq
        try:
            existing_res = ConfigurationManifestWriter._load_existing(resolved)
            if not existing_res.ok:
                return existing_res
            existing_doc, apps_dict, namespace_registry = existing_res.value

            new_broker = ManifestBrokerInfo(is_enabled=is_enabled, endpoint=endpoint)
            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, namespace_registry, new_broker
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res

            ConfigurationLog.completed(
                "manifest.set_broker_policy", "success", (time.monotonic() - started) * 1000.0, "none", "filesystem", 1
            )
            return ok(None)
        finally:
            lock.release()

    @staticmethod
    def set_application_broker_override(
        manifest_path: str | Path,
        application_name: str,
        use_broker: bool | None,
        lock_timeout_ms: int = _DEFAULT_LOCK_TIMEOUT_MS,
    ) -> Result[None]:
        """Set or clear an application's per-application useBroker override under exclusive manifest lock."""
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
        if use_broker is not None and not isinstance(use_broker, bool):
            return fail("manifest: useBroker must be a boolean or None", "Validation")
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

            updated_section = dict(raw_section)
            if use_broker is None:
                updated_section.pop("useBroker", None)
            else:
                updated_section["useBroker"] = use_broker
            apps_dict[application_name] = updated_section

            serialized = ConfigurationManifestWriter._serialize_document(
                existing_doc.key_vaults, apps_dict, namespace_registry, existing_doc.broker
            )
            write_res = ProtectedFileSystem.create_file(resolved, serialized)
            if not write_res.ok:
                return write_res

            ConfigurationLog.completed(
                "manifest.set_application_broker_override",
                "success",
                (time.monotonic() - started) * 1000.0,
                "none",
                "filesystem",
                1,
            )
            return ok(None)
        finally:
            lock.release()
