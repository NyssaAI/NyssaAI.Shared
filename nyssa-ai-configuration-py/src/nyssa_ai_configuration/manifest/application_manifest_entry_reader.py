# Responsibility: Validate and resolve an individual application's manifest section.
# Public interface:
# `-- ApplicationManifestEntryReader
#     `-- parse(manifest_file, app_name, section, namespace_registry, parse_timeout, global_broker_enabled)
"""Application manifest section parsing."""

from collections.abc import Callable, Mapping
import os
from pathlib import Path

from nyssa_ai_configuration.manifest.namespace_registry import NamespaceRegistry
from nyssa_ai_configuration.manifest.types import ApplicationManifestEntry
from nyssa_ai_result import Result, fail, ok


class ApplicationManifestEntryReader:
    """Parses an application section and resolves its configuration paths."""

    @staticmethod
    def parse(
        manifest_file: Path,
        app_name: str,
        section: dict[object, object],
        namespace_registry: Mapping[str, str],
        parse_timeout: Callable[[str, dict[object, object]], Result[int]],
        global_broker_enabled: bool = False,
    ) -> Result[ApplicationManifestEntry]:
        if section.get("keyVault") is not None:
            return fail(
                f"manifest: applications.{app_name}.keyVault is no longer supported; move vault definitions to root 'keyVaults'",
                "Validation",
            )
        raw_use_broker = section.get("useBroker")
        if raw_use_broker is not None and not isinstance(raw_use_broker, bool):
            return fail(
                f"manifest: applications.{app_name}.useBroker must be a boolean",
                "Validation",
            )
        use_broker: bool | None = raw_use_broker
        effective_use_broker = use_broker if use_broker is not None else global_broker_enabled

        raw_config_dir = section.get("configurationDirectory")
        if raw_config_dir is not None and not isinstance(raw_config_dir, str):
            return fail(f"manifest: '{app_name}' configurationDirectory must be a string", "Validation")
        if isinstance(raw_config_dir, str) and any(ord(ch) < 32 or ord(ch) == 127 for ch in raw_config_dir):
            return fail(
                f"manifest: '{app_name}' configurationDirectory must not contain control characters",
                "Validation",
            )

        timeout_res = parse_timeout(app_name, section)
        if not timeout_res.ok:
            return timeout_res
        files_res = NamespaceRegistry.resolve(
            manifest_file, app_name, section.get("sharedNamespaces"), namespace_registry
        )
        if not files_res.ok:
            return files_res

        raw_shared = section.get("sharedNamespaces")
        shared_tuple = tuple(str(name) for name in raw_shared) if isinstance(raw_shared, list) else ()
        if isinstance(raw_config_dir, str) and raw_config_dir.strip():
            resolved_dir_str = str(
                Path(raw_config_dir).resolve()
                if os.path.isabs(raw_config_dir)
                else (manifest_file.parent / raw_config_dir).resolve()
            )
        else:
            resolved_dir_str = ""
        return ok(ApplicationManifestEntry(
            configuration_directory=resolved_dir_str,
            use_broker=use_broker,
            effective_use_broker=effective_use_broker,
            lock_timeout_ms=timeout_res.value,
            namespace_files=files_res.value,
            shared_namespaces=shared_tuple,
        ))
