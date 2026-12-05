"""Unit tests for directory-scoped local manifest keyring slots and shared namespace encryption custody."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

from nyssa_ai_configuration import (
    BootstrapOptions,
    ConfigurationCipherAesGcm,
    ConfigurationClient,
    ConfigurationManifestAdmin,
    KeyringInMemory,
)


def _compute_local_key_name(application_name: str, local_manifest_path: Path) -> str:
    manifest_dir = str(local_manifest_path.resolve().parent).replace("\\", "/").rstrip("/")
    if sys.platform == "win32":
        manifest_dir = manifest_dir.lower()
    hex16 = hashlib.sha256(manifest_dir.encode("utf-8")).hexdigest()[:16]
    return f"{application_name}@local:{hex16}"


def test_local_application_manifest_uses_directory_scoped_keyring_slot_isolated_from_user_master_manifest(
    tmp_path: Path,
) -> None:
    """Local application manifests isolate private keys under <app>@local:<16-hex> without touching master <app>."""
    keyring = KeyringInMemory()

    user_home = tmp_path / "user-home"
    master_manifest = user_home / ".nyssa-ai" / "config-manifest.json"
    master_dir = tmp_path / "master-orders"
    assert ConfigurationManifestAdmin.set_application(master_manifest, "orders", master_dir).ok

    runtime_root = tmp_path / "deployed-service"
    local_manifest = runtime_root / ".nyssa-ai" / "config-manifest.json"
    assert ConfigurationManifestAdmin.set_application(local_manifest, "orders", "orders-local-data").ok

    # 1. User Master Manifest path uses ("nyssa-ai-configuration", "orders")
    master_opts = BootstrapOptions(
        application_name="orders",
        manifest_path=str(master_manifest),
        home_directory=str(user_home),
    )
    master_created = ConfigurationClient.create(master_opts, keyring=keyring)
    assert master_created.ok, master_created.message
    master_config = master_created.value
    assert master_config.set("database", "password", "master-secret", provider="aesLocal").ok
    master_read = master_config.get("database", "password")
    assert master_read.ok and master_read.value == "master-secret"

    master_key_res = keyring.get_key("nyssa-ai-configuration", "orders")
    assert master_key_res.ok and master_key_res.value is not None
    master_key_material = master_key_res.value
    assert len(master_key_material) == 32

    # 2. Local Application Manifest path uses ("nyssa-ai-configuration", "orders@local:<16-hex>")
    local_opts = BootstrapOptions(
        application_name="orders",
        runtime_root=str(runtime_root / "."),
        home_directory=str(user_home),
    )
    local_created = ConfigurationClient.create(local_opts, keyring=keyring)
    assert local_created.ok, local_created.message
    local_config = local_created.value
    assert local_config.set("database", "password", "local-secret", provider="aesLocal").ok
    local_read = local_config.get("database", "password")
    assert local_read.ok and local_read.value == "local-secret"

    expected_local_key = _compute_local_key_name("orders", local_manifest)
    local_key_res = keyring.get_key("nyssa-ai-configuration", expected_local_key)
    assert local_key_res.ok and local_key_res.value is not None
    local_key_material = local_key_res.value
    assert len(local_key_material) == 32
    assert local_key_material != master_key_material
    master_key_check = keyring.get_key("nyssa-ai-configuration", "orders")
    assert master_key_check.ok and master_key_check.value == master_key_material

    # 3. Re-opening master and local still reads their distinct secrets cleanly.
    master_verify = ConfigurationClient.create(master_opts, keyring=keyring)
    assert master_verify.ok, master_verify.message
    master_verify_read = master_verify.value.get("database", "password")
    assert master_verify_read.ok and master_verify_read.value == "master-secret"

    local_verify = ConfigurationClient.create(
        BootstrapOptions(
            application_name="orders",
            runtime_root=str(runtime_root),
            home_directory=str(user_home),
        ),
        keyring=keyring,
    )
    assert local_verify.ok, local_verify.message
    local_verify_read = local_verify.value.get("database", "password")
    assert local_verify_read.ok and local_verify_read.value == "local-secret"


def test_shared_namespace_two_same_user_apps_seal_and_unseal_aes_local_entries_via_shared_keyring_slot(
    tmp_path: Path,
) -> None:
    """Two same-user apps opting into a shared namespace seal/unseal aesLocal entries via _shared/<ns> and shared/<ns> AAD."""
    keyring = KeyringInMemory()
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"

    assert ConfigurationManifestAdmin.set_application(manifest_path, "app-alpha").ok
    assert ConfigurationManifestAdmin.set_application(manifest_path, "app-beta").ok
    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "common-db", "app-alpha").ok
    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "common-db", "app-beta").ok

    alpha_res = ConfigurationClient.create(
        BootstrapOptions(application_name="app-alpha", manifest_path=str(manifest_path)),
        keyring=keyring,
    )
    beta_res = ConfigurationClient.create(
        BootstrapOptions(application_name="app-beta", manifest_path=str(manifest_path)),
        keyring=keyring,
    )
    assert alpha_res.ok, alpha_res.message
    assert beta_res.ok, beta_res.message
    alpha = alpha_res.value
    beta = beta_res.value

    assert alpha.set("common-db", "password", "shared-secret-v1", provider="aesLocal").ok
    assert alpha.set("private-ns", "token", "alpha-private-secret", provider="aesLocal").ok

    # Verify shared keyring slot exists and is distinct from app-alpha's private key.
    shared_key_res = keyring.get_key("nyssa-ai-configuration", "_shared/common-db")
    alpha_key_res = keyring.get_key("nyssa-ai-configuration", "app-alpha")
    assert shared_key_res.ok and shared_key_res.value is not None
    assert alpha_key_res.ok and alpha_key_res.value is not None
    assert shared_key_res.value != alpha_key_res.value

    # Verify AAD is ("shared/common-db", "password") on the sealed disk entry.
    shared_file = manifest_path.parent / "shared" / "common-db.json"
    shared_doc = json.loads(shared_file.read_text(encoding="utf-8"))
    sealed_ciphertext = shared_doc["password"]["value"]
    cipher = ConfigurationCipherAesGcm.create(shared_key_res.value).throw_if_error()
    opened_shared = cipher.open(sealed_ciphertext, "shared/common-db", "password")
    assert opened_shared.ok and opened_shared.value == "shared-secret-v1"
    wrong_aad = cipher.open(sealed_ciphertext, "common-db", "password")
    assert not wrong_aad.ok

    # Beta unseals alpha's shared secret and rotates it while preserving aesLocal.
    beta_read = beta.get("common-db", "password")
    assert beta_read.ok and beta_read.value == "shared-secret-v1"
    assert beta.set("common-db", "password", "shared-secret-v2").ok

    # Alpha reads beta's rotated secret.
    alpha_read = alpha.get("common-db", "password")
    assert alpha_read.ok and alpha_read.value == "shared-secret-v2"

    # Unlisted private namespace remains isolated to app-alpha.
    missing = beta.get("private-ns", "token")
    assert not missing.ok
    assert missing.category == "NotFound"
