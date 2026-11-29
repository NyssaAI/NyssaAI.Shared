# Responsibility: Bridge Python stdlib logging records into OpenTelemetry logs with trace correlation.
# Public interface:
# `-- create_otel_handler(minimum_level, clock, record_sink)
"""Stdlib logging.Handler forwarding records to the OpenTelemetry Logs API."""

from __future__ import annotations

import json
import logging
import math
from collections.abc import Callable, Mapping
from datetime import UTC, date, datetime
from decimal import Decimal
from enum import Enum

from opentelemetry import _logs as otel_logs
from opentelemetry._logs import SeverityNumber
from opentelemetry.trace import TraceFlags

from nyssa_ai_logging.file_logging.clock import Clock
from nyssa_ai_logging.file_logging.extract_nyssa_record import extract_nyssa_record
from nyssa_ai_logging.file_logging.format_utc_timestamp_milliseconds import (
    format_utc_timestamp_milliseconds,
)
from nyssa_ai_logging.file_logging.log_record import LogRecord
from nyssa_ai_logging.file_logging.log_record_serializer import sanitize_json_value
from nyssa_ai_logging.file_logging.system_clock import SystemClock
from nyssa_ai_logging.log_level import LogLevel, to_python_log_level

_SEVERITY_MAP: dict[str, SeverityNumber] = {
    "Trace": SeverityNumber.TRACE,
    "Debug": SeverityNumber.DEBUG,
    "Information": SeverityNumber.INFO,
    "Warning": SeverityNumber.WARN,
    "Error": SeverityNumber.ERROR,
    "Critical": SeverityNumber.FATAL,
}


def _to_otel_primitive(value: object) -> str | bool | int | float:
    """Coerce an attribute value to an OpenTelemetry-compatible scalar."""
    if isinstance(value, float) and not math.isfinite(value):
        return str(sanitize_json_value(value))
    if isinstance(value, (str, bool, int, float)):
        return value
    if isinstance(value, datetime):
        return format_utc_timestamp_milliseconds(value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Enum):
        return value.name
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, (Mapping, list, tuple)):
        return json.dumps(
            sanitize_json_value(value),
            separators=(",", ":"),
            ensure_ascii=False,
        )
    return str(value)


def create_otel_handler(
    minimum_level: LogLevel | int | None = None,
    clock: Clock | None = None,
    record_sink: Callable[[LogRecord], None] | None = None,
) -> logging.Handler:
    """Create a stdlib logging.Handler that bridges records to OpenTelemetry."""
    effective_clock = clock if clock is not None else SystemClock()
    py_level = to_python_log_level(minimum_level) if minimum_level is not None else logging.NOTSET

    class _OtelLoggingHandler(logging.Handler):
        """Stdlib logging.Handler emitting OpenTelemetry LogRecords."""

        def __init__(self) -> None:
            super().__init__(level=py_level)

        def emit(self, record: logging.LogRecord) -> None:
            try:
                nyssa_record = extract_nyssa_record(record, effective_clock)
                if record_sink is not None:
                    record_sink(nyssa_record)

                trace_id_hex = str(nyssa_record.AdditionalFields.get("TraceId", ""))
                span_id_hex = str(nyssa_record.AdditionalFields.get("SpanId", ""))
                trace_id_int = int(trace_id_hex, 16) if len(trace_id_hex) == 32 else 0
                span_id_int = int(span_id_hex, 16) if len(span_id_hex) == 16 else 0

                attrs: dict[str, str | bool | int | float] = {
                    "code.namespace": nyssa_record.Module,
                }
                if nyssa_record.Operation:
                    attrs["event.name"] = nyssa_record.Operation
                exception_message = nyssa_record.ExceptionMessage or nyssa_record.Exception
                if exception_message:
                    attrs["exception.message"] = exception_message
                for k, v in nyssa_record.AdditionalFields.items():
                    if k not in ("TraceId", "SpanId", "ParentSpanId") and v is not None:
                        attrs[k] = _to_otel_primitive(v)

                timestamp = datetime.fromisoformat(nyssa_record.Timestamp)
                elapsed = timestamp.astimezone(UTC) - datetime(1970, 1, 1, tzinfo=UTC)
                timestamp_ns = (
                    (elapsed.days * 86_400 + elapsed.seconds) * 1_000_000_000
                    + elapsed.microseconds * 1_000
                )
                observed_timestamp_ns = int(effective_clock.now().timestamp() * 1_000_000_000)
                severity = _SEVERITY_MAP.get(nyssa_record.Level, SeverityNumber.INFO)

                otel_logger = otel_logs.get_logger(nyssa_record.Module or "nyssa_ai_logging")
                trace_flags = (
                    TraceFlags(TraceFlags.SAMPLED)
                    if trace_id_int
                    else TraceFlags(TraceFlags.DEFAULT)
                )
                otel_record = otel_logs.LogRecord(
                    timestamp=timestamp_ns,
                    observed_timestamp=observed_timestamp_ns,
                    trace_id=trace_id_int,
                    span_id=span_id_int,
                    trace_flags=trace_flags,
                    severity_text=nyssa_record.Level,
                    severity_number=severity,
                    body=nyssa_record.MessageTemplate or nyssa_record.Message,
                    attributes=attrs,
                )
                otel_logger.emit(otel_record)
            except Exception:  # noqa: BLE001 - telemetry failures must not change application logging.
                self.handleError(record)

    return _OtelLoggingHandler()
