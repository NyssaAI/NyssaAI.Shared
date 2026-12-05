# Responsibility: Parse, validate, and normalize PostgreSQL and PGLite wire connection strings.
# Public interface:
# `-- normalize_postgres_connection_string(connection_string, default_loopback_ssl_disable)
"""PostgreSQL and PGLite connection string parser and normalizer."""

import ipaddress
import re
from urllib.parse import unquote, urlsplit
import psycopg
import psycopg.conninfo

_EMBEDDED_PORT_RE = re.compile(r"^\d+$")

_NPGSQL_KEY_MAP: dict[str, str] = {
    "host": "host",
    "server": "host",
    "data source": "host",
    "port": "port",
    "database": "dbname",
    "dbname": "dbname",
    "initial catalog": "dbname",
    "username": "user",
    "user": "user",
    "user id": "user",
    "uid": "user",
    "password": "password",
    "pwd": "password",
    "ssl mode": "sslmode",
    "sslmode": "sslmode",
    "timeout": "connect_timeout",
    "connect_timeout": "connect_timeout",
    "connection timeout": "connect_timeout",
    "application name": "application_name",
    "application_name": "application_name",
}

_POOL_KEYS = frozenset({"pooling", "enlist", "trust server certificate"})


def normalize_postgres_connection_string(
    connection_string: str,
    *,
    default_loopback_ssl_disable: bool = False,
) -> str:
    """Validate and normalize URI, libpq, or semicolon-delimited PostgreSQL connection strings."""
    trimmed = connection_string.strip()
    if not trimmed:
        raise ValueError("PostgreSQL connection string cannot be empty.")

    if "://" in trimmed:
        info = _parse_postgres_uri(trimmed)
    elif ";" in trimmed or _looks_like_npgsql_key_value(trimmed):
        info = _parse_semicolon_connection_string(trimmed)
    else:
        info = _parse_libpq_connection_string(trimmed)

    _validate_conninfo(info)

    if default_loopback_ssl_disable and "sslmode" not in info and _is_loopback_or_unix_socket_host(info["host"]):
        info["sslmode"] = "disable"

    try:
        return psycopg.conninfo.make_conninfo(**info)
    except psycopg.Error as exc:
        raise ValueError("PostgreSQL connection settings are invalid.") from exc


def _looks_like_npgsql_key_value(text: str) -> bool:
    if "=" not in text:
        return False
    first_key = text.split("=", 1)[0].strip()
    return any(ch.isupper() for ch in first_key)


def _parse_postgres_uri(uri_text: str) -> dict[str, str]:
    lower = uri_text.lower()
    if not lower.startswith(("postgres://", "postgresql://")):
        raise ValueError("PostgreSQL connection URI must use postgres:// or postgresql://.")

    try:
        parsed = urlsplit(uri_text)
        port = parsed.port
    except ValueError as exc:
        raise ValueError("PostgreSQL connection URI is invalid.") from exc

    if port is not None and port <= 0:
        raise ValueError("PostgreSQL connection URI port must be positive.")

    path = unquote(parsed.path.lstrip("/"))
    if "/" in path:
        raise ValueError("PostgreSQL connection URI contains an invalid database path.")

    if parsed.query:
        for segment in parsed.query.split("&"):
            if not segment:
                continue
            if "=" not in segment:
                raise ValueError("PostgreSQL connection URI contains a malformed query parameter.")
            key, val = segment.split("=", 1)
            if not key.strip():
                raise ValueError("PostgreSQL connection URI contains an empty query key.")
            decoded_key = unquote(key.replace("+", " ")).lower()
            decoded_val = unquote(val.replace("+", " "))
            if decoded_key == "port":
                _parse_positive_port(decoded_val)
            elif decoded_key == "connect_timeout":
                _parse_non_negative_int(decoded_val, "connect_timeout")

    try:
        raw_info = psycopg.conninfo.conninfo_to_dict(uri_text)
    except psycopg.Error as exc:
        raise ValueError("PostgreSQL connection URI is invalid.") from exc

    return {str(k): str(v) for k, v in raw_info.items() if v is not None}


def _parse_libpq_connection_string(conn_str: str) -> dict[str, str]:
    try:
        raw_info = psycopg.conninfo.conninfo_to_dict(conn_str)
    except psycopg.Error as exc:
        raise ValueError("PostgreSQL connection settings are invalid.") from exc
    return {str(k): str(v) for k, v in raw_info.items() if v is not None}


def _parse_semicolon_connection_string(conn_str: str) -> dict[str, str]:
    info: dict[str, str] = {}
    min_pool: int | None = None
    max_pool: int | None = None

    for part in _split_semicolon_pairs(conn_str):
        if "=" not in part:
            raise ValueError("PostgreSQL connection settings are invalid.")
        raw_key, raw_val = part.split("=", 1)
        key = raw_key.strip().lower()
        val = _unquote_value(raw_val.strip())
        if not key:
            raise ValueError("PostgreSQL connection settings are invalid.")

        if key in ("minimum pool size", "minpoolsize", "min pool size"):
            min_pool = _parse_non_negative_int(val, key)
            continue
        if key in ("maximum pool size", "maxpoolsize", "max pool size"):
            max_pool = _parse_non_negative_int(val, key)
            continue
        if key in _POOL_KEYS:
            continue

        mapped = _NPGSQL_KEY_MAP.get(key)
        if mapped is None:
            raise ValueError(f"Unsupported PostgreSQL connection setting '{raw_key.strip()}'.")
        if mapped == "sslmode":
            val = _normalize_ssl_mode(val)
        elif mapped == "port":
            _parse_positive_port(val)
        elif mapped == "connect_timeout":
            _parse_non_negative_int(val, key)
        info[mapped] = val

    if min_pool is not None and max_pool is not None and min_pool > max_pool:
        raise ValueError("Minimum pool size cannot exceed maximum pool size.")

    return info


def _split_semicolon_pairs(conn_str: str) -> list[str]:
    parts: list[str] = []
    current: list[str] = []
    quote_char: str | None = None
    for ch in conn_str:
        if quote_char is not None:
            current.append(ch)
            if ch == quote_char:
                quote_char = None
        elif ch in ("'", '"'):
            quote_char = ch
            current.append(ch)
        elif ch == ";":
            segment = "".join(current).strip()
            if segment:
                parts.append(segment)
            current.clear()
        else:
            current.append(ch)
    if quote_char is not None:
        raise ValueError("Unterminated quote in connection string.")
    tail = "".join(current).strip()
    if tail:
        parts.append(tail)
    return parts


def _unquote_value(val: str) -> str:
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
        return val[1:-1]
    return val


def _normalize_ssl_mode(value: str) -> str:
    lower = value.strip().lower()
    if lower in ("verifyca", "verify-ca"):
        return "verify-ca"
    if lower in ("verifyfull", "verify-full"):
        return "verify-full"
    return lower


def _parse_positive_port(value: str) -> int:
    try:
        port = int(value)
    except ValueError as exc:
        raise ValueError("PostgreSQL port must be an integer.") from exc
    if port <= 0 or port > 65535:
        raise ValueError("PostgreSQL port must be between 1 and 65535.")
    return port


def _parse_non_negative_int(value: str, key: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise ValueError(f"PostgreSQL setting '{key}' must be an integer.") from exc
    if parsed < 0:
        raise ValueError(f"PostgreSQL setting '{key}' cannot be negative.")
    return parsed


def _validate_conninfo(info: dict[str, str]) -> None:
    host = info.get("host", "")
    if not host.strip():
        raise ValueError("PostgreSQL connection settings require a non-empty host.")
    if not _has_valid_embedded_ports(host):
        raise ValueError("PostgreSQL host contains an invalid embedded port.")
    if "port" in info and info["port"] != "":
        _parse_positive_port(info["port"])


def _has_valid_embedded_ports(host: str) -> bool:
    for entry in host.split(","):
        trimmed = entry.strip()
        if not trimmed:
            return False
        if _is_unix_socket_or_rooted(trimmed):
            continue
        _, port_part = _split_embedded_port(trimmed)
        if port_part is not None:
            if not _EMBEDDED_PORT_RE.match(port_part):
                return False
            port = int(port_part)
            if port <= 0 or port > 65535:
                return False
    return True


def _is_loopback_or_unix_socket_host(host: str) -> bool:
    if not host.strip():
        return False
    for entry in host.split(","):
        trimmed = entry.strip()
        if not trimmed:
            return False
        if _is_unix_socket_or_rooted(trimmed):
            continue
        host_only, _ = _split_embedded_port(trimmed)
        host_only = host_only.strip("[]")
        if host_only.lower() == "localhost":
            continue
        try:
            addr = ipaddress.ip_address(host_only)
        except ValueError:
            return False
        if not addr.is_loopback:
            return False
    return True


def _is_unix_socket_or_rooted(entry: str) -> bool:
    return entry.startswith(("/", "\\", "@"))


def _split_embedded_port(host: str) -> tuple[str, str | None]:
    sep = host.rfind(":")
    if sep < 0:
        return host, None
    prev_colon = host[:sep].rfind(":")
    closing_bracket = host.rfind("]")
    has_port = prev_colon < 0 or (sep > closing_bracket and prev_colon < closing_bracket)
    if not has_port:
        return host, None
    return host[:sep], host[sep + 1 :]
