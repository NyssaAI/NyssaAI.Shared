# Responsibility: Format datetimes as canonical UTC timestamps with millisecond precision.
# Public interface:
# `-- format_utc_timestamp_milliseconds(timestamp)
"""Canonical UTC timestamp formatting."""

from __future__ import annotations

from datetime import UTC, datetime


def format_utc_timestamp_milliseconds(timestamp: datetime) -> str:
    """Format an aware or naive datetime as UTC RFC 3339 with exactly millisecond precision."""
    normalized = timestamp.replace(tzinfo=UTC) if timestamp.tzinfo is None else timestamp.astimezone(UTC)
    return normalized.isoformat(timespec="milliseconds").replace("+00:00", "Z")
