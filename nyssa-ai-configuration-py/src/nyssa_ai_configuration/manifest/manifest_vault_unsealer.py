# Responsibility: Collect programmatic vault options and unseal AES-GCM encrypted root keyVaults entries from config-manifest.json.
# Public interface:
# `-- ManifestVaultUnsealer
#     +-- collect_programmatic_vaults(options)
#     `-- unseal_manifest_vaults(manifest_path, manifest_vaults, keyring, manifest_keyring)
"""Programmatic vault validation and manifest root keyVaults envelope unsealing."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

from nyssa_ai_result import Result, fail, ok

from nyssa_ai_configuration.encryption.configuration_cipher_aes_gcm import ConfigurationCipherAesGcm
from nyssa_ai_configuration.keyring.keyring import (
    MANIFEST_KEY_ACCOUNT,
    Keyring,
    get_existing_key,
    resolve_manifest_keyring,
)
from nyssa_ai_configuration.manifest.configuration_manifest_reader import ConfigurationManifestReader
from nyssa_ai_configuration.manifest.types import BootstrapOptions, VaultManifestEntry, VaultOptions


class ManifestVaultUnsealer:
    """Validates programmatic vaults and unseals manifest root keyVaults secrets."""

    @staticmethod
    def collect_programmatic_vaults(options: BootstrapOptions) -> Result[dict[str, VaultOptions]]:
        """Validate and deduplicate programmatic key_vault and key_vaults options."""
        out: dict[str, VaultOptions] = {}
        raw_list: list[VaultOptions] = (
            ([options.key_vault] if options.key_vault is not None else []) + list(options.key_vaults)
        )
        for item in raw_list:
            valid_res = ConfigurationManifestReader.validate_vault_options(item)
            if not valid_res.ok:
                return valid_res
            norm = valid_res.value
            if norm.name in out:
                return fail(f"Duplicate programmatic key vault name '{norm.name}'.", "Validation")
            out[norm.name] = norm
        return ok(out)

    @staticmethod
    def unseal_manifest_vaults(
        manifest_path: Path,
        manifest_vaults: Mapping[str, VaultManifestEntry],
        keyring: Keyring | None,
        manifest_keyring: Keyring | None,
    ) -> Result[dict[str, VaultOptions]]:
        """Unseal encrypted secret envelopes in manifest_vaults using the manifest keyring."""
        if not any(len(v.secrets) > 0 for v in manifest_vaults.values()):
            return ok(
                {
                    name: VaultOptions(v.name, v.kind, v.endpoint, v.credential, dict(v.settings), {}, v.cache_ttl_seconds)
                    for name, v in manifest_vaults.items()
                }
            )

        active_kr = (
            manifest_keyring
            if manifest_keyring is not None
            else (keyring if keyring is not None else resolve_manifest_keyring(manifest_path))
        )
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
            mcipher_res = ConfigurationCipherAesGcm.create(bytes(key_buf))
            if not mcipher_res.ok:
                return mcipher_res
            mcipher = mcipher_res.value
            unsealed: dict[str, VaultOptions] = {}
            for v_name, v_entry in manifest_vaults.items():
                dec_secrets: dict[str, str] = {}
                aad_ns = f"keyVaults/{v_name}"
                for sk, env in v_entry.secrets.items():
                    opened = mcipher.open(env.value, aad_ns, sk)
                    if not opened.ok:
                        return fail(
                            f"manifest: failed to decrypt keyVaults.{v_name}.secrets.{sk}: {opened.message}",
                            "Validation",
                        )
                    dec_secrets[sk] = opened.value
                unsealed[v_name] = VaultOptions(
                    v_entry.name,
                    v_entry.kind,
                    v_entry.endpoint,
                    v_entry.credential,
                    dict(v_entry.settings),
                    dec_secrets,
                    v_entry.cache_ttl_seconds,
                )
            return ok(unsealed)
        finally:
            for idx in range(len(key_buf)):
                key_buf[idx] = 0
