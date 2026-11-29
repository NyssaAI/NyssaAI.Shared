# Responsibility: Serialize LogRecord instances to single UTF-8 JSON lines conforming to Nyssa schema.
# Public interface:
# +-- LogRecordSerializer
# |   `-- serialize(record)
# `-- sanitize_json_value(value, ancestors)
"""Serialization of LogRecord to JSON strings."""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal
from enum import Enum

from nyssa_ai_logging.file_logging.format_utc_timestamp_milliseconds import (
    format_utc_timestamp_milliseconds,
)
from nyssa_ai_logging.file_logging.log_record import LogRecord


def sanitize_json_value(value: object, ancestors: set[int] | None = None) -> object:
    """Sanitize individual additional field values for JSON compliance."""
    if value is None:
        return None
    if isinstance(value, Enum):
        return value.name
    if isinstance(value, (str, bool)):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, Decimal):
        if not value.is_finite():
            return _format_non_finite_decimal(value)
        number = float(value)
        return number if math.isfinite(number) else str(value)
    if isinstance(value, float):
        return value if math.isfinite(value) else _format_non_finite_float(value)
    if isinstance(value, datetime):
        return format_utc_timestamp_milliseconds(value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, BaseException):
        return str(value)
    if isinstance(value, (Mapping, list, tuple)):
        seen = ancestors if ancestors is not None else set()
        identity = id(value)
        if identity in seen:
            return str(value)
        seen.add(identity)
        try:
            if isinstance(value, Mapping):
                return {
                    _json_object_key(key): sanitize_json_value(nested, seen)
                    for key, nested in value.items()
                }
            return [sanitize_json_value(nested, seen) for nested in value]
        finally:
            seen.remove(identity)
    return str(value)


def _json_object_key(key: object) -> str:
    if isinstance(key, str):
        return key
    if key is None:
        return "null"
    if isinstance(key, bool):
        return "true" if key else "false"
    return str(key)


def _format_non_finite_float(value: float) -> str:
    if math.isnan(value):
        return "NaN"
    return "Infinity" if value > 0 else "-Infinity"


def _format_non_finite_decimal(value: Decimal) -> str:
    if value.is_nan():
        return "NaN"
    return "-Infinity" if value.is_signed() else "Infinity"


class LogRecordSerializer:
    """Static serializer for converting LogRecord into single-line JSON string."""

    @staticmethod
    def serialize(record: LogRecord) -> str:
        """Serialize a LogRecord into a single JSON line without newlines."""
        sanitized_fields: dict[str, object] = {
            k: sanitize_json_value(v) for k, v in record.AdditionalFields.items()
        }

        payload: dict[str, object] = {
            "Timestamp": record.Timestamp,
            "Level": record.Level,
            "Message": record.Message,
            "Module": record.Module,
            "Operation": record.Operation,
            "Exception": record.Exception,
            "AdditionalFields": sanitized_fields,
        }

        return json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
