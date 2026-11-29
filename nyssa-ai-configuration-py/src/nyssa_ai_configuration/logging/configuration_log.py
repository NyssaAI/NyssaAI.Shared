# Responsibility: Serialize allowlisted configuration operational outcomes to Python stdlib logging with sink-failure containment.
# Public interface:
# `-- ConfigurationLog
#     +-- completed(operation, outcome, elapsed_ms, code, dependency, attempts, correlation_id)
#     +-- debug(operation, step, elapsed_ms, dependency, correlation_id)
#     `-- degraded(operation, code, elapsed_ms, dependency, attempts, correlation_id)
"""Bounded operational logger implementation backed by Python stdlib logging with sink-failure containment."""

from datetime import UTC, datetime
import logging
import re
from typing import Final

from nyssa_ai_configuration.logging.types import (
    ConfigurationLogLevel,
    ConfigurationLogOutcome,
)

_SAFE_TOKEN: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_STDLIB_LOGGER: Final[logging.Logger] = logging.getLogger("nyssa_ai_configuration")


class ConfigurationLog:
    """ConfigurationLog emits allowlisted configuration operational outcomes to stdlib logging and contains sink failures."""

    @staticmethod
    def completed(
        operation: str,
        outcome: ConfigurationLogOutcome,
        elapsed_ms: float,
        code: str = "none",
        dependency: str = "local",
        attempts: int = 1,
        correlation_id: str = "default",
    ) -> None:
        """Emit one terminal outcome record without raw inputs or secret payloads."""
        level: ConfigurationLogLevel = "error" if outcome == "failure" else "info"
        ConfigurationLog._write(
            event=f"{operation}.completed",
            level=level,
            operation=operation,
            outcome=outcome,
            elapsed_ms=elapsed_ms,
            code=code,
            dependency=dependency,
            attempts=attempts,
            correlation_id=correlation_id,
        )

    @staticmethod
    def degraded(
        operation: str,
        code: str,
        elapsed_ms: float,
        dependency: str = "local",
        attempts: int = 1,
        correlation_id: str = "default",
    ) -> None:
        """Emit a warning when lock contention, retries, or fallback degradation occurs."""
        ConfigurationLog._write(
            event=f"{operation}.degraded",
            level="warn",
            operation=operation,
            outcome="degraded",
            elapsed_ms=elapsed_ms,
            code=code,
            dependency=dependency,
            attempts=attempts,
            correlation_id=correlation_id,
        )

    @staticmethod
    def debug(
        operation: str,
        step: str,
        elapsed_ms: float = 0.0,
        dependency: str = "local",
        correlation_id: str = "default",
    ) -> None:
        """Emit debug step telemetry when Python debug logging is enabled."""
        if not _STDLIB_LOGGER.isEnabledFor(logging.DEBUG):
            return
        ConfigurationLog._write(
            event=f"{operation}.debug",
            level="debug",
            operation=operation,
            outcome="success",
            elapsed_ms=elapsed_ms,
            code=step,
            dependency=dependency,
            attempts=1,
            correlation_id=correlation_id,
        )

    @staticmethod
    def _write(
        event: str,
        level: ConfigurationLogLevel,
        operation: str,
        outcome: ConfigurationLogOutcome,
        elapsed_ms: float,
        code: str,
        dependency: str,
        attempts: int,
        correlation_id: str,
    ) -> None:
        if (
            not _SAFE_TOKEN.match(operation)
            or not _SAFE_TOKEN.match(code)
            or not _SAFE_TOKEN.match(dependency)
            or not _SAFE_TOKEN.match(correlation_id)
            or attempts < 1
        ):
            return

        bounded_elapsed = round(max(0.0, elapsed_ms), 3)
        record_fields: dict[str, str | int | float] = {
            "timestamp": datetime.now(UTC).isoformat(),
            "level": level,
            "event": event,
            "service": "nyssa-ai-configuration",
            "version": "0.10.0",
            "correlation_id": correlation_id,
            "operation": operation,
            "outcome": outcome,
            "elapsed_ms": bounded_elapsed,
            "dependency": dependency,
            "attempts": attempts,
            "code": code,
        }

        try:
            py_level = (
                logging.ERROR
                if level == "error"
                else logging.WARNING
                if level == "warn"
                else logging.DEBUG
                if level == "debug"
                else logging.INFO
            )
            if _STDLIB_LOGGER.isEnabledFor(py_level):
                _STDLIB_LOGGER.log(
                    py_level,
                    "Configuration {operation} {outcome} ({code})",
                    extra=record_fields,
                )
        except Exception:
            pass
