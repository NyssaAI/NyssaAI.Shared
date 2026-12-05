# Responsibility: Mark manifest as a package for manifest reading, writing, and bootstrap types.
# Public interface:
# (none)
"""Manifest package."""

from __future__ import annotations

from typing import TYPE_CHECKING

from nyssa_ai_configuration.manifest.types import ManifestBrokerInfo

if TYPE_CHECKING:
    from nyssa_ai_configuration.manifest.configuration_manifest_admin import (
        ConfigurationManifestAdmin,
    )
    from nyssa_ai_configuration.manifest.configuration_manifest_reader import (
        ConfigurationManifestReader,
    )

__all__ = ["ConfigurationManifestAdmin", "ConfigurationManifestReader", "ManifestBrokerInfo"]


def __getattr__(name: str) -> object:
    """Lazily resolve reader and admin exports to avoid circular package imports."""
    if name == "ConfigurationManifestReader":
        from nyssa_ai_configuration.manifest.configuration_manifest_reader import (
            ConfigurationManifestReader,
        )

        return ConfigurationManifestReader
    if name == "ConfigurationManifestAdmin":
        from nyssa_ai_configuration.manifest.configuration_manifest_admin import (
            ConfigurationManifestAdmin,
        )

        return ConfigurationManifestAdmin
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
