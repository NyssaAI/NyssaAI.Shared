# Responsibility: Unit-test v0.11.0 ConfigurationManifestAdmin application CRUD and path-free namespace sharing.
# Public interface:
# +-- test_remove_application_prunes_unreferenced_namespaces_without_deleting_json(tmp_path)
# +-- test_set_application_rejects_invalid_arguments(tmp_path, manifest_arg, app_name, timeout_ms, manifest_timeout_ms)
# +-- test_set_application_validates_inputs_creates_default_dir_and_preserves_fields(tmp_path)
# `-- test_share_and_unshare_namespace_promotes_source_file_and_cleans_registry(tmp_path)
"""Unit tests for ConfigurationManifestAdmin set_application, remove_application, share_namespace, and unshare_namespace."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from nyssa_ai_configuration import (
    ConfigurationManifestAdmin,
    ProtectedFileSystem,
)


@pytest.mark.parametrize(
    ("manifest_arg", "app_name", "timeout_ms", "manifest_timeout_ms"),
    [
        ("", "orders", None, 10000),
        ("   ", "orders", None, 10000),
        ("ok.json", "", None, 10000),
        ("ok.json", "   ", None, 10000),
        ("ok.json", "bad/name", None, 10000),
        ("ok.json", "bad\\name", None, 10000),
        ("ok.json", "bad\nname", None, 10000),
        ("ok.json", "bad\x00name", None, 10000),
        ("ok.json", "orders", 0, 10000),
        ("ok.json", "orders", -5, 10000),
        ("ok.json", "orders", 5000, 0),
    ],
)
def test_set_application_rejects_invalid_arguments(
    tmp_path: Path,
    manifest_arg: str,
    app_name: str,
    timeout_ms: int | None,
    manifest_timeout_ms: int,
) -> None:
    """Verify set_application rejects blank paths, slash/backslash/control-char app names, and non-positive timeouts."""
    target = manifest_arg if not manifest_arg.strip() else str(tmp_path / manifest_arg)
    res = ConfigurationManifestAdmin.set_application(
        manifest_path=target,
        application_name=app_name,
        lock_timeout_ms=timeout_ms,
        manifest_lock_timeout_ms=manifest_timeout_ms,
    )
    assert not res.ok
    assert res.category == "Validation"


def test_set_application_validates_inputs_creates_default_dir_and_preserves_fields(tmp_path: Path) -> None:
    """Verify set_application creates manifest, defaults configuration_directory to <manifest_dir>/<app>, and preserves fields on update."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"

    created = ConfigurationManifestAdmin.set_application(manifest_path, "orders")
    assert created.ok
    default_dir = (manifest_path.parent / "orders").resolve()
    assert default_dir.is_dir()

    snap1 = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snap1.ok
    assert len(snap1.value.applications) == 1
    assert snap1.value.applications[0].name == "orders"
    assert Path(snap1.value.applications[0].configuration_directory) == default_dir
    assert snap1.value.applications[0].lock_timeout_ms == 10000

    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "common-smtp", "orders").ok

    # Update only lock_timeout_ms -> preserves configuration_directory and shared_namespaces
    upd_timeout = ConfigurationManifestAdmin.set_application(manifest_path, "orders", lock_timeout_ms=25000)
    assert upd_timeout.ok
    snap2 = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snap2.ok
    assert Path(snap2.value.applications[0].configuration_directory) == default_dir
    assert snap2.value.applications[0].lock_timeout_ms == 25000
    assert snap2.value.applications[0].shared_namespaces == ("common-smtp",)

    # Update only configuration_directory -> preserves lock_timeout_ms and shared_namespaces and creates new dir
    custom_dir = tmp_path / "custom-orders"
    upd_dir = ConfigurationManifestAdmin.set_application(manifest_path, "orders", configuration_directory=custom_dir)
    assert upd_dir.ok
    assert custom_dir.is_dir()
    snap3 = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snap3.ok
    assert Path(snap3.value.applications[0].configuration_directory) == custom_dir.resolve()
    assert snap3.value.applications[0].lock_timeout_ms == 25000
    assert snap3.value.applications[0].shared_namespaces == ("common-smtp",)


def test_remove_application_prunes_unreferenced_namespaces_without_deleting_json(tmp_path: Path) -> None:
    """Verify remove_application returns NotFound when absent, prunes unreferenced registry entries, and keeps JSON files."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    missing_manifest = ConfigurationManifestAdmin.remove_application(manifest_path, "orders")
    assert not missing_manifest.ok and missing_manifest.category == "NotFound"

    assert ConfigurationManifestAdmin.set_application(manifest_path, "orders").ok
    assert ConfigurationManifestAdmin.set_application(manifest_path, "billing").ok
    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "shared-both", "orders").ok
    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "shared-both", "billing").ok
    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "orders-only", "orders").ok

    orders_json = manifest_path.parent / "orders" / "local.json"
    shared_only_json = manifest_path.parent / "shared" / "orders-only.json"
    assert ProtectedFileSystem.create_file(orders_json, '{"a":"1"}').ok
    assert ProtectedFileSystem.create_file(shared_only_json, '{"b":"2"}').ok

    missing_app = ConfigurationManifestAdmin.remove_application(manifest_path, "unknown-app")
    assert not missing_app.ok and missing_app.category == "NotFound"

    removed = ConfigurationManifestAdmin.remove_application(manifest_path, "orders")
    assert removed.ok

    snap = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snap.ok
    assert [a.name for a in snap.value.applications] == ["billing"]
    assert snap.value.namespace_registry == {"shared-both": "shared/shared-both.json"}
    assert orders_json.is_file()
    assert shared_only_json.is_file()


def test_share_and_unshare_namespace_promotes_source_file_and_cleans_registry(tmp_path: Path) -> None:
    """Verify share_namespace promotes source app file when shared file absent and unshare_namespace cleans registry at 0 refs."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    assert ConfigurationManifestAdmin.set_application(manifest_path, "orders").ok
    assert ConfigurationManifestAdmin.set_application(manifest_path, "billing").ok
    assert ConfigurationManifestAdmin.set_application(manifest_path, "shipping").ok

    bad_ns = ConfigurationManifestAdmin.share_namespace(manifest_path, "../escape", "orders")
    assert not bad_ns.ok and bad_ns.category == "Validation"
    no_app = ConfigurationManifestAdmin.share_namespace(manifest_path, "smtp", "missing")
    assert not no_app.ok and no_app.category == "NotFound"
    no_src = ConfigurationManifestAdmin.share_namespace(manifest_path, "smtp", "billing", source_application_name="missing")
    assert not no_src.ok and no_src.category == "NotFound"

    # Seed source app file <orders_dir>/smtp.json and promote via share_namespace
    source_file = manifest_path.parent / "orders" / "smtp.json"
    assert ProtectedFileSystem.create_file(source_file, '{"host":"mail.nyssa.test"}\n').ok

    promoted = ConfigurationManifestAdmin.share_namespace(
        manifest_path, "smtp", "billing", source_application_name="orders"
    )
    assert promoted.ok
    shared_file = manifest_path.parent / "shared" / "smtp.json"
    assert shared_file.is_file()
    assert not source_file.exists()
    assert json.loads(shared_file.read_text(encoding="utf-8")) == {"host": "mail.nyssa.test"}

    # When shared file already exists, sharing with source_application_name preserves shared file and attaches both
    shipping_local = manifest_path.parent / "shipping" / "smtp.json"
    assert ProtectedFileSystem.create_file(shipping_local, '{"host":"override.should.not.replace"}\n').ok
    assert ConfigurationManifestAdmin.share_namespace(
        manifest_path, "smtp", "orders", source_application_name="shipping"
    ).ok
    assert json.loads(shared_file.read_text(encoding="utf-8")) == {"host": "mail.nyssa.test"}
    assert shipping_local.is_file()

    snap = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snap.ok
    assert snap.value.namespace_registry["smtp"] == "shared/smtp.json"
    by_app = {a.name: a.shared_namespaces for a in snap.value.applications}
    assert by_app == {"billing": ("smtp",), "orders": ("smtp",), "shipping": ("smtp",)}

    assert ConfigurationManifestAdmin.unshare_namespace(manifest_path, "smtp", "orders").ok
    assert ConfigurationManifestAdmin.unshare_namespace(manifest_path, "smtp", "orders").ok
    assert ConfigurationManifestAdmin.unshare_namespace(manifest_path, "smtp", "shipping").ok
    snap_mid = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snap_mid.ok and "smtp" in snap_mid.value.namespace_registry

    assert ConfigurationManifestAdmin.unshare_namespace(manifest_path, "smtp", "billing").ok
    snap_end = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snap_end.ok and "smtp" not in snap_end.value.namespace_registry
    assert shared_file.is_file()

    missing_unshare = ConfigurationManifestAdmin.unshare_namespace(manifest_path, "smtp", "missing-app")
    assert not missing_unshare.ok and missing_unshare.category == "NotFound"
