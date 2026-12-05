# Responsibility: Send mode="config" NDJSON requests to the host-local configuration broker over Windows Named Pipes or POSIX Unix sockets.
# Public interface:
# `-- BrokerIpcTransport
#     +-- endpoint
#     +-- new(endpoint, timeout_ms, clock)
#     +-- resolve_endpoint(endpoint)
#     `-- send(request)
"""Platform IPC transport for the host-local configuration broker."""

from __future__ import annotations

import ctypes
import json
import socket
import sys
import time
from collections.abc import Callable, Mapping
from typing import Final

from nyssa_ai_result import Error, ErrorCategory, Result, fail_error, ok

from nyssa_ai_configuration.logging.configuration_log import ConfigurationLog

_DEFAULT_TIMEOUT_MS: Final[int] = 10000
_DEFAULT_WINDOWS_PIPE: Final[str] = "nyssa-config"
_DEFAULT_MACOS_SOCKET: Final[str] = "/var/run/nyssa-config/nyssa-config.sock"
_DEFAULT_LINUX_SOCKET: Final[str] = "/run/nyssa-config/nyssa-config.sock"
_WIN_PIPE_PREFIX: Final[str] = "\\\\.\\pipe\\"

_GENERIC_READ: Final[int] = 0x80000000
_GENERIC_WRITE: Final[int] = 0x40000000
_OPEN_EXISTING: Final[int] = 3
_ERR_FILE_NOT_FOUND: Final[int] = 2
_ERR_ACCESS_DENIED: Final[int] = 5
_ERR_BROKEN_PIPE: Final[int] = 109
_ERR_PIPE_BUSY: Final[int] = 231


def _init_win_kernel32() -> ctypes.WinDLL | None:
    if sys.platform != "win32":
        return None
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    specs: tuple[tuple[str, list[object], object], ...] = (
        ("CreateFileW", [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p], ctypes.c_void_p),
        ("WaitNamedPipeW", [wintypes.LPCWSTR, wintypes.DWORD], wintypes.BOOL),
        ("ReadFile", [ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p], wintypes.BOOL),
        ("WriteFile", [ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p], wintypes.BOOL),
        ("CloseHandle", [ctypes.c_void_p], wintypes.BOOL),
    )
    for fn_name, argtypes, restype in specs:
        fn = getattr(k32, fn_name)
        fn.argtypes = argtypes
        fn.restype = restype
    return k32


_WIN_K32: ctypes.WinDLL | None = _init_win_kernel32()


def _broker_unavailable(endpoint: str, detail: str) -> Error:
    return Error.from_messages(
        "The configuration broker is unavailable.",
        f"broker: could not reach configuration broker at '{endpoint}': {detail}",
        ErrorCategory.UNAVAILABLE,
    )


def _broker_forbidden(endpoint: str, detail: str) -> Error:
    return Error.from_messages(
        "Access to the configuration broker was denied.",
        f"broker: access denied for endpoint '{endpoint}': {detail}",
        ErrorCategory.FORBIDDEN,
    )


def _endpoint_invalid(endpoint: str) -> Error:
    return Error.from_messages(
        "The configuration broker endpoint is not valid.",
        f"broker: endpoint '{endpoint}' is not valid for the current platform",
        ErrorCategory.VALIDATION,
    )


def _parse_category(raw_category: object) -> ErrorCategory:
    if not isinstance(raw_category, str) or not raw_category.strip():
        return ErrorCategory.UNEXPECTED
    mapping = {
        "validation": ErrorCategory.VALIDATION,
        "notfound": ErrorCategory.NOT_FOUND,
        "forbidden": ErrorCategory.FORBIDDEN,
        "conflict": ErrorCategory.CONFLICT,
        "unavailable": ErrorCategory.UNAVAILABLE,
        "canceled": ErrorCategory.CANCELED,
        "cancelled": ErrorCategory.CANCELED,
        "indeterminate": ErrorCategory.INDETERMINATE,
    }
    return mapping.get(raw_category.strip().lower(), ErrorCategory.UNEXPECTED)


def _map_broker_error(error_obj: object, operation: str) -> tuple[Error, str | None]:
    err_dict = error_obj if isinstance(error_obj, dict) else {}
    category = _parse_category(err_dict.get("category"))
    raw_user = err_dict.get("userMessage")
    user_message = (
        raw_user
        if isinstance(raw_user, str) and raw_user.strip()
        else "The configuration broker rejected the request."
    )
    raw_tech = err_dict.get("technicalMessage")
    technical_message = (
        raw_tech
        if isinstance(raw_tech, str) and raw_tech.strip()
        else f"broker: operation '{operation}' failed with category {category}"
    )
    raw_handle = err_dict.get("recoveryHandle")
    handle = raw_handle if isinstance(raw_handle, str) and raw_handle.strip() else None
    return Error.from_messages(user_message, technical_message, category), handle


def _roundtrip_unix(endpoint: str, payload: bytes, timeout_ms: int) -> Result[str]:
    if not endpoint.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in endpoint):
        return fail_error(_endpoint_invalid(endpoint))
    af_unix = getattr(socket, "AF_UNIX", None)
    if af_unix is None:
        return fail_error(_broker_unavailable(endpoint, "AF_UNIX sockets are not supported on this platform"))

    connect_sec = min(max(timeout_ms / 1000.0, 0.1), 1.5)
    io_sec = max(timeout_ms / 1000.0, 0.1)
    sock = socket.socket(af_unix, socket.SOCK_STREAM)
    try:
        sock.settimeout(connect_sec)
        sock.connect(endpoint)
        sock.settimeout(io_sec)
        sock.sendall(payload)

        buf = bytearray()
        while b"\n" not in buf:
            chunk = sock.recv(4096)
            if not chunk:
                break
            buf.extend(chunk)
    except PermissionError as exc:
        return fail_error(_broker_forbidden(endpoint, f"{type(exc).__name__}: {exc}"))
    except (OSError, TimeoutError) as exc:
        return fail_error(_broker_unavailable(endpoint, f"{type(exc).__name__}: {exc}"))
    finally:
        try:
            sock.close()
        except OSError:
            pass

    if not buf:
        return fail_error(_broker_unavailable(endpoint, "broker connection closed before returning a response"))
    return _decode_line(bytes(buf[: buf.index(b"\n")]) if b"\n" in buf else bytes(buf))


def _decode_line(line: bytes) -> Result[str]:
    try:
        return ok(line.decode("utf-8"))
    except UnicodeDecodeError as exc:
        return fail_error(Error.from_exception(exc, "The configuration broker returned an invalid response.", ErrorCategory.UNEXPECTED))


def _connect_win_pipe(k32: ctypes.WinDLL, pipe_path: str, endpoint: str, connect_ms: int) -> Result[int]:
    if sys.platform != "win32":
        return fail_error(_broker_unavailable(endpoint, "Windows Named Pipe transport is unavailable"))
    invalid_handle = ctypes.c_void_p(-1).value
    start = time.monotonic()
    deadline = start + (connect_ms / 1000.0)
    missing_deadline = start + 0.05
    while True:
        handle = k32.CreateFileW(pipe_path, _GENERIC_READ | _GENERIC_WRITE, 0, None, _OPEN_EXISTING, 0, None)
        if handle and handle != invalid_handle:
            return ok(int(handle))
        err = int(ctypes.get_last_error())
        if err == _ERR_ACCESS_DENIED:
            return fail_error(_broker_forbidden(endpoint, f"Win32 error {err}"))
        now = time.monotonic()
        if err == _ERR_PIPE_BUSY and now < deadline:
            rem_ms = max(1, int((deadline - now) * 1000))
            if k32.WaitNamedPipeW(pipe_path, rem_ms):
                continue
            return fail_error(_broker_unavailable(endpoint, f"Win32 error {err} (pipe busy)"))
        if err == _ERR_FILE_NOT_FOUND and now < missing_deadline:
            time.sleep(0.01)
            continue
        return fail_error(_broker_unavailable(endpoint, f"Win32 error {err}"))


def _roundtrip_windows(endpoint: str, payload: bytes, timeout_ms: int) -> Result[str]:
    if sys.platform != "win32" or _WIN_K32 is None:
        return fail_error(_broker_unavailable(endpoint, "Windows Named Pipe transport is unavailable"))
    from ctypes import wintypes

    pipe_name = endpoint[len(_WIN_PIPE_PREFIX) :] if endpoint.lower().startswith(_WIN_PIPE_PREFIX) else endpoint
    if not pipe_name.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in pipe_name):
        return fail_error(_endpoint_invalid(endpoint))

    pipe_path = f"{_WIN_PIPE_PREFIX}{pipe_name}"
    connect_ms = min(max(timeout_ms, 100), 1500)
    conn_res = _connect_win_pipe(_WIN_K32, pipe_path, endpoint, connect_ms)
    if not conn_res.ok:
        return conn_res

    handle = conn_res.value
    recv_buf = bytearray()
    try:
        offset = 0
        total = len(payload)
        while offset < total:
            remaining = payload[offset:]
            write_buf = ctypes.create_string_buffer(remaining, len(remaining))
            written = wintypes.DWORD(0)
            if not _WIN_K32.WriteFile(handle, write_buf, len(remaining), ctypes.byref(written), None):
                err = int(ctypes.get_last_error())
                return fail_error(_broker_unavailable(endpoint, f"WriteFile failed with Win32 error {err}"))
            if written.value == 0:
                return fail_error(_broker_unavailable(endpoint, "WriteFile wrote 0 bytes"))
            offset += int(written.value)

        read_chunk = ctypes.create_string_buffer(4096)
        while b"\n" not in recv_buf:
            read_bytes = wintypes.DWORD(0)
            if not _WIN_K32.ReadFile(handle, read_chunk, 4096, ctypes.byref(read_bytes), None):
                err = int(ctypes.get_last_error())
                if err == _ERR_BROKEN_PIPE and b"\n" in recv_buf:
                    break
                if err == _ERR_BROKEN_PIPE and not recv_buf:
                    return fail_error(
                        _broker_unavailable(endpoint, "broker connection closed before returning a response")
                    )
                return fail_error(_broker_unavailable(endpoint, f"ReadFile failed with Win32 error {err}"))
            if read_bytes.value == 0:
                break
            recv_buf.extend(read_chunk.raw[: int(read_bytes.value)])
    finally:
        _WIN_K32.CloseHandle(handle)

    if not recv_buf:
        return fail_error(_broker_unavailable(endpoint, "broker connection closed before returning a response"))
    return _decode_line(bytes(recv_buf[: recv_buf.index(b"\n")]) if b"\n" in recv_buf else bytes(recv_buf))


class BrokerIpcTransport:
    """Executes NDJSON request/response round-trips against the host-local configuration broker."""

    def __init__(
        self,
        endpoint: str | None = None,
        timeout_ms: int | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """Initialize transport targeting the configured or platform-default broker endpoint."""
        self._endpoint = self.resolve_endpoint(endpoint)
        self._timeout_ms = timeout_ms if timeout_ms is not None and timeout_ms > 0 else _DEFAULT_TIMEOUT_MS
        self._clock = clock

    @property
    def endpoint(self) -> str:
        """Return the resolved pipe name or Unix socket path."""
        return self._endpoint

    @staticmethod
    def resolve_endpoint(endpoint: str | None) -> str:
        """Resolve an explicit manifest broker endpoint or return the platform default."""
        if endpoint is not None and endpoint.strip():
            return endpoint
        if sys.platform == "win32":
            return _DEFAULT_WINDOWS_PIPE
        return _DEFAULT_MACOS_SOCKET if sys.platform == "darwin" else _DEFAULT_LINUX_SOCKET

    def send(self, request: Mapping[str, object]) -> tuple[Result[dict[str, object]], str | None]:
        """Send one NDJSON broker request, failing closed with Unavailable when unreachable."""
        started = self._clock()
        operation = str(request.get("operation") or "")
        payload = (json.dumps(dict(request), separators=(",", ":")) + "\n").encode("utf-8")

        raw_res = (
            _roundtrip_windows(self._endpoint, payload, self._timeout_ms)
            if sys.platform == "win32"
            else _roundtrip_unix(self._endpoint, payload, self._timeout_ms)
        )
        elapsed_ms = (self._clock() - started) * 1000.0
        if not raw_res.ok:
            ConfigurationLog.completed(
                f"broker.{operation}", "failure", elapsed_ms, raw_res.category.lower(), "broker", 1
            )
            return raw_res, None

        try:
            parsed: object = json.loads(raw_res.value)
        except (json.JSONDecodeError, ValueError, TypeError) as exc:
            err = Error.from_exception(exc, "The configuration broker returned an invalid response.", ErrorCategory.UNEXPECTED)
            ConfigurationLog.completed(f"broker.{operation}", "failure", elapsed_ms, "unexpected", "broker", 1)
            return fail_error(err), None

        if not isinstance(parsed, dict):
            err = Error.from_messages(
                "The configuration broker returned an empty response.",
                f"broker: non-object JSON response from '{self._endpoint}' for operation '{operation}'",
                ErrorCategory.UNEXPECTED,
            )
            ConfigurationLog.completed(f"broker.{operation}", "failure", elapsed_ms, "unexpected", "broker", 1)
            return fail_error(err), None

        if parsed.get("ok") is not True:
            mapped_err, rec_handle = _map_broker_error(parsed.get("error"), operation)
            ConfigurationLog.completed(
                f"broker.{operation}", "rejected", elapsed_ms, mapped_err.category.lower(), "broker", 1
            )
            return fail_error(mapped_err), rec_handle

        rec_obj = parsed.get("recovery")
        move_obj = parsed.get("move")
        raw_rec = (
            rec_obj.get("recoveryHandle")
            if isinstance(rec_obj, dict)
            else (move_obj.get("recoveryHandle") if isinstance(move_obj, dict) else None)
        )
        rec_handle = raw_rec if isinstance(raw_rec, str) and raw_rec.strip() else None
        ConfigurationLog.completed(f"broker.{operation}", "success", elapsed_ms, "none", "broker", 1)
        return ok(parsed), rec_handle
