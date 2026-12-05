# Responsibility: Concrete reader implementation normalizing SQLite and PostgreSQL row values.
# Public interface:
# `-- DbRecordReader
#     +-- get_boolean(col)
#     +-- get_bytes(col)
#     +-- get_date_time_offset(col)
#     +-- get_decimal(col)
#     +-- get_float(col)
#     +-- get_guid_array(col)
#     +-- get_int(col)
#     +-- get_int32_array(col)
#     +-- get_int64_array(col)
#     +-- get_nullable_guid_array(col)
#     +-- get_nullable_int32_array(col)
#     +-- get_nullable_int64_array(col)
#     +-- get_nullable_string_array(col)
#     +-- get_nullable_vector(col)
#     +-- get_string(col)
#     +-- get_string_array(col)
#     +-- get_uuid(col)
#     +-- get_value(col)
#     +-- get_vector(col)
#     +-- is_null(col)
#     `-- new(row, columns, dialect)
"""Concrete record reader normalizing dialect variances."""

from datetime import datetime
from decimal import Decimal
import json
import math
import struct
from typing import Callable, Mapping, Sequence, TypeVar
from uuid import UUID
from nyssa_ai_dbgateway.types import DbDialect

_T = TypeVar("_T")
_INT32_MIN = -(2**31)
_INT32_MAX = 2**31 - 1
_INT64_MIN = -(2**63)
_INT64_MAX = 2**63 - 1


def _map_string_item(item: object) -> str:
    if not isinstance(item, str):
        raise ValueError("Array element is not a string.")
    return item


def _map_uuid_item(item: object) -> UUID:
    if isinstance(item, UUID):
        return item
    if isinstance(item, str):
        return UUID(item)
    if isinstance(item, bytes) and len(item) == 16:
        return UUID(bytes=item)
    raise ValueError("Array element is not a UUID.")


def _map_bounded_int(item: object, min_val: int, max_val: int, label: str) -> int:
    if not isinstance(item, int) or isinstance(item, bool):
        raise ValueError(f"Array element is not a {label} integer.")
    if item < min_val or item > max_val:
        raise ValueError(f"Array element {item} is out of {label} range.")
    return int(item)


def _map_int64_item(item: object) -> int:
    return _map_bounded_int(item, _INT64_MIN, _INT64_MAX, "int64")


def _map_int32_item(item: object) -> int:
    return _map_bounded_int(item, _INT32_MIN, _INT32_MAX, "int32")


def _validate_float32_element(fval: float, col: int | str) -> float:
    if not math.isfinite(fval):
        raise ValueError(f"Column {col} vector contains non-finite values.")
    try:
        struct.pack("<f", fval)
    except OverflowError as exc:
        raise ValueError("Vector values must be finite float32 numbers.") from exc
    return fval


class DbRecordReader:
    """Normalizes row values from SQLite and PostgreSQL."""

    def __init__(
        self,
        row: Sequence[object] | Mapping[str, object],
        columns: Sequence[str] | None = None,
        dialect: DbDialect = "sqlite",
    ) -> None:
        self._dialect = dialect
        if isinstance(row, Mapping):
            self._dict = {k.lower(): v for k, v in row.items()}
            self._list = list(row.values())
            self._col_map = {k.lower(): idx for idx, k in enumerate(row.keys())}
        else:
            self._list = list(row)
            self._col_map = {name.lower(): idx for idx, name in enumerate(columns or [])}
            self._dict = {name.lower(): self._list[idx] for name, idx in self._col_map.items()}

    def _get_raw(self, col: int | str) -> object:
        if isinstance(col, int):
            if col < 0 or col >= len(self._list):
                raise IndexError(f"Column index {col} out of range.")
            return self._list[col]
        name = col.lower()
        if name in self._dict:
            return self._dict[name]
        idx = self._col_map.get(name)
        if idx is not None:
            return self._list[idx]
        raise KeyError(f"Column '{col}' not found.")

    def is_null(self, col: int | str) -> bool:
        return self._get_raw(col) is None

    def get_boolean(self, col: int | str) -> bool:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        if isinstance(val, bool):
            return val
        if isinstance(val, int):
            return val != 0
        if isinstance(val, str):
            return val.lower() in ("true", "1", "t", "yes", "y")
        return bool(val)

    def get_int(self, col: int | str) -> int:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        if isinstance(val, (int, float, str, bytes, bytearray)):
            return int(val)
        raise ValueError(f"Cannot convert value {val} to int.")

    def get_float(self, col: int | str) -> float:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        if isinstance(val, (int, float, str, bytes, bytearray)):
            return float(val)
        raise ValueError(f"Cannot convert value {val} to float.")

    def get_decimal(self, col: int | str) -> Decimal:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        if isinstance(val, Decimal):
            return val
        return Decimal(str(val))

    def get_string(self, col: int | str) -> str:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        if isinstance(val, (dict, list)):
            return json.dumps(val)
        return str(val)

    def get_uuid(self, col: int | str) -> UUID:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        if isinstance(val, UUID):
            return val
        if isinstance(val, str):
            return UUID(val)
        if isinstance(val, bytes):
            return UUID(bytes=val)
        raise ValueError(f"Cannot convert value {val} to UUID.")

    def get_date_time_offset(self, col: int | str) -> datetime:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        if isinstance(val, datetime):
            return val
        if isinstance(val, str):
            clean = val.replace("Z", "+00:00")
            return datetime.fromisoformat(clean)
        raise ValueError(f"Cannot convert value {val} to datetime.")

    def get_bytes(self, col: int | str) -> bytes:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        if isinstance(val, bytes):
            return val
        if isinstance(val, (bytearray, memoryview)):
            return bytes(val)
        raise ValueError(f"Cannot convert value {val} to bytes.")

    def get_vector(self, col: int | str) -> list[float]:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        return self._parse_vector(val, col)

    def get_nullable_vector(self, col: int | str) -> list[float] | None:
        val = self._get_raw(col)
        if val is None:
            return None
        return self._parse_vector(val, col)

    def get_string_array(self, col: int | str) -> list[str]:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        return self._parse_scalar_array(val, col, _map_string_item, "string")

    def get_nullable_string_array(self, col: int | str) -> list[str] | None:
        val = self._get_raw(col)
        if val is None:
            return None
        return self._parse_scalar_array(val, col, _map_string_item, "string")

    def get_guid_array(self, col: int | str) -> list[UUID]:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        return self._parse_scalar_array(val, col, _map_uuid_item, "UUID")

    def get_nullable_guid_array(self, col: int | str) -> list[UUID] | None:
        val = self._get_raw(col)
        if val is None:
            return None
        return self._parse_scalar_array(val, col, _map_uuid_item, "UUID")

    def get_int64_array(self, col: int | str) -> list[int]:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        return self._parse_scalar_array(val, col, _map_int64_item, "int64")

    def get_nullable_int64_array(self, col: int | str) -> list[int] | None:
        val = self._get_raw(col)
        if val is None:
            return None
        return self._parse_scalar_array(val, col, _map_int64_item, "int64")

    def get_int32_array(self, col: int | str) -> list[int]:
        val = self._get_raw(col)
        if val is None:
            raise ValueError(f"Column {col} is null.")
        return self._parse_scalar_array(val, col, _map_int32_item, "int32")

    def get_nullable_int32_array(self, col: int | str) -> list[int] | None:
        val = self._get_raw(col)
        if val is None:
            return None
        return self._parse_scalar_array(val, col, _map_int32_item, "int32")

    @staticmethod
    def _parse_vector(val: object, col: int | str) -> list[float]:
        if isinstance(val, (list, tuple)):
            if not val:
                raise ValueError(f"Column {col} vector cannot be empty.")
            out: list[float] = []
            for item in val:
                if not isinstance(item, (int, float)) or isinstance(item, bool):
                    raise ValueError(f"Column {col} vector contains non-numeric value.")
                try:
                    fval = float(item)
                except OverflowError as exc:
                    raise ValueError("Vector values must be finite float32 numbers.") from exc
                out.append(_validate_float32_element(fval, col))
            return out

        if isinstance(val, str):
            trimmed = val.strip()
            if len(trimmed) < 3 or not trimmed.startswith("[") or not trimmed.endswith("]"):
                raise ValueError(f"Column {col} cannot be coerced to vector.")
            body = trimmed[1:-1].strip()
            if not body:
                raise ValueError(f"Column {col} vector cannot be empty.")
            out = []
            for token in body.split(","):
                part = token.strip()
                if not part:
                    raise ValueError(f"Column {col} cannot be coerced to vector.")
                fval = float(part)
                out.append(_validate_float32_element(fval, col))
            return out

        if isinstance(val, (bytes, bytearray, memoryview)):
            raw_bytes = bytes(val) if not isinstance(val, bytes) else val
            if len(raw_bytes) == 0 or len(raw_bytes) % 4 != 0:
                raise ValueError(f"Column {col} bytes length is invalid for float32 vector.")
            count = len(raw_bytes) // 4
            unpacked = list(struct.unpack(f"<{count}f", raw_bytes))
            for fval in unpacked:
                _validate_float32_element(fval, col)
            return unpacked

        raise ValueError(f"Column {col} cannot be coerced to vector.")

    @staticmethod
    def _parse_scalar_array(
        val: object,
        col: int | str,
        mapper: Callable[[object], _T],
        type_name: str,
    ) -> list[_T]:
        items: Sequence[object]
        if isinstance(val, str):
            try:
                parsed = json.loads(val)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Column {col} contains invalid JSON array data.") from exc
            if not isinstance(parsed, list):
                raise ValueError(f"Column {col} JSON payload is not an array.")
            items = parsed
        elif isinstance(val, (list, tuple)):
            items = val
        else:
            raise ValueError(f"Column {col} cannot be coerced to {type_name} array.")

        return [mapper(item) for item in items]

    def get_value(self, col: int | str) -> object:
        return self._get_raw(col)
