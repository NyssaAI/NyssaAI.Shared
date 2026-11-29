# Responsibility: Use-case test manifest-admin inspection, shared-namespace registration/attachment, and entry metadata enumeration.
# Public interface:
# `-- test_manifest_admin_registers_attaches_and_inspects_metadata_without_decrypting(tmp_path)
"""Use-case tutorial test for ConfigurationManifestAdmin and list_entry_metadata."""

from pathlib import Path

from nyssa_ai_configuration import (
    BootstrapOptions,
    ConfigurationClient,
    ConfigurationEntryMetadata,
    ConfigurationManifestAdmin,
    KeyringInMemory,
    ManifestNamespaceInfo,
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
