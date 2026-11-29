"""Unit tests for mapping Nyssa log records to the OpenTelemetry Logs API."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta, timezone

import pytest
from opentelemetry import _logs as otel_logs
from opentelemetry._logs import SeverityNumber

from nyssa_ai_logging.configuration.logging_builder import LoggingBuilder
from nyssa_ai_logging.file_logging.log_record import LogRecord
from nyssa_ai_logging.telemetry.create_otel_handler import create_otel_handler
from test.unit.helpers.fixed_clock import FixedClock


class InMemoryOtelLogger:
    """Small in-memory implementation of the OpenTelemetry Logs API logger surface."""

    def __init__(self) -> None:
        self.records: list[otel_logs.LogRecord] = []

    def emit(self, record: otel_logs.LogRecord | None = None, **kwargs: object) -> None:
        if record is not None:
            self.records.append(record)


def test_otel_bridge_maps_nyssa_fields_and_uses_record_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    otel_logger = InMemoryOtelLogger()
    monkeypatch.setattr(otel_logs, "get_logger", lambda _name: otel_logger)
    clock = FixedClock(datetime(2026, 11, 29, 15, 52, 27, 629000, tzinfo=UTC))
    nyssa_records: list[LogRecord] = []
    handler = create_otel_handler(clock=clock, record_sink=nyssa_records.append)
    trace_id = "0123456789abcdef0123456789abcdef"
    span_id = "0123456789abcdef"
    exception = RuntimeError("payment declined")
    record = logging.LogRecord(
        "checkout.service",
        logging.ERROR,
        __file__,
        1,
        "Order {OrderId} rejected",
        ({"OrderId": 1042},),
        (RuntimeError, exception, None),
    )
    record.operation = "OrderRejected"
    record.fields = {
        "Tenant": "acme",
        "TraceId": trace_id,
        "SpanId": span_id,
        "Details": {
            "currency": "USD",
            "approved": True,
            "occurredAt": datetime(
                2026,
                11,
                29,
                17,
                52,
                27,
                629000,
                tzinfo=timezone(timedelta(hours=2)),
            ),
            "ratio": float("inf"),
        },
    }

    handler.emit(record)

    emitted = otel_logger.records[0]
    assert emitted.attributes is not None
    assert emitted.attributes["code.namespace"] == "checkout.service"
    assert emitted.attributes["event.name"] == "OrderRejected"
    assert emitted.attributes["exception.message"] == "payment declined"
    assert emitted.attributes["OrderId"] == 1042
    assert emitted.attributes["Tenant"] == "acme"
    assert emitted.attributes["Details"] == (
        '{"currency":"USD","approved":true,'
        '"occurredAt":"2026-11-29T15:52:27.629Z","ratio":"Infinity"}'
    )
    assert "TraceId" not in emitted.attributes
    assert "SpanId" not in emitted.attributes
    assert emitted.body == "Order {OrderId} rejected"
    assert emitted.severity_text == "Error"
    assert emitted.severity_number == SeverityNumber.ERROR
    assert emitted.timestamp % 1_000_000 == 0
    assert emitted.trace_id == int(trace_id, 16)
    assert emitted.span_id == int(span_id, 16)


def test_logging_builder_with_otel_disabled_after_enable_does_not_emit_to_otel_api_logger(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    otel_logger = InMemoryOtelLogger()
    monkeypatch.setattr(otel_logs, "get_logger", lambda _name: otel_logger)
    builder = LoggingBuilder("Information", logger_name="checkout.otel.toggle")

    try:
        builder.with_otel(True).with_otel(False)
        logging.getLogger("checkout.otel.toggle").info("Log after OpenTelemetry was disabled")
    finally:
        builder.dispose()

    assert otel_logger.records == []
