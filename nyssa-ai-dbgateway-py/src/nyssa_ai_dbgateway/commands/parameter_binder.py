# Responsibility: Provide parameter binding contract for typed commands and queries.
# Public interface:
# `-- ParameterBinder
#     +-- add(name, value)
#     +-- add_guid_array(name, values)
#     +-- add_int32_array(name, values)
#     +-- add_int64_array(name, values)
#     +-- add_json(name, json_text)
#     +-- add_many(parameters)
#     +-- add_nullable_vector(name, values)
#     +-- add_string_array(name, values)
#     `-- add_vector(name, values)
"""Parameter binder protocol."""

from typing import Mapping, Protocol, Sequence
from uuid import UUID


class ParameterBinder(Protocol):
    """Binds named parameters for execution."""

    def add(self, name: str, value: object) -> None:
        """Add a named parameter with automatic coercion."""
        ...

    def add_many(self, parameters: Mapping[str, object]) -> None:
        """Add multiple named parameters."""
        ...

    def add_vector(self, name: str, values: Sequence[float]) -> None:
        """Add a float vector parameter."""
        ...

    def add_nullable_vector(self, name: str, values: Sequence[float] | None) -> None:
        """Add a nullable float vector parameter."""
        ...

    def add_json(self, name: str, json_text: str | None) -> None:
        """Add a JSON string parameter."""
        ...

    def add_string_array(self, name: str, values: Sequence[str] | None) -> None:
        """Add a string array parameter."""
        ...

    def add_guid_array(self, name: str, values: Sequence[UUID | str] | None) -> None:
        """Add a GUID/UUID array parameter."""
        ...

    def add_int64_array(self, name: str, values: Sequence[int] | None) -> None:
        """Add an int64 array parameter."""
        ...

    def add_int32_array(self, name: str, values: Sequence[int] | None) -> None:
        """Add an int32 array parameter."""
        ...
