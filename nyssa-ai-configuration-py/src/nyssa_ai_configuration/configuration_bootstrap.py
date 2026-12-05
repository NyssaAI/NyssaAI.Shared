# Responsibility: Resolve manifest, unseal root keyVaults secrets, layer vaults, and wire ConfigurationStore for bootstrap.
# Public interface:
# `-- ConfigurationBootstrap
#     +-- build_store(options, keyring, vault_factories, oauth_flow_client, browser_launcher, clock, secret_cache, manifest_keyring)
#     `-- compute_local_key_account(application_name, manifest_path)
"""Bootstrap pipeline resolving manifest, keyring custody, encrypted vault envelopes, and multi-vault wiring."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
import dataclasses
import hashlib
import os
from pathlib import Path
import sys
import time

from nyssa_ai_configuration.cloud_key_vaults.bitwarden.cloud_key_vault_factory_bitwarden import (
    CloudKeyVaultFactoryBitwarden,
)
from nyssa_ai_configuration.cloud_key_vaults.cloud_key_vault import CloudKeyVault
from nyssa_ai_configuration.cloud_key_vaults.cloud_key_vault_caching import CloudKeyVaultCaching
from nyssa_ai_configuration.cloud_key_vaults.cloud_key_vault_factory import CloudKeyVaultFactory
from nyssa_ai_configuration.cloud_key_vaults.secret_cache import SecretCache
from nyssa_ai_configuration.encryption.configuration_cipher import ConfigurationCipher
from nyssa_ai_configuration.encryption.configuration_cipher_aes_gcm import ConfigurationCipherAesGcm
from nyssa_ai_configuration.file_security.directory_safety import DirectorySafety
from nyssa_ai_configuration.file_security.protected_file_system import ProtectedFileSystem
from nyssa_ai_configuration.keyring.keyring import (
    Keyring,
    get_existing_key,
    get_or_create_key,
    resolve_keyring,
)
from nyssa_ai_configuration.manifest.configuration_manifest_reader import ConfigurationManifestReader
from nyssa_ai_configuration.manifest.configuration_manifest_writer import ConfigurationManifestWriter
from nyssa_ai_configuration.manifest.manifest_vault_unsealer import ManifestVaultUnsealer
from nyssa_ai_configuration.manifest.types import (
    ApplicationManifestEntry,
    BootstrapOptions,
    ConfigurationManifestDocument,
    VaultOptions,
)
from nyssa_ai_configuration.oauth.browser_launcher import BrowserLauncher
from nyssa_ai_configuration.oauth.oauth_flow_client import OauthFlowClient
from nyssa_ai_configuration.oauth.oauth_token_provider import OauthTokenProvider
from nyssa_ai_configuration.oauth.types import OAuthOptions
from nyssa_ai_configuration.recovery.configuration_recovery_token_protector import (
    ConfigurationRecoveryTokenProtector,
)
from nyssa_ai_configuration.values.broker_ipc_transport import BrokerIpcTransport
from nyssa_ai_configuration.values.configuration_store import ConfigurationStore
from nyssa_ai_configuration.values.configuration_store_broker_ipc import ConfigurationStoreBrokerIpc
from nyssa_ai_result import Result, fail, ok


class ConfigurationBootstrap:
    """Executes the ordered startup sequence for ConfigurationClient.create."""

    @classmethod
    def build_store(
        cls,
        options: BootstrapOptions,
        keyring: Keyring | None = None,
        vault_factories: Sequence[CloudKeyVaultFactory] = (),
        oauth_flow_client: OauthFlowClient | None = None,
        browser_launcher: BrowserLauncher | None = None,
        clock: Callable[[], float] = time.monotonic,
        secret_cache: SecretCache | None = None,
        manifest_keyring: Keyring | None = None,
    ) -> Result[tuple[str, str, int, ConfigurationStore | ConfigurationStoreBrokerIpc, dict[str, tuple[str, str, OAuthOptions | None]]]]:
        """Resolve manifest, route broker or unlock keys, unseal vaults, and return bootstrap tuple."""
        app_name_res = DirectorySafety.validate_segment(options.application_name, "application_name")
        if not app_name_res.ok:
            return app_name_res
        app_name = app_name_res.value

        prog_res = ManifestVaultUnsealer.collect_programmatic_vaults(options)
        if not prog_res.ok:
            return prog_res
        effective_vaults = prog_res.value

        manifest_path, is_local_manifest = ConfigurationManifestReader.resolve_effective_manifest_path(options)
        doc_res = ConfigurationManifestReader.read_manifest(manifest_path)
        if not doc_res.ok and doc_res.category != "NotFound":
            return doc_res

        manifest_doc = doc_res.value if doc_res.ok else None
        existing = manifest_doc.applications.get(app_name) if manifest_doc is not None else None
        if existing is None:
            if not options.auto_provision_application:
                return doc_res if not doc_res.ok else fail(f"manifest: '{manifest_path}' has no section for '{app_name}'", "NotFound")
            init_timeout = options.lock_timeout_ms if options.lock_timeout_ms is not None else 10000
            prov_res = cls._provision_and_reload(manifest_path, app_name, options, init_timeout, clock)
            if not prov_res.ok:
                return prov_res
            manifest_doc, existing = prov_res.value

        timeout_ms = options.lock_timeout_ms if options.lock_timeout_ms is not None else existing.lock_timeout_ms
        if timeout_ms <= 0:
            return fail("lockTimeoutMs must be a positive integer.", "Validation")

        effective_use_broker = (not options.bypass_broker) and existing.effective_use_broker
        if effective_use_broker:
            endpoint = BrokerIpcTransport.resolve_endpoint(manifest_doc.broker.endpoint if manifest_doc is not None else None)
            broker_store = ConfigurationStoreBrokerIpc(app_name, endpoint=endpoint, timeout_ms=timeout_ms, clock=clock)
            return ok((app_name, existing.configuration_directory, timeout_ms, broker_store, {}))

        if not existing.configuration_directory.strip():
            if not options.auto_provision_application:
                return fail(f"manifest: the section for '{app_name}' in '{manifest_path}' names no configurationDirectory", "NotFound")
            prov_res = cls._provision_and_reload(manifest_path, app_name, options, timeout_ms, clock)
            if not prov_res.ok:
                return prov_res
            manifest_doc, existing = prov_res.value

        config_dir = existing.configuration_directory
        if not config_dir.strip():
            return fail(f"manifest: the section for '{app_name}' in '{manifest_path}' names no configurationDirectory", "NotFound")
        namespace_files = dict(existing.namespace_files)
        manifest_vaults = manifest_doc.key_vaults if manifest_doc is not None else {}

        unsealed_res = ManifestVaultUnsealer.unseal_manifest_vaults(manifest_path, manifest_vaults, keyring, manifest_keyring)
        if not unsealed_res.ok:
            return unsealed_res
        for v_name, m_vault in unsealed_res.value.items():
            code_vault = effective_vaults.get(v_name)
            if code_vault is not None and m_vault.cache_ttl_seconds is None and code_vault.cache_ttl_seconds is not None:
                m_vault = dataclasses.replace(m_vault, cache_ttl_seconds=code_vault.cache_ttl_seconds)
            effective_vaults[v_name] = m_vault

        dir_safe = DirectorySafety.verify(config_dir)
        if not dir_safe.ok:
            return dir_safe
        dir_created = ProtectedFileSystem.create_directory(config_dir)
        if not dir_created.ok:
            return dir_created

        key_account = cls.compute_local_key_account(app_name, manifest_path) if is_local_manifest else app_name
        active_keyring = resolve_keyring(
            config_dir, options, keyring, manifest_directory=manifest_path.parent, key_account=key_account
        )
        key_res = get_or_create_key(key_account, active_keyring)
        if not key_res.ok:
            return key_res
        master_key = key_res.value
        cipher_res = ConfigurationCipherAesGcm.create(master_key)
        if not cipher_res.ok:
            return cipher_res
        cipher = cipher_res.value
        protector = ConfigurationRecoveryTokenProtector(master_key, app_name, config_dir)
        oauth_provider = OauthTokenProvider(cipher, oauth_flow_client, browser_launcher, clock=clock)

        shared_namespaces = frozenset(namespace_files.keys())
        shared_resolver: Callable[[str, bool], Result[ConfigurationCipher | None]] | None = (
            None
            if not shared_namespaces
            else lambda ns, create_if_missing: cls._resolve_shared_cipher(ns, create_if_missing, shared_namespaces, active_keyring)
        )

        store_box: list[ConfigurationStore] = []
        wired_res = cls._wire_vaults(effective_vaults, vault_factories, store_box, secret_cache, clock)
        if not wired_res.ok:
            return wired_res
        vaults, credentials, vault_auth = wired_res.value

        store = ConfigurationStore(
            config_dir, timeout_ms, cipher, vaults, credentials, oauth_provider,
            protector, clock, namespace_files, secret_cache, shared_resolver,
        )
        store_box.append(store)
        return ok((app_name, config_dir, timeout_ms, store, vault_auth))

    @staticmethod
    def _provision_and_reload(
        manifest_path: Path,
        app_name: str,
        options: BootstrapOptions,
        init_timeout: int,
        clock: Callable[[], float],
    ) -> Result[tuple[ConfigurationManifestDocument, ApplicationManifestEntry]]:
        if init_timeout <= 0:
            return fail("lockTimeoutMs must be a positive integer.", "Validation")
        cfg_candidate = (
            str(Path(options.configuration_directory).resolve())
            if options.configuration_directory and options.configuration_directory.strip()
            else str((manifest_path.parent / app_name).resolve())
        )
        prov_res = ConfigurationManifestWriter(clock=clock).provision_application(
            manifest_path, app_name, cfg_candidate, init_timeout
        )
        if not prov_res.ok:
            return prov_res
        refreshed = ConfigurationManifestReader.read_manifest(manifest_path)
        if not refreshed.ok:
            return refreshed
        entry = refreshed.value.applications.get(app_name)
        if entry is None:
            return fail(f"manifest: '{manifest_path}' has no section for '{app_name}' after provisioning", "Validation")
        return ok((refreshed.value, entry))

    @staticmethod
    def compute_local_key_account(application_name: str, manifest_path: Path) -> str:
        """Compute directory-scoped keyring account '<app>@local:<16-hex>' for a local manifest."""
        manifest_dir = os.path.dirname(os.path.abspath(str(manifest_path))).replace("\\", "/").rstrip("/")
        if sys.platform == "win32":
            manifest_dir = manifest_dir.lower()
        hex16 = hashlib.sha256(manifest_dir.encode("utf-8")).hexdigest()[:16]
        return f"{application_name}@local:{hex16}"

    @staticmethod
    def _resolve_shared_cipher(
        namespace: str, create_if_missing: bool, shared_namespaces: frozenset[str], active_keyring: Keyring
    ) -> Result[ConfigurationCipher | None]:
        if namespace not in shared_namespaces:
            return ok(None)
        shared_account = f"_shared/{namespace}"
        if create_if_missing:
            key_res = get_or_create_key(shared_account, active_keyring)
            if not key_res.ok:
                return key_res
            material = key_res.value
        else:
            existing_res = get_existing_key(shared_account, active_keyring)
            if not existing_res.ok:
                return existing_res
            if existing_res.value is None:
                return ok(None)
            material = existing_res.value
        key_buf = bytearray(material)
        try:
            return ConfigurationCipherAesGcm.create(bytes(key_buf))
        finally:
            for idx in range(len(key_buf)):
                key_buf[idx] = 0

    @staticmethod
    def _wire_vaults(
        effective_vaults: Mapping[str, VaultOptions],
        vault_factories: Sequence[CloudKeyVaultFactory],
        store_box: list[ConfigurationStore],
        secret_cache: SecretCache | None,
        clock: Callable[[], float],
    ) -> Result[
        tuple[
            dict[str, CloudKeyVault],
            dict[str, tuple[str, str]],
            dict[str, tuple[str, str, OAuthOptions | None]],
        ]
    ]:
        vaults: dict[str, CloudKeyVault] = {}
        credentials: dict[str, tuple[str, str]] = {}
        vault_auth: dict[str, tuple[str, str, OAuthOptions | None]] = {}

        class _StoreTokenSource:
            def __init__(self, vault_name: str) -> None:
                self._vault_name = vault_name

            def get_access_token(self) -> Result[str]:
                return store_box[0].resolve_vault_credential(self._vault_name)

        for vault_opt in effective_vaults.values():
            factory: CloudKeyVaultFactory | None = next((f for f in vault_factories if f.kind == vault_opt.kind), None)
            if factory is None and vault_opt.kind in ("bitwarden-secrets", "bws", "bitwarden"):
                factory = CloudKeyVaultFactoryBitwarden(vault_opt.kind)
            if factory is None:
                return fail(f"No CloudKeyVaultFactory registered for kind '{vault_opt.kind}'.", "Validation")
            tok_src: _StoreTokenSource | None = None
            cred_ns, cred_key = "", ""
            if vault_opt.credential is not None:
                parts = vault_opt.credential.removeprefix("oauth://").split("/", 1)
                if len(parts) != 2 or not parts[0].strip() or not parts[1].strip():
                    return fail(f"Invalid vault credential address '{vault_opt.credential}'.", "Validation")
                cred_ns, cred_key = parts[0].strip(), parts[1].strip()
                credentials[vault_opt.name] = (cred_ns, cred_key)
                tok_src = _StoreTokenSource(vault_opt.name)
            created_vault = factory.create(vault_opt, tok_src)
            if not created_vault.ok:
                return created_vault
            wrapped_vault = CloudKeyVaultCaching.wrap(created_vault.value, vault_opt, cache=secret_cache, clock=clock)
            if not wrapped_vault.ok:
                return wrapped_vault
            vaults[vault_opt.name] = wrapped_vault.value
            auth_opts_res = factory.authorization(vault_opt)
            if not auth_opts_res.ok:
                return auth_opts_res
            if cred_ns and cred_key:
                vault_auth[vault_opt.name] = (cred_ns, cred_key, auth_opts_res.value)
        return ok((vaults, credentials, vault_auth))
