# Responsibility: Verify ConfigurationManifestAdmin, auto_provision_application, and list_entry_metadata parity.
# Public interface:
# +-- test_auto_provision_application_false_does_not_create_manifest(tmp_path)
# +-- test_list_application_namespaces_returns_owned_and_shared(tmp_path)
# +-- test_list_entry_metadata_returns_ordinal_metadata_without_reading_provider_values(tmp_path)
# +-- test_read_manifest_when_absent_and_populated(tmp_path)
# `-- test_register_and_attach_shared_namespace_validation_and_preservation(tmp_path)
"""Unit tests for ConfigurationManifestAdmin, non-provisioning bootstrap, and entry metadata."""

from __future__ import annotations

from pathlib import Path

from nyssa_ai_configuration import (
    AccessTokenSource,
    BootstrapOptions,
    CloudKeyVault,
    CloudKeyVaultFactory,
    ConfigurationClient,
    ConfigurationEntryMetadata,
    ConfigurationManifestAdmin,
    ConfigurationManifestReader,
    ConfigurationManifestWriter,
    ConfigurationPointer,
    ConfigurationRemoval,
    KeyringInMemory,
    ManifestNamespaceInfo,
    ProtectedFileSystem,
    VaultOptions,
    VaultSecretMetadata,
)
from nyssa_ai_result import Result, fail, ok


class _StubVault:
    """Test vault that can fail on read to prove list_entry_metadata never resolves values."""

    def __init__(self, name: str) -> None:
        self._name = name
        self.fail_reads = False

    @property
    def name(self) -> str:
        return self._name

    @property
    def recovery(self) -> None:
        return None

    def read(self, pointer: ConfigurationPointer) -> Result[str]:
        if self.fail_reads:
            return fail("provider read must not be called", "Unexpected")
        return ok("secret-val")

    def write(self, namespace: str, key: str, value: str) -> Result[ConfigurationPointer]:
        return ok(ConfigurationPointer(provider=self._name, value=f"{namespace}/{key}"))

    def remove(self, pointer: ConfigurationPointer) -> Result[bool]:
        return ok(False)

    def list_secrets(self) -> Result[list[VaultSecretMetadata]]:
        return ok([])

    def rename_secret(self, secret_id: str, new_key: str) -> Result[None]:
        del secret_id, new_key
        return ok(None)

    def delete_secret_by_id(self, secret_id: str) -> Result[ConfigurationRemoval]:
        del secret_id
        return ok(ConfigurationRemoval(remote_value_remains=False))


class _StubVaultFactory:
    """Factory returning a shared _StubVault instance."""

    def __init__(self, vault: _StubVault) -> None:
        self._kind = "stub"
        self._vault = vault

    @property
    def kind(self) -> str:
        return self._kind

    def create(
        self,
        options: VaultOptions,
        token_source: AccessTokenSource | None = None,
    ) -> Result[CloudKeyVault]:
        return ok(self._vault)

    def authorization(self, options: VaultOptions) -> Result[None]:
        return ok(None)


def test_read_manifest_when_absent_and_populated(tmp_path: Path) -> None:
    manifest_path = ConfigurationManifestReader.default_manifest_path(tmp_path)
    empty = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert empty.ok
    assert empty.value.applications == ()
    assert empty.value.key_vaults == ()
    assert empty.value.namespace_registry == {}

    keyring = KeyringInMemory()
    writer = ConfigurationManifestWriter()
    assert writer.provision_application(manifest_path, "orders", tmp_path / ".nyssa-ai" / "apps" / "orders").ok
    assert writer.set_vault(
        manifest_path,
        VaultOptions(
            name="bws-prod",
            kind="bitwarden-secrets",
            endpoint="https://vault.example.test",
            credential="oauth/bws",
            cache_ttl_seconds=30,
            secrets={"accessToken": "secret-token-never-exposed"},
        ),
        keyring=keyring,
    ).ok
    assert ConfigurationManifestAdmin.register_shared_namespace(manifest_path, "common-smtp", "shared/common-smtp.json").ok
    assert ConfigurationManifestAdmin.attach_shared_namespace(manifest_path, "orders", "common-smtp").ok

    snapshot = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snapshot.ok
    assert len(snapshot.value.applications) == 1
    app = snapshot.value.applications[0]
    assert app.name == "orders"
    assert app.shared_namespaces == ("common-smtp",)

    assert len(snapshot.value.key_vaults) == 1
    vault = snapshot.value.key_vaults[0]
    assert vault.name == "bws-prod"
    assert vault.kind == "bitwarden-secrets"
    assert vault.secret_key_names == ("accessToken",)
    assert "secret-token-never-exposed" not in repr(snapshot.value)
    assert snapshot.value.namespace_registry["common-smtp"] == "shared/common-smtp.json"


def test_register_and_attach_shared_namespace_validation_and_preservation(tmp_path: Path) -> None:
    manifest_path = ConfigurationManifestReader.default_manifest_path(tmp_path)
    keyring = KeyringInMemory()
    writer = ConfigurationManifestWriter()

    bad = ConfigurationManifestAdmin.register_shared_namespace(manifest_path, "../bad", "shared/x.json")
    assert not bad.ok and bad.category == "Validation"
    same_path = ConfigurationManifestAdmin.register_shared_namespace(manifest_path, "good", str(manifest_path))
    assert not same_path.ok and same_path.category == "Validation"

    assert writer.provision_application(manifest_path, "orders", tmp_path / ".nyssa-ai" / "apps" / "orders").ok
    missing_ns = ConfigurationManifestAdmin.attach_shared_namespace(manifest_path, "orders", "missing-ns")
    assert not missing_ns.ok and missing_ns.category == "NotFound"

    assert ConfigurationManifestAdmin.register_shared_namespace(manifest_path, "common-smtp", "shared/common-smtp.json").ok
    missing_app = ConfigurationManifestAdmin.attach_shared_namespace(manifest_path, "missing-app", "common-smtp")
    assert not missing_app.ok and missing_app.category == "NotFound"

    assert ConfigurationManifestAdmin.attach_shared_namespace(manifest_path, "orders", "common-smtp").ok
    assert ConfigurationManifestAdmin.attach_shared_namespace(manifest_path, "orders", "common-smtp").ok

    assert writer.set_vault(manifest_path, VaultOptions(name="v1", kind="bitwarden"), keyring=keyring).ok

    snapshot = ConfigurationManifestAdmin.read_manifest(manifest_path)
    assert snapshot.ok
    assert snapshot.value.namespace_registry["common-smtp"] == "shared/common-smtp.json"
    assert snapshot.value.applications[0].shared_namespaces == ("common-smtp",)


def test_list_application_namespaces_returns_owned_and_shared(tmp_path: Path) -> None:
    manifest_path = ConfigurationManifestReader.default_manifest_path(tmp_path)
    app_dir = tmp_path / ".nyssa-ai" / "apps" / "orders"
    assert ProtectedFileSystem.create_directory(app_dir).ok
    assert ProtectedFileSystem.create_file(app_dir / "database.json", "{}").ok
    assert ProtectedFileSystem.create_file(app_dir / ".ignored.json", "{}").ok

    writer = ConfigurationManifestWriter()
    assert writer.provision_application(manifest_path, "orders", app_dir).ok
    assert ConfigurationManifestAdmin.register_shared_namespace(manifest_path, "common-smtp", "shared/common-smtp.json").ok
    assert ConfigurationManifestAdmin.register_shared_namespace(manifest_path, "common-db", "shared/common-db.json").ok
    assert ConfigurationManifestAdmin.attach_shared_namespace(manifest_path, "orders", "common-smtp").ok
    assert ConfigurationManifestAdmin.attach_shared_namespace(manifest_path, "orders", "common-db").ok

    shared_dir = tmp_path / ".nyssa-ai" / "shared"
    assert ProtectedFileSystem.create_directory(shared_dir).ok
    assert ProtectedFileSystem.create_file(shared_dir / "common-smtp.json", "{}").ok

    listed = ConfigurationManifestAdmin.list_application_namespaces(manifest_path, "orders")
    assert listed.ok
    assert listed.value == [
        ManifestNamespaceInfo(namespace="common-db", is_shared=True, exists_on_disk=False),
        ManifestNamespaceInfo(namespace="common-smtp", is_shared=True, exists_on_disk=True),
        ManifestNamespaceInfo(namespace="database", is_shared=False, exists_on_disk=True),
    ]

    missing = ConfigurationManifestAdmin.list_application_namespaces(manifest_path, "missing")
    assert not missing.ok and missing.category == "NotFound"


def test_auto_provision_application_false_does_not_create_manifest(tmp_path: Path) -> None:
    manifest_path = ConfigurationManifestReader.default_manifest_path(tmp_path)
    created = ConfigurationClient.create(
        BootstrapOptions(
            application_name="unregistered-app",
            manifest_path=str(manifest_path),
            configuration_directory=str(tmp_path / "unregistered"),
            auto_provision_application=False,
        ),
        keyring=KeyringInMemory(),
    )
    assert not created.ok
    assert created.category == "NotFound"
    assert not manifest_path.exists()


def test_list_entry_metadata_returns_ordinal_metadata_without_reading_provider_values(tmp_path: Path) -> None:
    manifest_path = ConfigurationManifestReader.default_manifest_path(tmp_path)
    vault = _StubVault("stub-vault")
    client_res = ConfigurationClient.create(
        BootstrapOptions(
            application_name="orders",
            manifest_path=str(manifest_path),
            configuration_directory=str(tmp_path / "orders"),
            key_vault=VaultOptions(name="stub-vault", kind="stub"),
        ),
        keyring=KeyringInMemory(),
        vault_factories=[_StubVaultFactory(vault)],
    )
    assert client_res.ok
    client = client_res.value

    assert client.set("mail", "host", "smtp.example.test").ok
    assert client.set("mail", "apiKey", "secret-val", provider="stub-vault").ok
    assert client.set("mail", "password", "local-secret", provider="aesLocal").ok

    vault.fail_reads = True
    meta = client.list_entry_metadata("mail")
    assert meta.ok
    assert meta.value == [
        ConfigurationEntryMetadata(key="apiKey", provider="stub-vault", is_secret=True, reauth_required=False),
        ConfigurationEntryMetadata(key="host", provider="plaintext", is_secret=False, reauth_required=False),
        ConfigurationEntryMetadata(key="password", provider="aesLocal", is_secret=True, reauth_required=False),
    ]

    absent = client.list_entry_metadata("missing")
    assert absent.ok and absent.value == []
