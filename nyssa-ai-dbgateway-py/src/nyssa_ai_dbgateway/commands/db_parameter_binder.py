# Responsibility: Concrete parameter binder implementation for SQLite and PostgreSQL.
# Public interface:
# `-- DbParameterBinder
#     +-- add(name, value)
#     +-- add_guid_array(name, values)
#     +-- add_int32_array(name, values)
#     +-- add_int64_array(name, values)
#     +-- add_json(name, json_text)
#     +-- add_many(parameters)
#     +-- add_nullable_vector(name, values)
#     +-- add_string_array(name, values)
#     +-- add_vector(name, values)
#     +-- new()
#     +-- register_postgres_adapters(adapters)
#     +-- to_postgres_values(param_names)
#     `-- to_sqlite_dict()
"""Concrete parameter binder."""

from datetime import date, datetime
from decimal import Decimal
import json
import math
import struct
from typing import Mapping, Sequence
from uuid import UUID
from psycopg.adapt import AdaptersMap, Dumper
from psycopg.types.array import ListDumper
from psycopg.types.json import Jsonb

_INT32_MIN = -(2**31)
_INT32_MAX = 2**31 - 1
_INT64_MIN = -(2**63)
_INT64_MAX = 2**63 - 1


def _build_pg_types() -> tuple[
    type[str],
    type[list[str]],
    type[list[UUID]],
    type[list[int]],
    type[list[int]],
]:
    class _PgVectorLiteral(str):
        pass

    class _PgTextArray(list[str]):
        pass

    class _PgUuidArray(list[UUID]):
        pass

    class _PgInt64Array(list[int]):
        pass

    class _PgInt32Array(list[int]):
        pass

    return (
        _PgVectorLiteral,
        _PgTextArray,
        _PgUuidArray,
        _PgInt64Array,
        _PgInt32Array,
    )


def _build_pg_dumpers() -> tuple[
    type[Dumper],
    type[ListDumper],
    type[ListDumper],
    type[ListDumper],
    type[ListDumper],
]:
    class _PgVectorDumper(Dumper):
        oid = 0

        def dump(self, obj: object) -> bytes | None:
            if not isinstance(obj, str):
                raise TypeError("Expected string vector literal.")
            return obj.encode("utf-8")

    class _TextArrayDumper(ListDumper):
        oid = 1009
        element_oid = 25

    class _UuidArrayDumper(ListDumper):
        oid = 2951
        element_oid = 2950

    class _Int64ArrayDumper(ListDumper):
        oid = 1016
        element_oid = 20

    class _Int32ArrayDumper(ListDumper):
        oid = 1007
        element_oid = 23

    return (
        _PgVectorDumper,
        _TextArrayDumper,
        _UuidArrayDumper,
        _Int64ArrayDumper,
        _Int32ArrayDumper,
    )


(
    _PG_VECTOR_LITERAL_TYPE,
    _PG_TEXT_ARRAY_TYPE,
    _PG_UUID_ARRAY_TYPE,
    _PG_INT64_ARRAY_TYPE,
    _PG_INT32_ARRAY_TYPE,
) = _build_pg_types()

(
    _PG_VECTOR_DUMPER,
    _TEXT_ARRAY_DUMPER,
    _UUID_ARRAY_DUMPER,
    _INT64_ARRAY_DUMPER,
    _INT32_ARRAY_DUMPER,
) = _build_pg_dumpers()


def _reject_json_constant(constant: str) -> object:
    raise ValueError(f"Invalid non-standard JSON constant: {constant}.")


def _normalize_name(name: str) -> str:
    clean_name = name.strip().lstrip("@:").strip()
    if not clean_name:
        raise ValueError("Parameter name cannot be empty.")
    return clean_name


def _validate_vector_values(values: Sequence[float]) -> tuple[float, ...]:
    if isinstance(values, (str, bytes, bytearray)):
        raise ValueError("Vector values must be a sequence of finite numbers.")
    floats: list[float] = []
    for item in values:
        if not isinstance(item, (int, float)) or isinstance(item, bool):
            raise ValueError("Vector values must be finite floating-point numbers.")
        try:
            val = float(item)
            if not math.isfinite(val):
                raise ValueError("Vector values must be finite floating-point numbers.")
            struct.pack("<f", val)
        except OverflowError as exc:
            raise ValueError("Vector values must be finite float32 numbers.") from exc
        floats.append(0.0 if val == 0.0 else val)
    if not floats:
        raise ValueError("Vector values cannot be empty.")
    return tuple(floats)


def _validate_int_array(values: Sequence[int], min_val: int, max_val: int, kind: str) -> list[int]:
    if isinstance(values, (str, bytes, bytearray)):
        raise ValueError(f"{kind} array must be a sequence of integers.")
    out: list[int] = []
    for item in values:
        if not isinstance(item, int) or isinstance(item, bool):
            raise ValueError(f"{kind} array elements must be integers.")
        if item < min_val or item > max_val:
            raise ValueError(f"{kind} array element {item} is out of range.")
        out.append(int(item))
    return out


class DbParameterBinder:
    """Holds parameters and transforms them per dialect."""

    def __init__(self) -> None:
        self._sqlite_values: dict[str, object] = {}
        self._postgres_values: dict[str, object] = {}

    @staticmethod
    def register_postgres_adapters(adapters: AdaptersMap) -> None:
        """Register untyped vector and typed scalar array dumpers on a psycopg AdaptersMap."""
        adapters.register_dumper(_PG_VECTOR_LITERAL_TYPE, _PG_VECTOR_DUMPER)
        adapters.register_dumper(_PG_TEXT_ARRAY_TYPE, _TEXT_ARRAY_DUMPER)
        adapters.register_dumper(_PG_UUID_ARRAY_TYPE, _UUID_ARRAY_DUMPER)
        adapters.register_dumper(_PG_INT64_ARRAY_TYPE, _INT64_ARRAY_DUMPER)
        adapters.register_dumper(_PG_INT32_ARRAY_TYPE, _INT32_ARRAY_DUMPER)

    def add(self, name: str, value: object) -> None:
        """Add parameter, stripping leading '@' or ':' if present."""
        clean_name = _normalize_name(name)
        self._sqlite_values[clean_name] = value
        self._postgres_values[clean_name] = value

    def add_many(self, parameters: Mapping[str, object]) -> None:
        """Add multiple parameters."""
        for k, v in parameters.items():
            self.add(k, v)

    def add_vector(self, name: str, values: Sequence[float]) -> None:
        """Add a validated non-empty float vector parameter."""
        clean_name = _normalize_name(name)
        floats = _validate_vector_values(values)
        self._sqlite_values[clean_name] = struct.pack(f"<{len(floats)}f", *floats)
        self._postgres_values[clean_name] = _PG_VECTOR_LITERAL_TYPE(
            "[" + ",".join(str(x) for x in floats) + "]"
        )

    def add_nullable_vector(self, name: str, values: Sequence[float] | None) -> None:
        """Add a nullable validated float vector parameter."""
        clean_name = _normalize_name(name)
        if values is None:
            self._sqlite_values[clean_name] = None
            self._postgres_values[clean_name] = None
            return
        floats = _validate_vector_values(values)
        self._sqlite_values[clean_name] = struct.pack(f"<{len(floats)}f", *floats)
        self._postgres_values[clean_name] = _PG_VECTOR_LITERAL_TYPE(
            "[" + ",".join(str(x) for x in floats) + "]"
        )

    def add_json(self, name: str, json_text: str | None) -> None:
        """Add a validated JSON string parameter."""
        clean_name = _normalize_name(name)
        if json_text is None:
            self._sqlite_values[clean_name] = None
            self._postgres_values[clean_name] = None
            return
        if not isinstance(json_text, str) or not json_text.strip():
            raise ValueError("JSON payload cannot be blank.")
        parsed = json.loads(json_text, parse_constant=_reject_json_constant)
        self._sqlite_values[clean_name] = json_text
        self._postgres_values[clean_name] = Jsonb(parsed)

    def add_string_array(self, name: str, values: Sequence[str] | None) -> None:
        """Add a nullable 1-D string array parameter."""
        clean_name = _normalize_name(name)
        if values is None:
            self._sqlite_values[clean_name] = None
            self._postgres_values[clean_name] = None
            return
        if isinstance(values, (str, bytes, bytearray)):
            raise ValueError("String array must be a sequence of strings.")
        items: list[str] = []
        for item in values:
            if not isinstance(item, str):
                raise ValueError("String array elements must be strings.")
            items.append(item)
        self._sqlite_values[clean_name] = json.dumps(items, separators=(",", ":"))
        self._postgres_values[clean_name] = _PG_TEXT_ARRAY_TYPE(items)

    def add_guid_array(self, name: str, values: Sequence[UUID | str] | None) -> None:
        """Add a nullable 1-D UUID array parameter."""
        clean_name = _normalize_name(name)
        if values is None:
            self._sqlite_values[clean_name] = None
            self._postgres_values[clean_name] = None
            return
        if isinstance(values, (str, bytes, bytearray)):
            raise ValueError("GUID array must be a sequence of UUID or UUID strings.")
        items: list[UUID] = []
        for item in values:
            if isinstance(item, UUID):
                items.append(item)
            elif isinstance(item, str):
                items.append(UUID(item))
            else:
                raise ValueError("GUID array elements must be UUID instances or UUID strings.")
        self._sqlite_values[clean_name] = json.dumps([str(u) for u in items], separators=(",", ":"))
        self._postgres_values[clean_name] = _PG_UUID_ARRAY_TYPE(items)

    def add_int64_array(self, name: str, values: Sequence[int] | None) -> None:
        """Add a nullable 1-D int64 array parameter."""
        clean_name = _normalize_name(name)
        if values is None:
            self._sqlite_values[clean_name] = None
            self._postgres_values[clean_name] = None
            return
        items = _validate_int_array(values, _INT64_MIN, _INT64_MAX, "int64")
        self._sqlite_values[clean_name] = json.dumps(items, separators=(",", ":"))
        self._postgres_values[clean_name] = _PG_INT64_ARRAY_TYPE(items)

    def add_int32_array(self, name: str, values: Sequence[int] | None) -> None:
        """Add a nullable 1-D int32 array parameter."""
        clean_name = _normalize_name(name)
        if values is None:
            self._sqlite_values[clean_name] = None
            self._postgres_values[clean_name] = None
            return
        items = _validate_int_array(values, _INT32_MIN, _INT32_MAX, "int32")
        self._sqlite_values[clean_name] = json.dumps(items, separators=(",", ":"))
        self._postgres_values[clean_name] = _PG_INT32_ARRAY_TYPE(items)

    def to_sqlite_dict(self) -> dict[str, object]:
        """Convert values to SQLite-compatible primitives (integers, strings, floats, bytes, None)."""
        result: dict[str, object] = {}
        for k, v in self._sqlite_values.items():
            result[k] = self._coerce_sqlite_value(v)
        return result

    def to_postgres_values(self, param_names: list[str]) -> list[object]:
        """Map parameter names to ordered positional values for PostgreSQL."""
        result: list[object] = []
        for name in param_names:
            clean_name = _normalize_name(name)
            if clean_name not in self._postgres_values:
                raise ValueError(f"Missing parameter value for '{clean_name}'.")
            result.append(self._postgres_values[clean_name])
        return result

    @staticmethod
    def _coerce_sqlite_value(val: object) -> object:
        if val is None:
            return None
        if isinstance(val, bool):
            return 1 if val else 0
        if isinstance(val, (int, float, str, bytes)):
            return val
        if isinstance(val, Decimal):
            return str(val)
        if isinstance(val, (datetime, date)):
            return val.isoformat()
        if isinstance(val, UUID):
            return str(val)
        if isinstance(val, bytearray):
            return bytes(val)
        return str(val)
