# Responsibility: Inspect configuration manifest permissions, JSON schema, and directory references into a ManifestHealthReport.
# Public interface:
# `-- ManifestHealthChecker
#     `-- check_health(manifest_path)
"""Non-decrypting health and structural diagnostic checker for config-manifest.json."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Final, final

from nyssa_ai_result import Result, fail, ok

from nyssa_ai_configuration.file_security.directory_safety import DirectorySafety
from nyssa_ai_configuration.manifest.application_manifest_entry_reader import ApplicationManifestEntryReader
from nyssa_ai_configuration.manifest.configuration_manifest_reader import ConfigurationManifestReader
from nyssa_ai_configuration.manifest.manifest_vault_validator import ManifestVaultValidator
from nyssa_ai_configuration.manifest.namespace_registry import NamespaceRegistry
from nyssa_ai_configuration.manifest.types import ManifestHealthReport

_SUPPORTED_VERSION: Final[int] = 1


@final
class ManifestHealthChecker:
    """Evaluates manifest file privacy, schema integrity, and directory health without decrypting secrets."""

    @staticmethod
    def check_health(manifest_path: str | Path) -> Result[ManifestHealthReport]:
        """Inspect manifest_path and return a ManifestHealthReport with counts and non-sensitive diagnostic issues."""
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")

        resolved = Path(text_path).resolve()
        manifest_path_str = str(resolved)
        if not resolved.exists():
            parent_safe = DirectorySafety.verify(resolved.parent)
            issues = () if parent_safe.ok else (parent_safe.message,)
            return ok(
                ManifestHealthReport(
                    manifest_path=manifest_path_str,
                    exists=False,
                    is_private_file=False,
                    issues=issues,
                )
            )

        if not resolved.is_file():
            return ok(
                ManifestHealthReport(
                    manifest_path=manifest_path_str,
                    exists=True,
                    is_private_file=False,
                    issues=(f"manifest: '{resolved}' is not a regular file",),
                )
            )

        issues_list: list[str] = []
        parent_safe = DirectorySafety.verify(resolved.parent)
        if not parent_safe.ok:
            issues_list.append(parent_safe.message)

        priv_res = DirectorySafety.verify_private_file(resolved)
        is_private_file = priv_res.ok
        if not priv_res.ok:
            issues_list.append(priv_res.message)

        try:
            raw = resolved.read_text(encoding="utf-8")
            parsed: object = json.loads(ConfigurationManifestReader.strip_jsonc(raw))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValueError, TypeError) as exc:
            issues_list.append(f"manifest: '{resolved}' failed JSON validation: {exc}")
            return ok(
                ManifestHealthReport(
                    manifest_path=manifest_path_str,
                    exists=True,
                    is_private_file=is_private_file,
                    issues=tuple(issues_list),
                )
            )

        if not isinstance(parsed, dict):
            issues_list.append(f"manifest: '{resolved}' root JSON value must be an object")
            return ok(
                ManifestHealthReport(
                    manifest_path=manifest_path_str,
                    exists=True,
                    is_private_file=is_private_file,
                    issues=tuple(issues_list),
                )
            )

        if parsed.get("version") != _SUPPORTED_VERSION:
            issues_list.append(f"manifest: '{resolved}' is not a version {_SUPPORTED_VERSION} manifest")

        broker_res = ConfigurationManifestReader._parse_broker(resolved, parsed.get("broker"))
        if broker_res.ok:
            global_broker_enabled = broker_res.value.is_enabled
        else:
            issues_list.append(broker_res.message)
            global_broker_enabled = False

        ns_raw = parsed.get("namespaceRegistry")
        ns_res = NamespaceRegistry.parse(resolved, ns_raw)
        if ns_res.ok:
            namespace_registry = ns_res.value
        else:
            issues_list.append(ns_res.message)
            namespace_registry = (
                {str(k): str(v) for k, v in ns_raw.items() if isinstance(k, str) and isinstance(v, str)}
                if isinstance(ns_raw, dict)
                else {}
            )
        shared_namespace_count = len(ns_raw) if isinstance(ns_raw, dict) else 0

        application_count = ManifestHealthChecker._inspect_applications(
            resolved, parsed.get("applications"), namespace_registry, issues_list, global_broker_enabled
        )
        vault_count = ManifestHealthChecker._inspect_vaults(resolved, parsed.get("keyVaults"), issues_list)

        return ok(
            ManifestHealthReport(
                manifest_path=manifest_path_str,
                exists=True,
                is_private_file=is_private_file,
                application_count=application_count,
                vault_count=vault_count,
                shared_namespace_count=shared_namespace_count,
                issues=tuple(issues_list),
            )
        )

    @staticmethod
    def _inspect_applications(
        resolved: Path,
        apps_raw: object,
        namespace_registry: dict[str, str],
        issues_list: list[str],
        global_broker_enabled: bool = False,
    ) -> int:
        if apps_raw is not None and not isinstance(apps_raw, dict):
            issues_list.append(f"manifest: '{resolved}' requires an 'applications' object")
            return 0
        apps_dict = apps_raw if isinstance(apps_raw, dict) else {}
        referenced_shared: set[str] = set()
        for app_name, section in sorted(apps_dict.items(), key=lambda kv: str(kv[0])):
            if not isinstance(app_name, str) or not app_name.strip() or not isinstance(section, dict):
                issues_list.append("manifest: application entry must be a non-empty object")
                continue
            raw_shared = section.get("sharedNamespaces")
            if isinstance(raw_shared, list):
                referenced_shared.update(str(item) for item in raw_shared)
            entry_res = ApplicationManifestEntryReader.parse(
                resolved,
                app_name,
                section,
                namespace_registry,
                ConfigurationManifestReader._parse_timeout,
                global_broker_enabled=global_broker_enabled,
            )
            if not entry_res.ok:
                issues_list.append(entry_res.message)
                continue
            if not entry_res.value.configuration_directory.strip():
                if not entry_res.value.effective_use_broker:
                    issues_list.append(
                        f"manifest: the section for '{app_name}' in '{resolved}' names no configurationDirectory"
                    )
                continue
            app_dir = Path(entry_res.value.configuration_directory)
            if not app_dir.is_dir():
                issues_list.append(f"manifest: application '{app_name}' configurationDirectory '{app_dir}' does not exist")
            else:
                dir_safe = DirectorySafety.verify(app_dir)
                if not dir_safe.ok:
                    issues_list.append(dir_safe.message)

        for ns_name in sorted(namespace_registry.keys()):
            if ns_name not in referenced_shared:
                issues_list.append(
                    f"manifest: shared namespace '{ns_name}' in namespaceRegistry is not attached to any application"
                )
        return len(apps_dict)

    @staticmethod
    def _inspect_vaults(resolved: Path, kv_raw: object, issues_list: list[str]) -> int:
        if kv_raw is not None and not isinstance(kv_raw, dict):
            issues_list.append(f"manifest: '{resolved}' 'keyVaults' must be an object")
            return 0
        kv_dict = kv_raw if isinstance(kv_raw, dict) else {}
        for vault_name, vault_obj in sorted(kv_dict.items(), key=lambda kv: str(kv[0])):
            v_res = ManifestVaultValidator.parse_vault_entry(vault_name, vault_obj)
            if not v_res.ok:
                issues_list.append(v_res.message)
        return len(kv_dict)
