# Responsibility: Verify ConfigurationLog structured output, debug gating, sink-failure containment, and allowlisted fields via Python stdlib logging.
# Public interface:
# +-- test_configuration_log_contains_handler_failure_without_raising()
# +-- test_configuration_log_emits_structured_records_to_standard_python_logging()
# `-- test_configuration_log_gates_debug_records_unless_debug_level_enabled()
"""Unit tests for ConfigurationLog operational boundary logging (PY-LOG)."""

import logging

from nyssa_ai_configuration.logging.configuration_log import ConfigurationLog


def test_configuration_log_emits_structured_records_to_standard_python_logging() -> None:
    """Verify ConfigurationLog writes allowlisted structured fields to logging.getLogger('nyssa_ai_configuration')."""
    records: list[logging.LogRecord] = []

    class _CaptureHandler(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    pkg_logger = logging.getLogger("nyssa_ai_configuration")
    prev_level = pkg_logger.level
    handler = _CaptureHandler()
    pkg_logger.addHandler(handler)
    pkg_logger.setLevel(logging.INFO)
    try:
        ConfigurationLog.degraded("file_lock.acquire", "lock.retry", 12.5, "filesystem", 2)
        ConfigurationLog.completed("store.set", "success", 3.5, dependency="filesystem", attempts=1)

        assert len(records) == 2
        assert records[0].levelno == logging.WARNING
        assert getattr(records[0], "version", None) == "0.12.0"
        assert getattr(records[0], "operation", None) == "file_lock.acquire"
        assert getattr(records[0], "code", None) == "lock.retry"
        assert getattr(records[0], "dependency", None) == "filesystem"
        assert getattr(records[0], "attempts", None) == 2

        assert records[1].levelno == logging.INFO
        assert getattr(records[1], "version", None) == "0.12.0"
        assert getattr(records[1], "operation", None) == "store.set"
        assert getattr(records[1], "outcome", None) == "success"
        assert getattr(records[1], "elapsed_ms", None) == 3.5
    finally:
        pkg_logger.removeHandler(handler)
        pkg_logger.setLevel(prev_level)


def test_configuration_log_gates_debug_records_unless_debug_level_enabled() -> None:
    """Verify debug records are skipped at INFO level and emitted when DEBUG is enabled on the stdlib logger."""
    records: list[logging.LogRecord] = []

    class _CaptureHandler(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    pkg_logger = logging.getLogger("nyssa_ai_configuration")
    prev_level = pkg_logger.level
    handler = _CaptureHandler()
    pkg_logger.addHandler(handler)
    try:
        pkg_logger.setLevel(logging.INFO)
        ConfigurationLog.debug("store.get", "cache.lookup", 0.5)
        assert records == []

        pkg_logger.setLevel(logging.DEBUG)
        ConfigurationLog.debug("store.get", "cache.lookup", 0.5)
        assert len(records) == 1
        assert records[0].levelno == logging.DEBUG
        assert getattr(records[0], "code", None) == "cache.lookup"
    finally:
        pkg_logger.removeHandler(handler)
        pkg_logger.setLevel(prev_level)


def test_configuration_log_contains_handler_failure_without_raising() -> None:
    """Verify handler exceptions never mask primary operations."""
    class _FailingHandler(logging.Handler):
        def handle(self, record: logging.LogRecord) -> bool:
            raise OSError("disk full")

    pkg_logger = logging.getLogger("nyssa_ai_configuration")
    prev_level = pkg_logger.level
    handler = _FailingHandler()
    pkg_logger.addHandler(handler)
    pkg_logger.setLevel(logging.INFO)
    try:
        ConfigurationLog.completed("store.get", "success", 1.0)
    finally:
        pkg_logger.removeHandler(handler)
        pkg_logger.setLevel(prev_level)
