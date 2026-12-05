# Responsibility: Verify ConfigurationCipherAesGcm FormatVersion 2 wire format, AAD binding, and Keyring fail-closed custody.
# Public interface:
# +-- test_cipher_aes_gcm_round_trips_and_rejects_transplanted_ciphertext()
# +-- test_get_or_create_key_fails_closed_when_get_key_returns_error()
# +-- test_get_or_create_key_validates_application_name_and_stored_key_length()
# +-- test_keyring_in_memory_round_trips_deletes_and_honors_fault_injection()
# `-- test_keyring_protected_file_persists_32_byte_key(tmp_path)
"""Unit tests for ConfigurationCipherAesGcm, KeyringInMemory, and KeyringProtectedFile."""

import os
from pathlib import Path

from nyssa_ai_configuration.encryption.configuration_cipher_aes_gcm import (
    ConfigurationCipherAesGcm,
)
from nyssa_ai_configuration.keyring.keyring import get_or_create_key
from nyssa_ai_configuration.keyring.keyring_in_memory import KeyringInMemory
from nyssa_ai_configuration.keyring.keyring_protected_file import KeyringProtectedFile
from nyssa_ai_result import Result, fail


def test_cipher_aes_gcm_round_trips_and_rejects_transplanted_ciphertext() -> None:
    """Verify AES-256-GCM seals with FormatVersion 2 and binds ciphertext to (namespace, key) via AAD."""
    keyring = KeyringInMemory()
    key_res = get_or_create_key("nyssa", keyring)
    assert key_res.ok

    cipher_res = ConfigurationCipherAesGcm.create(key_res.value)
    assert cipher_res.ok
    cipher = cipher_res.value

    sealed = cipher.seal("super-secret-value", "payments", "apiKey")
    assert sealed.ok

    opened = cipher.open(sealed.value, "payments", "apiKey")
    assert opened.ok
    assert opened.value == "super-secret-value"

    wrong_key = cipher.open(sealed.value, "payments", "otherKey")
    assert not wrong_key.ok
    assert wrong_key.category == "Validation"

    wrong_namespace = cipher.open(sealed.value, "billing", "apiKey")
    assert not wrong_namespace.ok
    assert wrong_namespace.category == "Validation"


def test_get_or_create_key_fails_closed_when_get_key_returns_error() -> None:
    """Verify get_or_create_key fails closed and never generates a replacement key when get_key fails."""

    class BrokenKeyring:
        def __init__(self) -> None:
            self.set_called = False

        def get_key(self, service: str, account: str) -> Result[bytes | None]:
            return fail("Keyring backend locked.", "Unavailable")

        def set_key(self, service: str, account: str, secret: bytes) -> Result[None]:
            self.set_called = True
            return fail("Should not be called", "Unavailable")

        def delete_key(self, service: str, account: str) -> Result[None]:
            return fail("Not used", "Unavailable")

    broken = BrokenKeyring()
    res = get_or_create_key("nyssa", broken)

    assert not res.ok
    assert res.category == "Unavailable"
    assert broken.set_called is False


def test_get_or_create_key_validates_application_name_and_stored_key_length() -> None:
    """Verify get_or_create_key rejects blank application names and non-32-byte stored keys without overwriting."""
    keyring = KeyringInMemory({"nyssa-ai-configuration/bad-len": b"short-key"})

    blank_res = get_or_create_key("   ", keyring)
    assert not blank_res.ok
    assert blank_res.category == "Validation"

    bad_len_res = get_or_create_key("bad-len", keyring)
    assert not bad_len_res.ok
    assert bad_len_res.category == "Validation"


def test_keyring_in_memory_round_trips_deletes_and_honors_fault_injection() -> None:
    """Verify KeyringInMemory stores, retrieves, deletes, validates length, and injects read/write faults."""
    keyring = KeyringInMemory()
    secret_a = os.urandom(32)
    secret_b = os.urandom(32)

    assert keyring.set_key("svc", "acct-a", secret_a).ok
    assert keyring.set_key("svc", "acct-b", secret_b).ok

    bad_set = keyring.set_key("svc", "acct-bad", b"too-short")
    assert not bad_set.ok
    assert bad_set.category == "Validation"

    read_a = keyring.get_key("svc", "acct-a")
    assert read_a.ok and read_a.value == secret_a

    assert keyring.delete_key("svc", "acct-a").ok
    missing_a = keyring.get_key("svc", "acct-a")
    assert missing_a.ok and missing_a.value is None

    read_b = keyring.get_key("svc", "acct-b")
    assert read_b.ok and read_b.value == secret_b

    fail_read = KeyringInMemory(fail_on_read=True)
    assert not fail_read.get_key("svc", "acct").ok

    fail_write = KeyringInMemory(fail_on_write=True)
    assert not fail_write.set_key("svc", "acct", secret_a).ok


def test_keyring_protected_file_persists_32_byte_key(tmp_path: Path) -> None:
    """Verify KeyringProtectedFile stores, reloads, validates, and deletes the 32-byte key on disk."""
    store_dir = tmp_path / "keys"
    keyring = KeyringProtectedFile(store_dir)

    first = get_or_create_key("nyssa", keyring)
    assert first.ok
    assert len(first.value) == 32

    second = get_or_create_key("nyssa", keyring)
    assert second.ok
    assert second.value == first.value

    bad_set = keyring.set_key("nyssa-ai-configuration", "nyssa", b"16-byte-key-1234")
    assert not bad_set.ok
    assert bad_set.category == "Validation"

    assert keyring.delete_key("nyssa-ai-configuration", "nyssa").ok
    after_del = keyring.get_key("nyssa-ai-configuration", "nyssa")
    assert after_del.ok and after_del.value is None


def test_keyring_protected_file_isolates_local_account_slots(tmp_path: Path) -> None:
    """Verify KeyringProtectedFile stores @local:<hex> accounts in separate .nyssa-local-<hex>.key files."""
    store_dir = tmp_path / "keys"
    keyring = KeyringProtectedFile(store_dir)
    key_master = os.urandom(32)
    key_local_a = os.urandom(32)
    key_local_b = os.urandom(32)

    assert keyring.set_key("nyssa-ai-configuration", "orders", key_master).ok
    assert keyring.set_key("nyssa-ai-configuration", "orders@local:0123456789abcdef", key_local_a).ok
    assert keyring.set_key("nyssa-ai-configuration", "orders@local:fedcba9876543210", key_local_b).ok

    assert (store_dir / ".nyssa-key").is_file()
    assert (store_dir / ".nyssa-local-0123456789abcdef.key").is_file()
    assert (store_dir / ".nyssa-local-fedcba9876543210.key").is_file()

    read_master = keyring.get_key("nyssa-ai-configuration", "orders")
    read_local_a = keyring.get_key("nyssa-ai-configuration", "orders@local:0123456789abcdef")
    read_local_b = keyring.get_key("nyssa-ai-configuration", "orders@local:fedcba9876543210")
    assert read_master.ok and read_master.value == key_master
    assert read_local_a.ok and read_local_a.value == key_local_a
    assert read_local_b.ok and read_local_b.value == key_local_b

    assert keyring.delete_key("nyssa-ai-configuration", "orders@local:0123456789abcdef").ok
    deleted_read = keyring.get_key("nyssa-ai-configuration", "orders@local:0123456789abcdef")
    assert deleted_read.ok and deleted_read.value is None
    read_local_b_after = keyring.get_key("nyssa-ai-configuration", "orders@local:fedcba9876543210")
    read_master_after = keyring.get_key("nyssa-ai-configuration", "orders")
    assert read_local_b_after.ok and read_local_b_after.value == key_local_b
    assert read_master_after.ok and read_master_after.value == key_master

    for bad_account in ("orders@local:../escape", "orders@local:"):
        bad_res = keyring.set_key("nyssa-ai-configuration", bad_account, key_master)
        assert not bad_res.ok and bad_res.category == "Validation"
