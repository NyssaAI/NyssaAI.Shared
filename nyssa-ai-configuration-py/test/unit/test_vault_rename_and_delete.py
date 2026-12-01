# Responsibility: Unit tests for CloudKeyVault rename_secret, delete_secret_by_id, caching invalidation, and ConfigurationManifestAdmin vault secret mutations.
# Public interface:
# +-- test_bitwarden_delete_secret_by_id_invokes_cli_and_validates_id()
# +-- test_bitwarden_rename_secret_invokes_cli_and_validates_inputs()
# +-- test_caching_vault_clears_cache_only_on_successful_rename_and_delete()
# `-- test_manifest_admin_rename_and_delete_vault_secret_unseals_and_invokes_vault(tmp_path)
"""Unit tests for vault secret rename and ID-based deletion across Bitwarden, Caching, and ManifestAdmin."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import json
from pathlib import Path

import pytest

from nyssa_ai_configuration import (
    CloudKeyVaultBitwarden,
    CloudKeyVaultCaching,
    CloudKeyVaultFactoryBitwarden,
    ConfigurationManifestAdmin,
    ConfigurationManifestReader,
    ConfigurationManifestWriter,
    ConfigurationPointer,
    ConfigurationRemoval,
    KeyringInMemory,
    Result,
    SecretCacheInMemory,
    VaultOptions,
    fail,
    ok,
)


def _bws_options() -> VaultOptions:
    return VaultOptions(
        name="bws-prod",
        kind="bitwarden-secrets",
        settings={"projectId": "proj-1", "organizationId": "org-1"},
        secrets={"accessToken": "tok-secret-123"},
    )


@pytest.mark.parametrize(
    ("secret_id", "new_key"),
    [
        ("", "new/key"),
        ("   ", "new/key"),
        ("uuid\n1", "new/key"),
        ("uuid-1", ""),
        ("uuid-1", "   "),
        ("uuid-1", "new\tkey"),
    ],
)
def test_bitwarden_rename_secret_invokes_cli_and_validates_inputs(secret_id: str, new_key: str) -> None:
    """Verify rename_secret rejects blank or control-character inputs without invoking bws."""
    called = False

    def bad_runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        nonlocal called
        del binary, args, env
        called = True
        return ok("")

    vault = CloudKeyVaultBitwarden(_bws_options(), command_runner=bad_runner)
    invalid = vault.rename_secret(secret_id, new_key)
    assert not invalid.ok
    assert invalid.category == "Validation"
    assert not called


def test_bitwarden_rename_secret_success_and_failure() -> None:
    """Verify rename_secret invokes bws secret edit with trimmed arguments and propagates failures."""
    calls: list[tuple[str, list[str], dict[str, str]]] = []

    def ok_runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        calls.append((binary, list(args), dict(env)))
        return ok("")

    vault = CloudKeyVaultBitwarden(_bws_options(), command_runner=ok_runner)
    res = vault.rename_secret("  uuid-100  ", "  app/rotatedKey  ")
    assert res.ok
    assert res.value is None
    assert len(calls) == 1
    assert calls[0][1] == ["secret", "edit", "--key", "app/rotatedKey", "--output", "none", "uuid-100"]
    assert calls[0][2][CloudKeyVaultBitwarden.ACCESS_TOKEN_ENV] == "tok-secret-123"

    failing = CloudKeyVaultBitwarden(
        _bws_options(),
        command_runner=lambda _b, _a, _e: fail("bws failed", "Unavailable"),
    )
    err_res = failing.rename_secret("uuid-100", "app/rotatedKey")
    assert not err_res.ok
    assert err_res.category == "Unavailable"


@pytest.mark.parametrize("secret_id", ["", "   ", "uuid\r1"])
def test_bitwarden_delete_secret_by_id_validates_id(secret_id: str) -> None:
    """Verify delete_secret_by_id rejects blank or control-character secret IDs without calling bws."""
    called = False

    def bad_runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        nonlocal called
        del binary, args, env
        called = True
        return ok("")

    vault = CloudKeyVaultBitwarden(_bws_options(), command_runner=bad_runner)
    res = vault.delete_secret_by_id(secret_id)
    assert not res.ok
    assert res.category == "Validation"
    assert not called


def test_bitwarden_delete_secret_by_id_invokes_cli_and_validates_id() -> None:
    """Verify delete_secret_by_id runs 'bws secret delete <id>' and reports no retention."""
    calls: list[list[str]] = []

    def ok_runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        del binary, env
        calls.append(list(args))
        return ok("")

    vault = CloudKeyVaultBitwarden(_bws_options(), command_runner=ok_runner)
    res = vault.delete_secret_by_id("  uuid-200  ")
    assert res.ok
    assert res.value == ConfigurationRemoval(remote_value_remains=False)
    assert calls == [["secret", "delete", "uuid-200"]]


def test_caching_vault_clears_cache_only_on_successful_rename_and_delete() -> None:
    """Verify CloudKeyVaultCaching clears cache when rename_secret or delete_secret_by_id succeeds, not on failure."""
    list_calls = [0]
    fail_mutation = [True]

    def runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        del binary, env
        if args[:2] == ["secret", "list"]:
            list_calls[0] += 1
            return ok(json.dumps([{"id": "uuid-100", "key": "db/password", "value": f"v{list_calls[0]}"}]))
        if fail_mutation[0]:
            return fail("transient error", "Unavailable")
        return ok("")

    inner = CloudKeyVaultBitwarden(_bws_options(), command_runner=runner)
    cached = CloudKeyVaultCaching(inner, cache_ttl_seconds=60, cache=SecretCacheInMemory())
    ptr = ConfigurationPointer(provider="bws-prod", value="db/password")

    assert cached.read(ptr).value == "v1"
    assert list_calls[0] == 1

    # Failed rename leaves cache populated
    assert not cached.rename_secret("uuid-100", "db/newPassword").ok
    assert cached.read(ptr).value == "v1"
    assert list_calls[0] == 1

    # Successful rename clears cache
    fail_mutation[0] = False
    assert cached.rename_secret("uuid-100", "db/newPassword").ok
    assert cached.read(ptr).value == "v2"
    assert list_calls[0] == 2

    # Failed delete leaves cache populated
    fail_mutation[0] = True
    assert not cached.delete_secret_by_id("uuid-100").ok
    assert cached.read(ptr).value == "v2"
    assert list_calls[0] == 2

    # Successful delete clears cache
    fail_mutation[0] = False
    deleted = cached.delete_secret_by_id("uuid-100")
    assert deleted.ok
    assert deleted.value == ConfigurationRemoval(remote_value_remains=False)
    assert cached.read(ptr).value == "v3"
    assert list_calls[0] == 3


def test_manifest_admin_rename_and_delete_vault_secret_unseals_and_invokes_vault(tmp_path: Path) -> None:
    """Verify ConfigurationManifestAdmin.rename_vault_secret and delete_vault_secret unseal manifest credentials and execute."""
    manifest_path = ConfigurationManifestReader.default_manifest_path(tmp_path)
    keyring = KeyringInMemory()

    missing_rename = ConfigurationManifestAdmin.rename_vault_secret(manifest_path, "bws-prod", "id-1", "new/key", keyring)
    assert not missing_rename.ok and missing_rename.category == "NotFound"

    missing_delete = ConfigurationManifestAdmin.delete_vault_secret(manifest_path, "bws-prod", "id-1", keyring)
    assert not missing_delete.ok and missing_delete.category == "NotFound"

    assert ConfigurationManifestWriter().set_vault(manifest_path, _bws_options(), keyring=keyring).ok

    missing_vault = ConfigurationManifestAdmin.rename_vault_secret(manifest_path, "other", "id-1", "new/key", keyring)
    assert not missing_vault.ok and missing_vault.category == "NotFound"

    recorded: list[tuple[list[str], str]] = []

    def runner(binary: str, args: Sequence[str], env: Mapping[str, str]) -> Result[str]:
        del binary
        recorded.append((list(args), env.get(CloudKeyVaultBitwarden.ACCESS_TOKEN_ENV, "")))
        return ok("")

    factory = CloudKeyVaultFactoryBitwarden(command_runner=runner)

    renamed = ConfigurationManifestAdmin.rename_vault_secret(
        manifest_path,
        "bws-prod",
        "  id-1  ",
        "  alpha/renamed  ",
        keyring=keyring,
        vault_factories=[factory],
    )
    assert renamed.ok

    deleted = ConfigurationManifestAdmin.delete_vault_secret(
        manifest_path,
        "bws-prod",
        "  id-2  ",
        keyring=keyring,
        vault_factories=[factory],
    )
    assert deleted.ok
    assert deleted.value == ConfigurationRemoval(remote_value_remains=False)

    assert recorded == [
        (["secret", "edit", "--key", "alpha/renamed", "--output", "none", "id-1"], "tok-secret-123"),
        (["secret", "delete", "id-2"], "tok-secret-123"),
    ]

    invalid = ConfigurationManifestAdmin.rename_vault_secret(
        manifest_path,
        "bws-prod",
        " ",
        "alpha/renamed",
        keyring=keyring,
        vault_factories=[factory],
    )
    assert not invalid.ok and invalid.category == "Validation"
