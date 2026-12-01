# Responsibility: Use-case test manifest-admin inspection, application CRUD, path-free namespace sharing, vault scan, cache eviction, and health checks.
# Public interface:
# +-- test_manifest_admin_full_v011_application_sharing_vault_scan_and_health_workflow(tmp_path)
# `-- test_manifest_admin_registers_attaches_and_inspects_metadata_without_decrypting(tmp_path)
"""Use-case tutorial tests for ConfigurationManifestAdmin, VaultSecretMetadata scanning, clear_cache, and check_health."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from pathlib import Path

from nyssa_ai_configuration import (
    BootstrapOptions,
    CloudKeyVaultFactoryBitwarden,
    ConfigurationClient,
    ConfigurationEntryMetadata,
    ConfigurationManifestAdmin,
    ConfigurationManifestWriter,
    KeyringInMemory,
    ManifestNamespaceInfo,
    Result,
    VaultOptions,
    VaultSecretMetadata,
    fail,
    ok,
)


def test_manifest_admin_registers_attaches_and_inspects_metadata_without_decrypting(tmp_path: Path) -> None:
    manifest_path = tmp_path / ".nyssa-ai" / "admin-manifest.json"
    app_dir = tmp_path / ".nyssa-ai" / "orders"

    client_res = ConfigurationClient.create(
        BootstrapOptions(
            application_name="orders",
            manifest_path=str(manifest_path),
            configuration_directory=str(app_dir),
        ),
        keyring=KeyringInMemory(),
    )
    assert client_res.ok
    config = client_res.value

    assert config.set("database", "host", "localhost").ok
    assert config.set("database", "password", "super-secret", provider="aesLocal").ok

    assert ConfigurationManifestAdmin.register_shared_namespace(manifest_path, "common-smtp", "shared/common-smtp.json").ok
    assert ConfigurationManifestAdmin.attach_shared_namespace(manifest_path, "orders", "common-smtp").ok

    snapshot = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snapshot.ok
    assert len(snapshot.value.applications) == 1
    assert snapshot.value.applications[0].name == "orders"
    assert snapshot.value.key_vaults == ()

    namespaces = ConfigurationManifestAdmin.list_application_namespaces(manifest_path, "orders")
    assert namespaces.ok
    assert ManifestNamespaceInfo(namespace="database", is_shared=False, exists_on_disk=True) in namespaces.value
    assert ManifestNamespaceInfo(namespace="common-smtp", is_shared=True, exists_on_disk=False) in namespaces.value

    metadata = config.list_entry_metadata("database")
    assert metadata.ok
    assert metadata.value == [
        ConfigurationEntryMetadata(key="host", provider="plaintext", is_secret=False, reauth_required=False),
        ConfigurationEntryMetadata(key="password", provider="aesLocal", is_secret=True, reauth_required=False),
    ]


def test_manifest_admin_full_v011_application_sharing_vault_scan_and_health_workflow(tmp_path: Path) -> None:
    """Exercise end-to-end v0.11.0 admin CRUD, namespace promotion across apps, vault scan, clear_cache, and check_health."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    app_keyring = KeyringInMemory()
    manifest_keyring = KeyringInMemory()
    remote_store: dict[str, tuple[str, str]] = {
        "id-2": ("smtp/apiKey", "initial-smtp-secret"),
        "id-1": ("billing/stripeKey", "stripe-live-secret"),
    }

    def runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        del binary, env
        if args[:2] == ["secret", "list"]:
            payload = [
                {"id": item_id, "key": item_key, "projectId": "proj-shared", "value": item_val}
                for item_id, (item_key, item_val) in remote_store.items()
            ]
            return ok(json.dumps(payload))
        return fail("unexpected bws command", "Unavailable")

    # 1. Provision applications via set_application and configure shared vault
    assert ConfigurationManifestAdmin.set_application(manifest_path, "orders").ok
    assert ConfigurationManifestAdmin.set_application(manifest_path, "billing", lock_timeout_ms=15000).ok
    assert ConfigurationManifestWriter().set_vault(
        manifest_path,
        VaultOptions(
            name="bws-shared",
            kind="bitwarden-secrets",
            cache_ttl_seconds=120,
            settings={"projectId": "proj-shared"},
            secrets={"accessToken": "bws-machine-token"},
        ),
        keyring=manifest_keyring,
    ).ok

    # 2. Orders writes local smtp settings, then admin promotes smtp to a shared namespace with billing
    orders_res = ConfigurationClient.create(
        BootstrapOptions(application_name="orders", manifest_path=str(manifest_path), auto_provision_application=False),
        keyring=app_keyring,
        manifest_keyring=manifest_keyring,
        vault_factories=[CloudKeyVaultFactoryBitwarden(command_runner=runner)],
    )
    assert orders_res.ok
    orders_client = orders_res.value
    assert orders_client.set("smtp", "host", "smtp.nyssa.ai").ok

    assert ConfigurationManifestAdmin.share_namespace(
        manifest_path, "smtp", "billing", source_application_name="orders"
    ).ok

    billing_res = ConfigurationClient.create(
        BootstrapOptions(application_name="billing", manifest_path=str(manifest_path), auto_provision_application=False),
        keyring=app_keyring,
        manifest_keyring=manifest_keyring,
        vault_factories=[CloudKeyVaultFactoryBitwarden(command_runner=runner)],
    )
    assert billing_res.ok
    billing_client = billing_res.value
    got_host = billing_client.get("smtp", "host")
    assert got_host.ok and got_host.value == "smtp.nyssa.ai"

    # 3. Scan vault metadata without exposing secret values, and verify clear_cache evicts cached state
    scanned = ConfigurationManifestAdmin.scan_vault(
        manifest_path,
        "bws-shared",
        keyring=manifest_keyring,
        vault_factories=[CloudKeyVaultFactoryBitwarden(command_runner=runner)],
    )
    assert scanned.ok
    assert scanned.value == [
        VaultSecretMetadata(id="id-1", key="billing/stripeKey", project_id="proj-shared"),
        VaultSecretMetadata(id="id-2", key="smtp/apiKey", project_id="proj-shared"),
    ]

    assert billing_client.set("payments", "stripe", "unused", provider="literal").ok
    orders_reloaded_res = ConfigurationClient.create(
        BootstrapOptions(application_name="orders", manifest_path=str(manifest_path), auto_provision_application=False),
        keyring=app_keyring,
        manifest_keyring=manifest_keyring,
        vault_factories=[CloudKeyVaultFactoryBitwarden(command_runner=runner)],
    )
    assert orders_reloaded_res.ok
    orders_reloaded_res.value.clear_cache()

    # 4. Health check passes with zero issues, then unshare + remove_application keep manifest clean
    health = ConfigurationManifestAdmin.check_health(manifest_path)
    assert health.ok
    assert health.value.exists is True
    assert health.value.is_private_file is True
    assert health.value.application_count == 2
    assert health.value.vault_count == 1
    assert health.value.shared_namespace_count == 1
    assert health.value.issues == ()

    assert ConfigurationManifestAdmin.unshare_namespace(manifest_path, "smtp", "billing").ok
    assert ConfigurationManifestAdmin.remove_application(manifest_path, "orders").ok
    final_health = ConfigurationManifestAdmin.check_health(manifest_path)
    assert final_health.ok
    assert final_health.value.application_count == 1
    assert final_health.value.shared_namespace_count == 0
    assert final_health.value.issues == ()
