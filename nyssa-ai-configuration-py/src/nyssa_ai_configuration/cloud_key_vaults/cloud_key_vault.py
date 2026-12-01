# Responsibility: Define the CloudKeyVault protocol for reading, writing, removing, listing, renaming, and deleting remote vault secrets.
# Public interface:
# `-- CloudKeyVault
#     +-- delete_secret_by_id(secret_id)
#     +-- list_secrets()
#     +-- name
#     +-- read(pointer)
#     +-- recovery
#     +-- remove(pointer)
#     +-- rename_secret(secret_id, new_key)
#     `-- write(namespace, key, value)
"""Protocol implemented by external cloud key vault adapters."""

from typing import Protocol

from nyssa_ai_configuration.cloud_key_vaults.cloud_key_vault_recovery import (
    CloudKeyVaultRecovery,
)
from nyssa_ai_configuration.cloud_key_vaults.types import (
    ConfigurationPointer,
    VaultSecretMetadata,
)
from nyssa_ai_configuration.values.types import ConfigurationRemoval
from nyssa_ai_result import Result


class CloudKeyVault(Protocol):
    """Contract for reading, writing, removing, listing, renaming, and deleting secrets in a remote cloud key vault."""

    @property
    def name(self) -> str:
        """Return the configured registration name of this vault instance."""
        ...

    @property
    def recovery(self) -> CloudKeyVaultRecovery | None:
        """Return the optional CloudKeyVaultRecovery capability if supported by this vault."""
        ...

    def read(self, pointer: ConfigurationPointer) -> Result[str]:
        """Read the cleartext secret referenced by pointer."""
        ...

    def write(self, namespace: str, key: str, value: str) -> Result[ConfigurationPointer]:
        """Write value for (namespace, key) to the remote vault and return its ConfigurationPointer."""
        ...

    def remove(self, pointer: ConfigurationPointer) -> Result[bool]:
        """Remove pointer from the remote vault; return Ok(True) if remote value remains (soft-delete/retained) or Ok(False) if purged."""
        ...

    def list_secrets(self) -> Result[list[VaultSecretMetadata]]:
        """List non-sensitive secret metadata in the remote vault sorted by key without exposing secret values."""
        ...

    def rename_secret(self, secret_id: str, new_key: str) -> Result[None]:
        """Rename a secret's key in place by its provider-native identifier without reading or altering its value."""
        ...

    def delete_secret_by_id(self, secret_id: str) -> Result[ConfigurationRemoval]:
        """Delete a secret directly by its provider-native identifier and report remote retention."""
        ...
