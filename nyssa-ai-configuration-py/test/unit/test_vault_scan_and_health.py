# Responsibility: Unit-test VaultSecretMetadata, list_secrets, scan_vault, clear_cache, and check_health diagnostics.
# Public interface:
# +-- test_check_health_detects_corrupt_json_missing_dirs_orphan_namespaces_and_permissions(tmp_path)
# +-- test_clear_cache_evicts_cached_secrets_on_client_and_store(tmp_path)
# `-- test_vault_list_secrets_and_scan_vault_return_sorted_metadata_without_leaking_secrets(tmp_path)
"""Unit tests for VaultSecretMetadata, CloudKeyVault.list_secrets, scan_vault, clear_cache, and check_health."""

from __future__ import annotations

import json
import logging
import shutil
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

import nyssa_ai_configuration
from nyssa_ai_configuration import (
    BootstrapOptions,
    CloudKeyVaultBitwarden,
    CloudKeyVaultCaching,
    CloudKeyVaultFactoryBitwarden,
    ConfigurationClient,
    ConfigurationManifestAdmin,
    ConfigurationManifestReader,
    ConfigurationManifestWriter,
    KeyringInMemory,
    ManifestHealthReport,
    ProtectedFileSystem,
    Result,
    SecretCacheInMemory,
    VaultOptions,
    VaultSecretMetadata,
    fail,
    ok,
)


def test_vault_list_secrets_and_scan_vault_return_sorted_metadata_without_leaking_secrets(tmp_path: Path) -> None:
    """Verify VaultSecretMetadata, list_secrets, and scan_vault sort by key and never expose secret values or accessToken."""
    canary_token = "CANARY-BWS-MACHINE-TOKEN-SECRET-0110"
    canary_secret = "CANARY-REMOTE-DB-PASSWORD-SECRET-0110"

    def runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        del binary
        assert env.get(CloudKeyVaultBitwarden.ACCESS_TOKEN_ENV) == canary_token
        if args[:2] == ["secret", "list"]:
            payload = [
                {"id": "id-z", "key": "zeta/key", "projectId": "proj-1", "value": canary_secret},
                {"id": "id-a", "key": "alpha/key", "projectId": None, "value": canary_secret},
            ]
            return ok(json.dumps(payload))
        return fail("unexpected command", "Unavailable")

    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    keyring = KeyringInMemory()
    writer = ConfigurationManifestWriter()
    assert writer.set_vault(
        manifest_path,
        VaultOptions(
            name="bws-prod",
            kind="bitwarden-secrets",
            settings={"projectId": "proj-1"},
            secrets={"accessToken": canary_token},
        ),
        keyring=keyring,
    ).ok

    direct_vault = CloudKeyVaultCaching(
        CloudKeyVaultBitwarden(
            VaultOptions(name="bws-prod", kind="bitwarden-secrets", secrets={"accessToken": canary_token}),
            command_runner=runner,
        )
    )
    direct_listed = direct_vault.list_secrets()
    assert direct_listed.ok
    assert direct_listed.value == [
        VaultSecretMetadata(id="id-a", key="alpha/key", project_id=None),
        VaultSecretMetadata(id="id-z", key="zeta/key", project_id="proj-1"),
    ]

    captured_logs: list[logging.LogRecord] = []

    class _LogCapture(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            captured_logs.append(record)

    logger = logging.getLogger("nyssa_ai_configuration")
    handler = _LogCapture()
    logger.addHandler(handler)
    try:
        scanned = ConfigurationManifestAdmin.scan_vault(
            manifest_path,
            "bws-prod",
            keyring=keyring,
            vault_factories=[CloudKeyVaultFactoryBitwarden(command_runner=runner)],
        )
    finally:
        logger.removeHandler(handler)

    assert scanned.ok
    assert scanned.value == [
        VaultSecretMetadata(id="id-a", key="alpha/key", project_id=None),
        VaultSecretMetadata(id="id-z", key="zeta/key", project_id="proj-1"),
    ]
    assert not hasattr(scanned.value[0], "value")
    assert canary_secret not in repr(scanned.value)
    assert canary_token not in repr(scanned.value)
    for rec in captured_logs:
        rendered = f"{rec.getMessage()} {rec.__dict__}"
        assert canary_token not in rendered
        assert canary_secret not in rendered

    missing_vault = ConfigurationManifestAdmin.scan_vault(manifest_path, "missing-vault", keyring=keyring)
    assert not missing_vault.ok and missing_vault.category == "NotFound"


def test_clear_cache_evicts_cached_secrets_on_client_and_store(tmp_path: Path) -> None:
    """Verify ConfigurationClient.clear_cache evicts cached vault secrets from both default and custom SecretCache."""
    assert "VaultSecretMetadata" in nyssa_ai_configuration.__all__
    assert "ManifestHealthReport" in nyssa_ai_configuration.__all__

    manifest_path = ConfigurationManifestReader.default_manifest_path(tmp_path)
    remote_secret = ["v1"]
    list_calls = [0]

    def runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        del binary, env
        if args[:2] == ["secret", "list"]:
            list_calls[0] += 1
            return ok(json.dumps([{"id": "s-1", "key": "payments/apiKey", "value": remote_secret[0]}]))
        if args[:2] in (["secret", "create"], ["secret", "edit"]):
            return ok(json.dumps({"id": "s-1", "key": "payments/apiKey", "value": remote_secret[0]}))
        return fail("unexpected", "Unavailable")

    shared_cache = SecretCacheInMemory()
    client_res = ConfigurationClient.create(
        BootstrapOptions(
            application_name="orders",
            manifest_path=str(manifest_path),
            key_vault=VaultOptions(
                name="bws-prod",
                kind="bitwarden-secrets",
                cache_ttl_seconds=300,
                settings={"projectId": "proj-1"},
                secrets={"accessToken": "tok-1"},
            ),
        ),
        keyring=KeyringInMemory(),
        vault_factories=[CloudKeyVaultFactoryBitwarden(command_runner=runner)],
        secret_cache=shared_cache,
    )
    assert client_res.ok
    client = client_res.value
    assert client.set("payments", "apiKey", "v1", provider="bws-prod").ok

    list_calls[0] = 0
    r1 = client.get("payments", "apiKey")
    assert r1.ok and r1.value == "v1"
    assert list_calls[0] == 1
    remote_secret[0] = "v2-rotated"
    r2 = client.get("payments", "apiKey")
    assert r2.ok and r2.value == "v1"
    assert list_calls[0] == 1

    client.clear_cache()
    r3 = client.get("payments", "apiKey")
    assert r3.ok and r3.value == "v2-rotated"
    assert list_calls[0] == 2


def test_check_health_detects_corrupt_json_missing_dirs_orphan_namespaces_and_permissions(tmp_path: Path) -> None:
    """Verify check_health reports absent, healthy, non-private 0644, missing app dir, orphan namespace, and corrupt JSON."""
    blank = ConfigurationManifestAdmin.check_health("   ")
    assert not blank.ok and blank.category == "Validation"

    manifest_path = ConfigurationManifestReader.default_manifest_path(tmp_path)
    absent = ConfigurationManifestAdmin.check_health(manifest_path)
    assert absent.ok
    assert absent.value == ManifestHealthReport(
        manifest_path=str(manifest_path),
        exists=False,
        is_private_file=False,
    )

    keyring = KeyringInMemory()
    assert ConfigurationManifestAdmin.set_application(manifest_path, "orders").ok
    assert ConfigurationManifestWriter().set_vault(
        manifest_path,
        VaultOptions(name="bws-prod", kind="bitwarden-secrets", secrets={"accessToken": "tok-1"}),
        keyring=keyring,
    ).ok
    assert ConfigurationManifestAdmin.share_namespace(manifest_path, "common-smtp", "orders").ok

    healthy = ConfigurationManifestAdmin.check_health(manifest_path)
    assert healthy.ok
    assert healthy.value == ManifestHealthReport(
        manifest_path=str(manifest_path),
        exists=True,
        is_private_file=True,
        application_count=1,
        vault_count=1,
        shared_namespace_count=1,
        issues=(),
    )

    # Orphan namespaceRegistry entry + deleted app dir
    assert ConfigurationManifestAdmin.register_shared_namespace(manifest_path, "orphan-ns", "shared/orphan.json").ok
    shutil.rmtree(manifest_path.parent / "orders")
    degraded = ConfigurationManifestAdmin.check_health(manifest_path)
    assert degraded.ok
    assert degraded.value.shared_namespace_count == 2
    assert any("does not exist" in item for item in degraded.value.issues)
    assert any("orphan-ns" in item for item in degraded.value.issues)

    if sys.platform != "win32":
        manifest_path.chmod(0o644)
        non_private = ConfigurationManifestAdmin.check_health(manifest_path)
        assert non_private.ok
        assert non_private.value.is_private_file is False
        assert any("chmod 600" in item for item in non_private.value.issues)

    assert ProtectedFileSystem.create_file(manifest_path, "{broken-json").ok
    corrupt = ConfigurationManifestAdmin.check_health(manifest_path)
    assert corrupt.ok
    assert corrupt.value.exists is True
    assert any("failed JSON validation" in item for item in corrupt.value.issues)
