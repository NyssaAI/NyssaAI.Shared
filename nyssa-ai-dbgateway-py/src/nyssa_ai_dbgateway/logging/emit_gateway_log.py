# Responsibility: Emit structured database gateway diagnostics to Python stdlib logging and redact connection strings.
# Public interface:
# +-- PASSWORD_KEY_REGEX
# +-- PASSWORD_URI_REGEX
# +-- emit_gateway_log(level, operation, details, error)
# `-- redact_connection_string(connection_string)
"""Standard library logging bridge and credentials redaction helper."""

import logging
import re
from typing import Mapping

PASSWORD_KEY_REGEX = re.compile(
    r"(?i)(password|pwd|user id|uid|secret)\s*=\s*([^;]+)"
)
PASSWORD_URI_REGEX = re.compile(
    r"(?i)(postgres(?:ql)?://[^:]+:)([^@]+)(@)"
)

_STDLIB_LOGGER = logging.getLogger("nyssa_ai_dbgateway")


def redact_connection_string(connection_string: str) -> str:
    """Redact secret/password values from connection strings or URIs."""
    if not connection_string:
        return ""
    result = PASSWORD_KEY_REGEX.sub(r"\1=***", connection_string)
    return PASSWORD_URI_REGEX.sub(r"\1***\3", result)


def emit_gateway_log(
    level: str,
    operation: str,
    details: Mapping[str, object],
    error: BaseException | None = None,
) -> None:
    """Emit structured database gateway diagnostics to standard Python logging."""
    try:
        extra: dict[str, object] = {"operation": operation, **details}
        if error is not None:
            extra["error_type"] = type(error).__name__
            extra["error_message"] = redact_connection_string(str(error))

        if level == "info":
            if _STDLIB_LOGGER.isEnabledFor(logging.INFO):
                _STDLIB_LOGGER.info(
                    "Database operation {operation} ({outcome})",
                    extra=extra,
                )
        elif level == "error":
            if _STDLIB_LOGGER.isEnabledFor(logging.ERROR):
                _STDLIB_LOGGER.error(
                    "Database operation {operation} failed: {error_message}",
                    extra=extra,
                )
        else:
            if _STDLIB_LOGGER.isEnabledFor(logging.DEBUG):
                _STDLIB_LOGGER.debug(
                    "Database operation {operation} ({outcome})",
                    extra=extra,
                )
    except Exception:  # noqa: BLE001 - PY-LOG sink failure containment
        pass
