# Responsibility: Unseal a root manifest keyVault entry and execute metadata scanning, renaming, and ID-based deletion without exposing secret values.
# Public interface:
# `-- ManifestVaultScanner
#     +-- delete_vault_secret(manifest_path, vault_name, secret_id, keyring, vault_factories)
#     +-- rename_vault_secret(manifest_path, vault_name, secret_id, new_key, keyring, vault_factories)
#     `-- scan_vault(manifest_path, vault_name, keyring, vault_factories)
"""Remote vault administrative operations backed by manifest vault definitions."""

from __future__ import annotations

import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import final

from nyssa_ai_result import Result, fail, ok

from nyssa_ai_configuration.cloud_key_vaults.bitwarden.cloud_key_vault_factory_bitwarden import (
    CloudKeyVaultFactoryBitwarden,
)
from nyssa_ai_configuration.cloud_key_vaults.cloud_key_vault import CloudKeyVault
from nyssa_ai_configuration.cloud_key_vaults.cloud_key_vault_factory import CloudKeyVaultFactory
from nyssa_ai_configuration.cloud_key_vaults.types import VaultSecretMetadata
from nyssa_ai_configuration.encryption.configuration_cipher_aes_gcm import ConfigurationCipherAesGcm
from nyssa_ai_configuration.keyring.keyring import (
    MANIFEST_KEY_ACCOUNT,
    Keyring,
    get_existing_key,
    resolve_manifest_keyring,
)
from nyssa_ai_configuration.logging.configuration_log import ConfigurationLog
from nyssa_ai_configuration.logging.types import ConfigurationLogOutcome
from nyssa_ai_configuration.manifest.configuration_manifest_reader import ConfigurationManifestReader
from nyssa_ai_configuration.manifest.types import VaultManifestEntry, VaultOptions
from nyssa_ai_configuration.values.types import ConfigurationRemoval


@final
class ManifestVaultScanner:
    """Unseals a named manifest vault in memory and performs metadata listing, renaming, and deletion."""

    @staticmethod
    def scan_vault(
        manifest_path: str | Path,
        vault_name: str,
        keyring: Keyring | None = None,
        vault_factories: Sequence[CloudKeyVaultFactory] | None = None,
    ) -> Result[list[VaultSecretMetadata]]:
        """Unseal vault_name from manifest_path and return its VaultSecretMetadata sorted by key."""
        listed = ManifestVaultScanner._execute_on_vault(
            manifest_path=manifest_path,
            vault_name=vault_name,
            operation_name="manifest.scan_vault",
            action=lambda vault: vault.list_secrets(),
            keyring=keyring,
            vault_factories=vault_factories,
        )
        if not listed.ok:
            return listed
        return ok(sorted(listed.value, key=lambda entry: (entry.key, entry.id)))

    @staticmethod
    def rename_vault_secret(
        manifest_path: str | Path,
        vault_name: str,
        secret_id: str,
        new_key: str,
        keyring: Keyring | None = None,
        vault_factories: Sequence[CloudKeyVaultFactory] | None = None,
    ) -> Result[None]:
        """Unseal vault_name from manifest_path and rename a secret in place by its provider-native identifier."""
        return ManifestVaultScanner._execute_on_vault(
            manifest_path=manifest_path,
            vault_name=vault_name,
            operation_name="manifest.rename_vault_secret",
            action=lambda vault: vault.rename_secret(secret_id, new_key),
            keyring=keyring,
            vault_factories=vault_factories,
        )

    @staticmethod
    def delete_vault_secret(
        manifest_path: str | Path,
        vault_name: str,
        secret_id: str,
        keyring: Keyring | None = None,
        vault_factories: Sequence[CloudKeyVaultFactory] | None = None,
    ) -> Result[ConfigurationRemoval]:
        """Unseal vault_name from manifest_path and delete a secret directly by its provider-native identifier."""
        return ManifestVaultScanner._execute_on_vault(
            manifest_path=manifest_path,
            vault_name=vault_name,
            operation_name="manifest.delete_vault_secret",
            action=lambda vault: vault.delete_secret_by_id(secret_id),
            keyring=keyring,
            vault_factories=vault_factories,
        )

    @staticmethod
    def _execute_on_vault[T](
        manifest_path: str | Path,
        vault_name: str,
        operation_name: str,
        action: Callable[[CloudKeyVault], Result[T]],
        keyring: Keyring | None = None,
        vault_factories: Sequence[CloudKeyVaultFactory] | None = None,
    ) -> Result[T]:
        started = time.monotonic()
        text_path = str(manifest_path).strip()
        if not text_path:
            return fail("manifest: manifestPath must not be blank", "Validation")
        name_res = ConfigurationManifestReader.validate_vault_name(vault_name)
        if not name_res.ok:
            return name_res
        v_name = name_res.value

        resolved = Path(text_path).resolve()
        doc_res = ConfigurationManifestReader.read_manifest(resolved)
        if not doc_res.ok:
            return doc_res

        vault_entry = doc_res.value.key_vaults.get(v_name)
        if vault_entry is None:
            return fail(f"manifest: '{resolved}' has no keyVault '{v_name}'", "NotFound")

        unsealed_res = ManifestVaultScanner._unseal_vault_entry(resolved, vault_entry, keyring)
        if not unsealed_res.ok:
            return unsealed_res
        vault_opt = unsealed_res.value

        factories = tuple(vault_factories) if vault_factories is not None else ()
        factory: CloudKeyVaultFactory | None = next((f for f in factories if f.kind == vault_opt.kind), None)
        if factory is None and vault_opt.kind in ("bitwarden-secrets", "bws", "bitwarden"):
            factory = CloudKeyVaultFactoryBitwarden(vault_opt.kind)
        if factory is None:
            return fail(f"No CloudKeyVaultFactory registered for kind '{vault_opt.kind}'.", "Validation")

        created = factory.create(vault_opt, None)
        if not created.ok:
            return created

        result = action(created.value)
        elapsed_ms = (time.monotonic() - started) * 1000.0
        if not result.ok:
            outcome: ConfigurationLogOutcome = (
                "rejected" if result.category in ("Validation", "Conflict", "NotFound", "Forbidden") else "failure"
            )
            ConfigurationLog.completed(operation_name, outcome, elapsed_ms, result.category.lower(), v_name, 1)
            return result

        ConfigurationLog.completed(operation_name, "success", elapsed_ms, "none", v_name, 1)
        return result

    @staticmethod
    def _unseal_vault_entry(
        resolved_manifest: Path,
        vault_entry: VaultManifestEntry,
        keyring: Keyring | None,
    ) -> Result[VaultOptions]:
        if not vault_entry.secrets:
            return ok(
                VaultOptions(
                    name=vault_entry.name,
                    kind=vault_entry.kind,
                    endpoint=vault_entry.endpoint,
                    credential=vault_entry.credential,
                    settings=dict(vault_entry.settings),
                    secrets={},
                    cache_ttl_seconds=vault_entry.cache_ttl_seconds,
                )
            )

        active_kr = keyring if keyring is not None else resolve_manifest_keyring(resolved_manifest)
        mkey_res = get_existing_key(MANIFEST_KEY_ACCOUNT, active_kr)
        if not mkey_res.ok:
            if mkey_res.category == "NotFound":
                return fail(
                    "configuration: manifest encryption key 'nyssa-ai-configuration/_manifest' was not found in the keyring.",
                    "Validation",
                )
            return mkey_res
        if mkey_res.value is None:
            return fail(
                "configuration: manifest encryption key 'nyssa-ai-configuration/_manifest' was not found in the keyring.",
                "Validation",
            )

        key_buf = bytearray(mkey_res.value)
        try:
            cipher_res = ConfigurationCipherAesGcm.create(bytes(key_buf))
            if not cipher_res.ok:
                return cipher_res
            cipher = cipher_res.value
            aad_ns = f"keyVaults/{vault_entry.name}"
            decrypted: dict[str, str] = {}
            for secret_key, envelope in vault_entry.secrets.items():
                opened = cipher.open(envelope.value, aad_ns, secret_key)
                if not opened.ok:
                    return fail(
                        f"manifest: failed to decrypt keyVaults.{vault_entry.name}.secrets.{secret_key}: {opened.message}",
                        "Validation",
                    )
                decrypted[secret_key] = opened.value
            return ok(
                VaultOptions(
                    name=vault_entry.name,
                    kind=vault_entry.kind,
                    endpoint=vault_entry.endpoint,
                    credential=vault_entry.credential,
                    settings=dict(vault_entry.settings),
                    secrets=decrypted,
                    cache_ttl_seconds=vault_entry.cache_ttl_seconds,
                )
            )
        finally:
            for idx in range(len(key_buf)):
                key_buf[idx] = 0
