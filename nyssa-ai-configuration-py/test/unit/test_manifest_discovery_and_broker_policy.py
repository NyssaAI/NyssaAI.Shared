"""Unit tests for local/user manifest discovery precedence and broker routing policy."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

from nyssa_ai_configuration import (
    BootstrapOptions,
    ConfigurationClient,
    ConfigurationManifestAdmin,
    ConfigurationManifestReader,
    ConfigurationManifestWriter,
    KeyringInMemory,
    ManifestBrokerInfo,
    ProtectedFileSystem,
    VaultOptions,
)
from nyssa_ai_configuration.configuration_bootstrap import ConfigurationBootstrap


def _write_private_manifest(manifest_path: Path, content: str) -> None:
    dir_res = ProtectedFileSystem.create_directory(manifest_path.parent)
    assert dir_res.ok, dir_res.message
    file_res = ProtectedFileSystem.create_file(manifest_path, content)
    assert file_res.ok, file_res.message


def _make_writable_by_others(file_path: Path) -> None:
    if sys.platform == "win32":
        subprocess.run(
            ["icacls.exe", str(file_path), "/grant", "*S-1-1-0:W"],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    else:
        file_path.chmod(0o622)


def test_resolve_effective_manifest_path_explicit_manifest_pin_wins_over_local(tmp_path: Path) -> None:
    """Explicit manifest_path wins over an existing local application manifest with is_local_manifest=False."""
    runtime_root = tmp_path / "runtime"
    local_manifest = runtime_root / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(local_manifest, '{"version": 1, "applications": {}}')
    explicit_manifest = tmp_path / "explicit" / "config-manifest.json"

    options = BootstrapOptions(
        application_name="orders",
        runtime_root=str(runtime_root),
        manifest_path=str(explicit_manifest),
        home_directory=str(tmp_path),
        bypass_broker=True,
    )

    resolved, is_local = ConfigurationManifestReader.resolve_effective_manifest_path(options)

    assert resolved == explicit_manifest.resolve()
    assert is_local is False


def test_resolve_effective_manifest_path_explicit_default_pin_wins_over_local(tmp_path: Path) -> None:
    """Explicitly pinning the default manifest path skips local manifest discovery."""
    runtime_root = tmp_path / "runtime"
    local_manifest = runtime_root / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(local_manifest, '{"version": 1, "applications": {}}')
    default_manifest = ConfigurationManifestReader.default_manifest_path(tmp_path)

    options = BootstrapOptions(
        application_name="orders",
        runtime_root=str(runtime_root),
        manifest_path=str(default_manifest),
        home_directory=str(tmp_path),
    )

    resolved, is_local = ConfigurationManifestReader.resolve_effective_manifest_path(options)

    assert resolved == default_manifest
    assert is_local is False


def test_resolve_effective_manifest_path_allow_local_discovery_false_uses_default(tmp_path: Path) -> None:
    """Setting allow_local_manifest_discovery=False ignores local manifest and returns the default manifest."""
    runtime_root = tmp_path / "runtime"
    local_manifest = runtime_root / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(local_manifest, '{"version": 1, "applications": {}}')
    default_manifest = ConfigurationManifestReader.default_manifest_path(tmp_path)

    options = BootstrapOptions(
        application_name="orders",
        runtime_root=str(runtime_root),
        home_directory=str(tmp_path),
        allow_local_manifest_discovery=False,
    )

    resolved, is_local = ConfigurationManifestReader.resolve_effective_manifest_path(options)

    assert resolved == default_manifest
    assert is_local is False


def test_resolve_effective_manifest_path_local_manifest_present_wins(tmp_path: Path) -> None:
    """When present under runtime_root/.nyssa-ai/config-manifest.json, the local manifest wins with is_local=True."""
    runtime_root = tmp_path / "runtime"
    local_manifest = runtime_root / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(local_manifest, '{"version": 1, "applications": {}}')

    options = BootstrapOptions(
        application_name="orders",
        runtime_root=str(runtime_root),
        home_directory=str(tmp_path),
    )

    resolved, is_local = ConfigurationManifestReader.resolve_effective_manifest_path(options)

    assert resolved == local_manifest.resolve()
    assert is_local is True


def test_resolve_effective_manifest_path_local_manifest_absent_falls_back_to_default(tmp_path: Path) -> None:
    """When no local manifest exists under runtime_root, resolution falls back to the user master manifest."""
    runtime_root = tmp_path / "runtime"
    runtime_root.mkdir(parents=True, exist_ok=True)
    default_manifest = ConfigurationManifestReader.default_manifest_path(tmp_path)

    options = BootstrapOptions(
        application_name="orders",
        runtime_root=str(runtime_root),
        home_directory=str(tmp_path),
    )

    resolved, is_local = ConfigurationManifestReader.resolve_effective_manifest_path(options)

    assert resolved == default_manifest
    assert is_local is False


def test_read_manifest_and_application_evaluate_broker_truth_table_global_enabled(tmp_path: Path) -> None:
    """Global broker.isEnabled=True routes apps without useBroker=False and makes configurationDirectory optional."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(
        manifest_path,
        json.dumps(
            {
                "version": 1,
                "broker": {
                    "isEnabled": True,
                    "endpoint": "nyssa-config-custom",
                },
                "applications": {
                    "inherited-broker-app": {},
                    "explicit-opt-out": {
                        "useBroker": False,
                        "configurationDirectory": "local-opt-out",
                    },
                    "explicit-opt-out-no-dir": {
                        "useBroker": False,
                    },
                    "explicit-opt-in": {
                        "useBroker": True,
                    },
                },
            }
        ),
    )

    snap_res = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snap_res.ok, snap_res.message
    snapshot = snap_res.value
    assert snapshot.broker == ManifestBrokerInfo(is_enabled=True, endpoint="nyssa-config-custom")

    by_name = {app.name: app for app in snapshot.applications}
    inherited = by_name["inherited-broker-app"]
    assert inherited.use_broker is None
    assert inherited.effective_use_broker is True
    assert inherited.configuration_directory == ""

    opt_out = by_name["explicit-opt-out"]
    assert opt_out.use_broker is False
    assert opt_out.effective_use_broker is False

    opt_in = by_name["explicit-opt-in"]
    assert opt_in.use_broker is True
    assert opt_in.effective_use_broker is True

    doc_res = ConfigurationManifestReader.read_manifest(manifest_path)
    assert doc_res.ok, doc_res.message
    assert doc_res.value.broker == ManifestBrokerInfo(is_enabled=True, endpoint="nyssa-config-custom")

    read_inherited = ConfigurationManifestReader.read_application(manifest_path, "inherited-broker-app")
    assert read_inherited.ok, read_inherited.message
    assert read_inherited.value.use_broker is None
    assert read_inherited.value.effective_use_broker is True
    assert read_inherited.value.configuration_directory == ""

    read_opt_out = ConfigurationManifestReader.read_application(manifest_path, "explicit-opt-out")
    assert read_opt_out.ok, read_opt_out.message
    assert read_opt_out.value.use_broker is False
    assert read_opt_out.value.effective_use_broker is False

    read_opt_out_missing_dir = ConfigurationManifestReader.read_application(manifest_path, "explicit-opt-out-no-dir")
    assert not read_opt_out_missing_dir.ok
    assert read_opt_out_missing_dir.category == "NotFound"


def test_read_manifest_and_application_evaluate_broker_truth_table_global_disabled_and_omitted(tmp_path: Path) -> None:
    """When global broker is disabled or omitted, default apps stay local while useBroker=True opts in."""
    disabled_manifest = tmp_path / "disabled" / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(
        disabled_manifest,
        json.dumps(
            {
                "version": 1,
                "broker": {
                    "isEnabled": False,
                    "endpoint": "nyssa-config-custom",
                },
                "applications": {
                    "local-default": {
                        "configurationDirectory": "local-default",
                    },
                    "broker-opt-in": {
                        "useBroker": True,
                    },
                },
            }
        ),
    )

    snap_res = ConfigurationManifestAdmin.read_manifest(disabled_manifest)
    assert snap_res.ok, snap_res.message
    snapshot = snap_res.value
    assert snapshot.broker == ManifestBrokerInfo(is_enabled=False, endpoint="nyssa-config-custom")

    by_name = {app.name: app for app in snapshot.applications}
    assert by_name["local-default"].use_broker is None
    assert by_name["local-default"].effective_use_broker is False
    assert by_name["broker-opt-in"].use_broker is True
    assert by_name["broker-opt-in"].effective_use_broker is True

    read_opt_in = ConfigurationManifestReader.read_application(disabled_manifest, "broker-opt-in")
    assert read_opt_in.ok, read_opt_in.message
    assert read_opt_in.value.effective_use_broker is True

    omitted_manifest = tmp_path / "omitted" / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(
        omitted_manifest,
        json.dumps(
            {
                "version": 1,
                "applications": {
                    "local-app": {"configurationDirectory": "local-app"},
                    "opt-in": {"useBroker": True},
                },
            }
        ),
    )

    omitted_snap = ConfigurationManifestAdmin.read_manifest(omitted_manifest)
    assert omitted_snap.ok, omitted_snap.message
    assert omitted_snap.value.broker == ManifestBrokerInfo(is_enabled=False, endpoint=None)
    omitted_apps = {app.name: app for app in omitted_snap.value.applications}
    assert omitted_apps["local-app"].effective_use_broker is False
    assert omitted_apps["opt-in"].effective_use_broker is True


@pytest.mark.parametrize(
    "payload",
    [
        {"version": 1, "broker": "invalid", "applications": {}},
        {"version": 1, "broker": {"isEnabled": "true"}, "applications": {}},
        {"version": 1, "broker": {"isEnabled": True, "endpoint": ""}, "applications": {}},
        {"version": 1, "broker": {"isEnabled": True, "endpoint": "   "}, "applications": {}},
        {"version": 1, "broker": {"isEnabled": True, "endpoint": "bad\nendpoint"}, "applications": {}},
        {"version": 1, "applications": {"app": {"useBroker": "yes", "configurationDirectory": "app"}}},
    ],
)
def test_read_manifest_rejects_invalid_broker_configuration(tmp_path: Path, payload: dict[str, object]) -> None:
    """Invalid broker sections, endpoints, or non-boolean useBroker flags fail closed with Validation."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(manifest_path, json.dumps(payload))

    res = ConfigurationManifestReader.read_manifest(manifest_path)

    assert not res.ok
    assert res.category == "Validation"


def test_bypass_broker_true_forces_local_mode_even_when_broker_enabled(tmp_path: Path) -> None:
    """Setting bypass_broker=True forces local file storage even when manifest enables broker routing."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    local_dir = tmp_path / "local-app"
    unreachable_endpoint = (
        f"nyssa-config-unreachable-{uuid.uuid4().hex}"
        if sys.platform == "win32"
        else str(tmp_path / "missing.sock")
    )

    _write_private_manifest(
        manifest_path,
        json.dumps(
            {
                "version": 1,
                "broker": {
                    "isEnabled": True,
                    "endpoint": unreachable_endpoint,
                },
                "applications": {
                    "bypass-app": {
                        "useBroker": True,
                        "configurationDirectory": str(local_dir),
                    },
                },
            }
        ),
    )

    without_bypass = ConfigurationClient.create(
        BootstrapOptions(
            application_name="bypass-app",
            manifest_path=str(manifest_path),
            bypass_broker=False,
        ),
        keyring=KeyringInMemory(),
    )
    assert without_bypass.ok, without_bypass.message
    blocked_read = without_bypass.value.get("mail", "host")
    assert not blocked_read.ok
    assert blocked_read.category == "Unavailable"
    assert not local_dir.exists()

    created = ConfigurationClient.create(
        BootstrapOptions(
            application_name="bypass-app",
            manifest_path=str(manifest_path),
            bypass_broker=True,
        ),
        keyring=KeyringInMemory(),
    )
    assert created.ok, created.message
    client = created.value

    set_res = client.set("mail", "host", "local.bypass.test")
    assert set_res.ok, set_res.message

    get_res = client.get("mail", "host")
    assert get_res.ok, get_res.message
    assert get_res.value == "local.bypass.test"
    assert (local_dir / "mail.json").is_file()


def test_set_broker_policy_validates_preserves_siblings_and_compacts_when_disabled_and_null_endpoint(
    tmp_path: Path,
) -> None:
    """set_broker_policy validates arguments, preserves sibling sections, and omits broker when disabled & null."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    keyring = KeyringInMemory()

    blank_path = ConfigurationManifestAdmin.set_broker_policy(" ", True)
    assert not blank_path.ok and blank_path.category == "Validation"

    bad_ep_nl = ConfigurationManifestAdmin.set_broker_policy(manifest_path, True, "bad\nendpoint")
    assert not bad_ep_nl.ok and bad_ep_nl.category == "Validation"

    bad_ep_blank = ConfigurationManifestAdmin.set_broker_policy(manifest_path, True, "   ")
    assert not bad_ep_blank.ok and bad_ep_blank.category == "Validation"

    bad_timeout = ConfigurationManifestAdmin.set_broker_policy(manifest_path, True, lock_timeout_ms=0)
    assert not bad_timeout.ok and bad_timeout.category == "Validation"

    assert ConfigurationManifestAdmin.set_application(manifest_path, "orders", lock_timeout_ms=4500).ok
    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "common-smtp", "orders").ok
    assert ConfigurationManifestWriter().set_vault(
        manifest_path,
        VaultOptions(
            name="bws-prod",
            kind="bitwarden-secrets",
            settings={"projectId": "proj-1"},
            secrets={"accessToken": "token-secret"},
        ),
        keyring=keyring,
    ).ok

    enabled = ConfigurationManifestAdmin.set_broker_policy(manifest_path, is_enabled=True, endpoint="nyssa-config-custom")
    assert enabled.ok, enabled.message

    after_enable = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert after_enable.ok, after_enable.message
    assert after_enable.value.broker == ManifestBrokerInfo(is_enabled=True, endpoint="nyssa-config-custom")
    assert len(after_enable.value.applications) == 1
    app = after_enable.value.applications[0]
    assert app.effective_use_broker is True
    assert app.lock_timeout_ms == 4500
    assert app.shared_namespaces == ("common-smtp",)
    assert "common-smtp" in after_enable.value.namespace_registry
    assert [v.name for v in after_enable.value.key_vaults] == ["bws-prod"]

    # Disabling with a non-null endpoint retains the broker object with endpoint on disk.
    disabled_with_ep = ConfigurationManifestAdmin.set_broker_policy(
        manifest_path, is_enabled=False, endpoint="nyssa-config-custom"
    )
    assert disabled_with_ep.ok, disabled_with_ep.message
    raw_disabled = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert raw_disabled["broker"] == {"isEnabled": False, "endpoint": "nyssa-config-custom"}

    # Disabling with null endpoint writes compact JSON omitting "broker".
    compacted = ConfigurationManifestAdmin.set_broker_policy(manifest_path, is_enabled=False, endpoint=None)
    assert compacted.ok, compacted.message

    after_compact = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert after_compact.ok, after_compact.message
    assert after_compact.value.broker == ManifestBrokerInfo(is_enabled=False, endpoint=None)
    assert after_compact.value.applications[0].effective_use_broker is False
    assert after_compact.value.applications[0].shared_namespaces == ("common-smtp",)
    assert [v.name for v in after_compact.value.key_vaults] == ["bws-prod"]

    raw_compacted = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert "broker" not in raw_compacted


def test_set_application_broker_override_validates_preserves_fields_and_clears_when_none(tmp_path: Path) -> None:
    """set_application_broker_override validates inputs, preserves app/sibling fields, and omits useBroker when None."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    keyring = KeyringInMemory()

    assert ConfigurationManifestAdmin.set_application_broker_override(" ", "orders", True).category == "Validation"
    assert ConfigurationManifestAdmin.set_application_broker_override(manifest_path, "bad/app", True).category == "Validation"
    assert ConfigurationManifestAdmin.set_application_broker_override(manifest_path, "orders", True, lock_timeout_ms=0).category == "Validation"
    assert ConfigurationManifestAdmin.set_application_broker_override(manifest_path, "orders", True).category == "NotFound"

    assert ConfigurationManifestAdmin.set_application(manifest_path, "orders", "apps/orders", lock_timeout_ms=3000).ok
    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "common-smtp", "orders").ok
    assert ConfigurationManifestWriter().set_vault(
        manifest_path,
        VaultOptions(name="v1", kind="bitwarden-secrets"),
        keyring=keyring,
    ).ok
    assert ConfigurationManifestAdmin.set_broker_policy(manifest_path, is_enabled=True).ok

    # Opt out while global broker is enabled.
    opt_out = ConfigurationManifestAdmin.set_application_broker_override(manifest_path, "orders", False)
    assert opt_out.ok, opt_out.message
    snap1 = ConfigurationManifestAdmin.read_manifest(manifest_path).throw_if_error()
    assert len(snap1.applications) == 1
    app1 = snap1.applications[0]
    assert app1.use_broker is False
    assert app1.effective_use_broker is False
    assert Path(app1.configuration_directory) == (manifest_path.parent / "apps" / "orders").resolve()
    assert app1.lock_timeout_ms == 3000
    assert app1.shared_namespaces == ("common-smtp",)
    assert [v.name for v in snap1.key_vaults] == ["v1"]

    # Clear override -> inherits global broker.isEnabled == True and omits "useBroker" on disk.
    cleared = ConfigurationManifestAdmin.set_application_broker_override(manifest_path, "orders", None)
    assert cleared.ok, cleared.message
    snap2 = ConfigurationManifestAdmin.read_manifest(manifest_path).throw_if_error()
    app2 = snap2.applications[0]
    assert app2.use_broker is None
    assert app2.effective_use_broker is True
    raw_cleared = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert "useBroker" not in raw_cleared["applications"]["orders"]

    # Disable global broker, then opt in for this application.
    assert ConfigurationManifestAdmin.set_broker_policy(manifest_path, is_enabled=False).ok
    opt_in = ConfigurationManifestAdmin.set_application_broker_override(manifest_path, "orders", True)
    assert opt_in.ok, opt_in.message
    snap3 = ConfigurationManifestAdmin.read_manifest(manifest_path).throw_if_error()
    app3 = snap3.applications[0]
    assert app3.use_broker is True
    assert app3.effective_use_broker is True


def test_check_health_allows_omitted_configuration_directory_only_when_effective_use_broker_true(tmp_path: Path) -> None:
    """check_health permits missing configurationDirectory only when effective_use_broker is True."""
    healthy_manifest = tmp_path / "healthy" / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(
        healthy_manifest,
        json.dumps(
            {
                "version": 1,
                "broker": {"isEnabled": True},
                "applications": {
                    "broker-inherited": {},
                    "broker-explicit": {"useBroker": True},
                },
            }
        ),
    )

    healthy = ConfigurationManifestAdmin.check_health(healthy_manifest).throw_if_error()
    assert healthy.exists is True
    assert healthy.is_private_file is True
    assert healthy.application_count == 2
    assert healthy.issues == ()

    opt_in_manifest = tmp_path / "opt-in" / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(
        opt_in_manifest,
        json.dumps(
            {
                "version": 1,
                "applications": {
                    "broker-opt-in": {"useBroker": True},
                },
            }
        ),
    )

    opt_in_health = ConfigurationManifestAdmin.check_health(opt_in_manifest).throw_if_error()
    assert opt_in_health.issues == ()

    opt_out_manifest = tmp_path / "opt-out" / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(
        opt_out_manifest,
        json.dumps(
            {
                "version": 1,
                "broker": {"isEnabled": True},
                "applications": {
                    "opt-out-no-dir": {"useBroker": False},
                },
            }
        ),
    )

    opt_out_health = ConfigurationManifestAdmin.check_health(opt_out_manifest).throw_if_error()
    assert len(opt_out_health.issues) > 0


def test_local_manifest_writable_by_others_fails_closed_without_fallback(tmp_path: Path) -> None:
    """An insecure local application manifest writable by other accounts fails closed without user-manifest fallback."""
    runtime_root = tmp_path / "runtime"
    user_home = tmp_path / "user-home"
    local_manifest = runtime_root / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(
        local_manifest,
        json.dumps(
            {
                "version": 1,
                "applications": {
                    "local-unsafe": {"configurationDirectory": "local-data"},
                },
            }
        ),
    )
    _make_writable_by_others(local_manifest)

    res = ConfigurationClient.create(
        BootstrapOptions(
            application_name="local-unsafe",
            runtime_root=str(runtime_root),
            home_directory=str(user_home),
        ),
        keyring=KeyringInMemory(),
    )

    assert not res.ok
    assert res.category == "Forbidden"
    assert "writable" in res.message.lower()
    assert str(local_manifest.resolve()) in res.message or str(local_manifest) in res.message
    assert not (local_manifest.parent / "local-data").exists()
    assert not (user_home / ".nyssa-ai" / "config-manifest.json").exists()


def test_resolve_effective_manifest_path_uses_entrypoint_or_executable_dir_never_cwd(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When runtime_root is omitted, local discovery checks sys.argv[0] or sys.executable parent, never Path.cwd()."""
    cwd_dir = tmp_path / "cwd-dir"
    cwd_manifest = cwd_dir / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(cwd_manifest, '{"version": 1, "applications": {}}')
    monkeypatch.chdir(cwd_dir)

    user_home = tmp_path / "user-home"
    default_manifest = ConfigurationManifestReader.default_manifest_path(user_home)

    entry_dir = tmp_path / "entry-dir"
    entry_dir.mkdir(parents=True, exist_ok=True)
    entry_script = entry_dir / "app.py"
    entry_script.write_text("print('hi')\n", encoding="utf-8")
    entry_manifest = entry_dir / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(entry_manifest, '{"version": 1, "applications": {}}')

    exe_dir = tmp_path / "exe-dir"
    exe_dir.mkdir(parents=True, exist_ok=True)
    fake_exe = exe_dir / ("python.exe" if sys.platform == "win32" else "python")
    fake_exe.write_text("", encoding="utf-8")
    exe_manifest = exe_dir / ".nyssa-ai" / "config-manifest.json"
    _write_private_manifest(exe_manifest, '{"version": 1, "applications": {}}')

    monkeypatch.setattr(sys, "executable", str(fake_exe))

    # 1. Existing file in sys.argv[0] resolves relative to entrypoint parent.
    monkeypatch.setattr(sys, "argv", [str(entry_script)])
    resolved_entry, is_local_entry = ConfigurationManifestReader.resolve_effective_manifest_path(
        BootstrapOptions(application_name="orders", home_directory=str(user_home))
    )
    assert resolved_entry == entry_manifest.resolve()
    assert is_local_entry is True

    # 2. Non-file or empty sys.argv falls back to sys.executable parent (never cwd).
    for non_file_argv in (["-c"], ["missing-script.py"], []):
        monkeypatch.setattr(sys, "argv", non_file_argv)
        resolved_exe, is_local_exe = ConfigurationManifestReader.resolve_effective_manifest_path(
            BootstrapOptions(application_name="orders", home_directory=str(user_home))
        )
        assert resolved_exe == exe_manifest.resolve()
        assert is_local_exe is True

    # 3. When neither entrypoint nor executable dir has a local manifest, cwd manifest is still ignored.
    clean_entry_dir = tmp_path / "clean-entry"
    clean_entry_dir.mkdir(parents=True, exist_ok=True)
    clean_script = clean_entry_dir / "app.py"
    clean_script.write_text("print('clean')\n", encoding="utf-8")
    clean_exe_dir = tmp_path / "clean-exe"
    clean_exe_dir.mkdir(parents=True, exist_ok=True)
    clean_exe = clean_exe_dir / "python"
    clean_exe.write_text("", encoding="utf-8")

    monkeypatch.setattr(sys, "argv", [str(clean_script)])
    monkeypatch.setattr(sys, "executable", str(clean_exe))
    resolved_default, is_local_default = ConfigurationManifestReader.resolve_effective_manifest_path(
        BootstrapOptions(application_name="orders", home_directory=str(user_home))
    )
    assert resolved_default == default_manifest
    assert is_local_default is False


def test_bypass_broker_true_auto_provisions_missing_configuration_directory(tmp_path: Path) -> None:
    """bypass_broker=True with auto_provision_application=True provisions missing configurationDirectory on existing apps."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    unreachable_endpoint = (
        f"nyssa-config-unreachable-{uuid.uuid4().hex}"
        if sys.platform == "win32"
        else str(tmp_path / "missing.sock")
    )

    _write_private_manifest(
        manifest_path,
        json.dumps(
            {
                "version": 1,
                "broker": {
                    "isEnabled": True,
                    "endpoint": unreachable_endpoint,
                },
                "applications": {
                    "broker-no-dir": {
                        "useBroker": True,
                    },
                    "broker-no-dir-optout": {
                        "useBroker": True,
                    },
                },
            }
        ),
    )

    denied = ConfigurationClient.create(
        BootstrapOptions(
            application_name="broker-no-dir-optout",
            manifest_path=str(manifest_path),
            bypass_broker=True,
            auto_provision_application=False,
        ),
        keyring=KeyringInMemory(),
    )
    assert not denied.ok
    assert denied.category == "NotFound"

    provisioned = ConfigurationClient.create(
        BootstrapOptions(
            application_name="broker-no-dir",
            manifest_path=str(manifest_path),
            bypass_broker=True,
            auto_provision_application=True,
        ),
        keyring=KeyringInMemory(),
    )
    assert provisioned.ok, provisioned.message
    client = provisioned.value

    expected_dir = (manifest_path.parent / "broker-no-dir").resolve()
    assert Path(client.configuration_directory) == expected_dir
    assert client.set("mail", "host", "local.autoprovision.test").ok
    get_res = client.get("mail", "host")
    assert get_res.ok and get_res.value == "local.autoprovision.test"
    assert (expected_dir / "mail.json").is_file()

    snap = ConfigurationManifestAdmin.read_manifest(manifest_path).throw_if_error()
    by_name = {app.name: app for app in snap.applications}
    assert by_name["broker-no-dir"].use_broker is True
    assert Path(by_name["broker-no-dir"].configuration_directory) == expected_dir


def test_compute_local_key_account_uses_lexical_abspath_without_symlink_dereference(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """compute_local_key_account hashes lexical abspath parent without calling Path.resolve()."""
    real_root = tmp_path / "real-root"
    (real_root / ".nyssa-ai").mkdir(parents=True, exist_ok=True)
    link_root = tmp_path / "link-root"

    if sys.platform == "win32":
        subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link_root), str(real_root)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    else:
        os.symlink(real_root, link_root)

    link_manifest = link_root / ".nyssa-ai" / "config-manifest.json"
    real_manifest = real_root / ".nyssa-ai" / "config-manifest.json"

    def _forbid_resolve(_self: Path, strict: bool = False) -> Path:
        del strict
        raise AssertionError("compute_local_key_account must not dereference symlinks via Path.resolve()")

    monkeypatch.setattr(Path, "resolve", _forbid_resolve)

    link_account = ConfigurationBootstrap.compute_local_key_account("orders", link_manifest)
    real_account = ConfigurationBootstrap.compute_local_key_account("orders", real_manifest)

    expected_dir = os.path.dirname(os.path.abspath(str(link_manifest))).replace("\\", "/").rstrip("/")
    if sys.platform == "win32":
        expected_dir = expected_dir.lower()
    expected_hex = hashlib.sha256(expected_dir.encode("utf-8")).hexdigest()[:16]

    assert link_account == f"orders@local:{expected_hex}"
    assert link_account != real_account
