"""Tests for the shared JSONL record contract."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta, timezone

from nyssa_ai_logging import LoggingBuilder
from test.unit.helpers.fixed_clock import FixedClock
from test.unit.helpers.temp_log_workspace import TempLogWorkspace


def test_jsonl_uses_canonical_utc_millisecond_timestamp_and_structured_values() -> None:
    clock = FixedClock(datetime(2026, 11, 29, 15, 52, 27, 629000, tzinfo=UTC))
    with TempLogWorkspace() as workspace:
        with LoggingBuilder("Information", clock, logger_name="checkout.service").add_nyssa_json_file(
            workspace.log_path
        ):
            logging.getLogger("checkout.service").info(
                "Order {OrderId} placed",
                extra={
                    "operation": "OrderAccepted",
                    "fields": {
                        "OrderId": 1042,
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
                                629123,
                                tzinfo=timezone(timedelta(hours=2)),
                            ),
                            "ratio": float("inf"),
                        },
                        "Items": [1, 2, 3],
                        "LineItems": [{"sku": "SKU-1", "quantity": 2}],
                        "OccurredAt": datetime(
                            2026,
                            11,
                            29,
                            17,
                            52,
                            27,
                            629123,
                            tzinfo=timezone(timedelta(hours=2)),
                        ),
                        "NotFinite": float("nan"),
                    },
                },
            )

        record = workspace.read_records()[0]
        assert list(record) == [
            "Timestamp",
            "Level",
            "Message",
            "Module",
            "Operation",
            "Exception",
            "AdditionalFields",
        ]
        assert record["Level"] == "Information"
        assert record["Message"] == "Order 1042 placed"
        assert record["Module"] == "checkout.service"
        assert record["Operation"] == "OrderAccepted"
        assert record["Exception"] is None
        assert record["AdditionalFields"] == {
            "OrderId": 1042,
            "Details": {
                "currency": "USD",
                "approved": True,
                "occurredAt": "2026-11-29T15:52:27.629Z",
                "ratio": "Infinity",
            },
            "Items": [1, 2, 3],
            "LineItems": [{"sku": "SKU-1", "quantity": 2}],
            "OccurredAt": "2026-11-29T15:52:27.629Z",
            "NotFinite": "NaN",
        }
        assert record["Timestamp"] == "2026-11-29T15:52:27.629Z"
