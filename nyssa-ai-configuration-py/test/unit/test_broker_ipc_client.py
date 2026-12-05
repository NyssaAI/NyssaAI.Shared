"""Unit tests for the mode='config' NDJSON broker IPC client over Windows Named Pipes and POSIX Unix sockets."""

from __future__ import annotations

import ctypes
import json
import queue
import socket
import sys
import tempfile
import threading
import uuid
from collections.abc import Callable
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from typing import Self

from nyssa_ai_configuration import (
    BootstrapOptions,
    ConfigurationClient,
    ConfigurationEntryMetadata,
    ConfigurationRecoveryHandle,
    Error,
    ProtectedFileSystem,
    Result,
    fail,
)


@dataclass(frozen=True, slots=True)
class BrokerMailEndpoint:
    """Sample typed endpoint DTO used for broker IPC JSON serialization tests."""

    host: str
    port: int


@dataclass(frozen=True, slots=True)
class BrokerMailPatch:
    """Sample partial patch DTO used for broker IPC merge_settings tests."""

    port: int


class _FailingKeyring:
    """Keyring sentinel verifying broker mode never accesses the local OS credential store."""

    def __init__(self) -> None:
        self.called = False

    def get_key(self, service: str, account: str) -> Result[bytes | None]:
        del service, account
        self.called = True
        return fail("broker mode must not touch keyring", "Unavailable")

    def set_key(self, service: str, account: str, secret: bytes) -> Result[None]:
        del service, account, secret
        self.called = True
        return fail("broker mode must not touch keyring", "Unavailable")

    def delete_key(self, service: str, account: str) -> Result[None]:
        del service, account
        self.called = True
        return fail("broker mode must not touch keyring", "Unavailable")


if sys.platform == "win32":

    class _Overlapped(ctypes.Structure):
        _fields_ = [
            ("Internal", ctypes.c_size_t),
            ("InternalHigh", ctypes.c_size_t),
            ("Offset", wintypes.DWORD),
            ("OffsetHigh", wintypes.DWORD),
            ("hEvent", ctypes.c_void_p),
        ]

    _K32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _K32.CreateNamedPipeW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
    ]
    _K32.CreateNamedPipeW.restype = ctypes.c_void_p
    _K32.CreateEventW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR]
    _K32.CreateEventW.restype = ctypes.c_void_p
    _K32.SetEvent.argtypes = [ctypes.c_void_p]
    _K32.SetEvent.restype = wintypes.BOOL
    _K32.ResetEvent.argtypes = [ctypes.c_void_p]
    _K32.ResetEvent.restype = wintypes.BOOL
    _K32.ConnectNamedPipe.argtypes = [ctypes.c_void_p, ctypes.POINTER(_Overlapped)]
    _K32.ConnectNamedPipe.restype = wintypes.BOOL
    _K32.GetOverlappedResult.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(_Overlapped),
        ctypes.POINTER(wintypes.DWORD),
        wintypes.BOOL,
    ]
    _K32.GetOverlappedResult.restype = wintypes.BOOL
    _K32.WaitForMultipleObjects.argtypes = [
        wintypes.DWORD,
        ctypes.POINTER(ctypes.c_void_p),
        wintypes.BOOL,
        wintypes.DWORD,
    ]
    _K32.WaitForMultipleObjects.restype = wintypes.DWORD
    _K32.CancelIoEx.argtypes = [ctypes.c_void_p, ctypes.POINTER(_Overlapped)]
    _K32.CancelIoEx.restype = wintypes.BOOL
    _K32.ReadFile.argtypes = [
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(_Overlapped),
    ]
    _K32.ReadFile.restype = wintypes.BOOL
    _K32.WriteFile.argtypes = [
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(_Overlapped),
    ]
    _K32.WriteFile.restype = wintypes.BOOL
    _K32.DisconnectNamedPipe.argtypes = [ctypes.c_void_p]
    _K32.DisconnectNamedPipe.restype = wintypes.BOOL
    _K32.CloseHandle.argtypes = [ctypes.c_void_p]
    _K32.CloseHandle.restype = wintypes.BOOL


class _MockBrokerServer:
    """Real local Windows Named Pipe or POSIX Unix Domain Socket NDJSON mock broker server."""

    def __init__(self, endpoint: str, handler: Callable[[dict[str, object]], str]) -> None:
        self.endpoint = endpoint
        self._handler = handler
        self._stop = threading.Event()
        self._ready = threading.Event()
        self._workers: list[threading.Thread] = []
        self._workers_lock = threading.Lock()
        self._unix_sock: socket.socket | None = None
        self._win_stop_event: int | None = None

        if sys.platform == "win32":
            stop_ev = _K32.CreateEventW(None, True, False, None)
            if not stop_ev:
                raise OSError(f"CreateEventW failed: {ctypes.get_last_error()}")
            self._win_stop_event = int(stop_ev)
            self._accept_thread = threading.Thread(target=self._accept_windows, daemon=True)
        else:
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            sock.bind(endpoint)
            sock.listen(16)
            sock.settimeout(0.2)
            self._unix_sock = sock
            self._accept_thread = threading.Thread(target=self._accept_unix, daemon=True)

        self._accept_thread.start()
        if not self._ready.wait(timeout=5.0):
            raise TimeoutError(f"MockBrokerServer failed to become ready on '{endpoint}'")

    @classmethod
    def start(cls, handler: Callable[[dict[str, object]], str]) -> _MockBrokerServer:
        endpoint = (
            f"nyssa-config-test-{uuid.uuid4().hex}"
            if sys.platform == "win32"
            else str(Path(tempfile.gettempdir()) / f"nc-{uuid.uuid4().hex[:12]}.sock")
        )
        return cls(endpoint, handler)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, exc_type: object, exc_val: object, exc_tb: object) -> None:
        del exc_type, exc_val, exc_tb
        self.close()

    def close(self) -> None:
        self._stop.set()
        if sys.platform == "win32":
            if self._win_stop_event is not None:
                _K32.SetEvent(self._win_stop_event)
            self._accept_thread.join(timeout=3.0)
            if self._win_stop_event is not None:
                _K32.CloseHandle(self._win_stop_event)
                self._win_stop_event = None
        else:
            if self._unix_sock is not None:
                try:
                    self._unix_sock.close()
                except OSError:
                    pass
            self._accept_thread.join(timeout=3.0)
            ep_path = Path(self.endpoint)
            if ep_path.exists():
                try:
                    ep_path.unlink()
                except OSError:
                    pass

        with self._workers_lock:
            workers = list(self._workers)
        for worker in workers:
            worker.join(timeout=3.0)

    def _track_worker(self, worker: threading.Thread) -> None:
        with self._workers_lock:
            self._workers.append(worker)
        worker.start()

    def _accept_unix(self) -> None:
        assert self._unix_sock is not None
        self._ready.set()
        while not self._stop.is_set():
            try:
                conn, _ = self._unix_sock.accept()
            except TimeoutError:
                continue
            except OSError:
                break
            worker = threading.Thread(target=self._handle_unix_conn, args=(conn,), daemon=True)
            self._track_worker(worker)

    def _handle_unix_conn(self, conn: socket.socket) -> None:
        try:
            reader = conn.makefile("r", encoding="utf-8", newline="\n")
            with reader:
                while not self._stop.is_set():
                    line = reader.readline()
                    if not line:
                        break
                    req_obj: object = json.loads(line)
                    assert isinstance(req_obj, dict)
                    response_json = self._handler(req_obj)
                    conn.sendall((response_json + "\n").encode("utf-8"))
        except OSError:
            pass
        finally:
            try:
                conn.close()
            except OSError:
                pass

    def _create_win_pipe_instance(self) -> int:
        pipe_path = rf"\\.\pipe\{self.endpoint}"
        invalid_handle = ctypes.c_void_p(-1).value
        handle = _K32.CreateNamedPipeW(
            pipe_path,
            0x00000003 | 0x40000000,  # PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED
            0x00000000,  # PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT
            255,  # PIPE_UNLIMITED_INSTANCES
            65536,
            65536,
            0,
            None,
        )
        if not handle or handle == invalid_handle:
            raise OSError(f"CreateNamedPipeW failed for '{pipe_path}': {ctypes.get_last_error()}")
        return int(handle)

    def _accept_windows(self) -> None:
        assert self._win_stop_event is not None
        stop_ev = self._win_stop_event
        conn_ev = _K32.CreateEventW(None, True, False, None)
        if not conn_ev:
            self._ready.set()
            return
        pending: int | None = self._create_win_pipe_instance()
        self._ready.set()
        try:
            while not self._stop.is_set() and pending is not None:
                _K32.ResetEvent(conn_ev)
                ov = _Overlapped(hEvent=conn_ev)
                ok_conn = _K32.ConnectNamedPipe(pending, ctypes.byref(ov))
                connected = False
                if ok_conn:
                    connected = True
                else:
                    err = ctypes.get_last_error()
                    if err == 535:  # ERROR_PIPE_CONNECTED
                        connected = True
                    elif err == 997:  # ERROR_IO_PENDING
                        wait_handles = (ctypes.c_void_p * 2)(stop_ev, conn_ev)
                        wait_res = _K32.WaitForMultipleObjects(2, wait_handles, False, 0xFFFFFFFF)
                        if wait_res != 1:
                            _K32.CancelIoEx(pending, ctypes.byref(ov))
                            _K32.CloseHandle(pending)
                            pending = None
                            break
                        transferred = wintypes.DWORD(0)
                        if _K32.GetOverlappedResult(pending, ctypes.byref(ov), ctypes.byref(transferred), False):
                            connected = True
                    else:
                        break

                if connected:
                    active_handle = pending
                    pending = None if self._stop.is_set() else self._create_win_pipe_instance()
                    worker = threading.Thread(
                        target=self._handle_windows_conn,
                        args=(active_handle, stop_ev),
                        daemon=True,
                    )
                    self._track_worker(worker)
        finally:
            if pending is not None:
                _K32.CloseHandle(pending)
            _K32.CloseHandle(conn_ev)

    def _handle_windows_conn(self, handle: int, stop_ev: int) -> None:
        io_ev = _K32.CreateEventW(None, True, False, None)
        if not io_ev:
            _K32.DisconnectNamedPipe(handle)
            _K32.CloseHandle(handle)
            return
        try:
            buf = bytearray()
            chunk = ctypes.create_string_buffer(4096)
            while not self._stop.is_set():
                _K32.ResetEvent(io_ev)
                read_ov = _Overlapped(hEvent=io_ev)
                read_bytes = wintypes.DWORD(0)
                ok_read = _K32.ReadFile(handle, chunk, 4096, ctypes.byref(read_bytes), ctypes.byref(read_ov))
                if not ok_read:
                    err = ctypes.get_last_error()
                    if err == 997:
                        wait_handles = (ctypes.c_void_p * 2)(stop_ev, io_ev)
                        wait_res = _K32.WaitForMultipleObjects(2, wait_handles, False, 0xFFFFFFFF)
                        if wait_res != 1:
                            _K32.CancelIoEx(handle, ctypes.byref(read_ov))
                            break
                        if not _K32.GetOverlappedResult(handle, ctypes.byref(read_ov), ctypes.byref(read_bytes), False):
                            break
                    else:
                        break
                if read_bytes.value == 0:
                    break
                buf.extend(chunk.raw[: read_bytes.value])
                while b"\n" in buf:
                    nl_idx = buf.index(b"\n")
                    line = bytes(buf[:nl_idx]).decode("utf-8")
                    del buf[: nl_idx + 1]
                    req_obj: object = json.loads(line)
                    assert isinstance(req_obj, dict)
                    resp_bytes = (self._handler(req_obj) + "\n").encode("utf-8")
                    if not self._write_all_win(handle, stop_ev, int(io_ev), resp_bytes):
                        return
        finally:
            _K32.CloseHandle(io_ev)
            _K32.DisconnectNamedPipe(handle)
            _K32.CloseHandle(handle)

    @staticmethod
    def _write_all_win(handle: int, stop_ev: int, io_ev: int, payload: bytes) -> bool:
        write_buf = ctypes.create_string_buffer(payload, len(payload))
        _K32.ResetEvent(io_ev)
        write_ov = _Overlapped(hEvent=io_ev)
        written = wintypes.DWORD(0)
        ok_write = _K32.WriteFile(
            handle,
            write_buf,
            len(payload),
            ctypes.byref(written),
            ctypes.byref(write_ov),
        )
        if ok_write:
            return True
        err = ctypes.get_last_error()
        if err != 997:
            return False
        wait_handles = (ctypes.c_void_p * 2)(stop_ev, io_ev)
        wait_res = _K32.WaitForMultipleObjects(2, wait_handles, False, 0xFFFFFFFF)
        if wait_res != 1:
            _K32.CancelIoEx(handle, ctypes.byref(write_ov))
            return False
        return bool(_K32.GetOverlappedResult(handle, ctypes.byref(write_ov), ctypes.byref(written), False))


def _write_broker_manifest(manifest_path: Path, application_name: str, endpoint: str) -> None:
    assert ProtectedFileSystem.create_directory(manifest_path.parent).ok
    payload = {
        "version": 1,
        "broker": {
            "isEnabled": True,
            "endpoint": endpoint,
        },
        "applications": {
            application_name: {
                "useBroker": True,
            },
        },
    }
    assert ProtectedFileSystem.create_file(manifest_path, json.dumps(payload)).ok


def _unwrap_json_value(raw_value: object) -> object:
    return json.loads(raw_value) if isinstance(raw_value, str) else raw_value


def test_broker_ipc_client_executes_all_config_operations_over_local_pipe_or_socket(tmp_path: Path) -> None:
    """All mode='config' operations execute over Named Pipe / Unix Domain Socket without creating local dirs or using keyring."""
    recorded_queue: queue.Queue[dict[str, object]] = queue.Queue()

    def handle_request(request: dict[str, object]) -> str:
        recorded_queue.put(request)
        assert request.get("mode") == "config"
        assert request.get("application") == "broker-app"

        op = request.get("operation")
        key = request.get("key")
        if op == "list":
            return '{"ok":true,"keys":["apiKey","host"]}'
        if op == "listMetadata":
            return (
                '{"ok":true,"metadata":['
                '{"key":"apiKey","provider":"aesLocal","isSecret":true,"reauthRequired":false},'
                '{"key":"host","provider":"plaintext","isSecret":false,"reauthRequired":false}'
                "]}"
            )
        if op == "get" and key == "host":
            return '{"ok":true,"value":"smtp.broker.test"}'
        if op == "get" and key == "endpoint":
            return '{"ok":true,"value":"{\\"host\\":\\"smtp.keyed.test\\",\\"port\\":465}"}'
        if op == "getNamespace":
            return '{"ok":true,"value":"{\\"host\\":\\"smtp.ns.test\\",\\"port\\":587}"}'
        if op in ("set", "setNamespace", "mergeNamespace"):
            return '{"ok":true}'
        if op == "remove":
            rem_remains = key == "apiKey"
            return json.dumps({"ok": True, "removal": {"remoteValueRemains": rem_remains}})
        if op == "move":
            provider = request.get("provider")
            source_withdrawn = not isinstance(provider, str) or provider == ""
            return json.dumps({"ok": True, "move": {"sourceWithdrawn": source_withdrawn}})
        if op == "recover":
            return '{"ok":true,"recovery":{"status":"completed"}}'
        return '{"ok":false,"error":{"category":"Validation","userMessage":"Unsupported.","technicalMessage":"unexpected operation"}}'

    failing_keyring = _FailingKeyring()
    unused_local_dir = tmp_path / "never-created-local-dir"
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"

    with _MockBrokerServer.start(handle_request) as server:
        _write_broker_manifest(manifest_path, "broker-app", server.endpoint)

        created = ConfigurationClient.create(
            BootstrapOptions(
                application_name="broker-app",
                configuration_directory=str(unused_local_dir),
                manifest_path=str(manifest_path),
            ),
            keyring=failing_keyring,
        )
        assert created.ok, created.message
        config = created.value

        # 1. list
        keys_res = config.list("mail")
        assert keys_res.ok, keys_res.message
        assert keys_res.value == ["apiKey", "host"]

        # 2. list_entry_metadata
        meta_res = config.list_entry_metadata("mail")
        assert meta_res.ok, meta_res.message
        assert meta_res.value == [
            ConfigurationEntryMetadata(key="apiKey", provider="aesLocal", is_secret=True, reauth_required=False),
            ConfigurationEntryMetadata(key="host", provider="plaintext", is_secret=False, reauth_required=False),
        ]

        # 3. get
        get_res = config.get("mail", "host")
        assert get_res.ok, get_res.message
        assert get_res.value == "smtp.broker.test"

        # 4. get_namespace (dataclass & dict)
        ns_dto_res = config.get_namespace("mail", BrokerMailEndpoint)
        assert ns_dto_res.ok, ns_dto_res.message
        assert ns_dto_res.value == BrokerMailEndpoint(host="smtp.ns.test", port=587)

        ns_dict_res = config.get_namespace("mail", dict)
        assert ns_dict_res.ok, ns_dict_res.message
        assert ns_dict_res.value == {"host": "smtp.ns.test", "port": 587}

        # 5. get_as
        keyed_dto_res = config.get_as("mail", "endpoint", BrokerMailEndpoint)
        assert keyed_dto_res.ok, keyed_dto_res.message
        assert keyed_dto_res.value == BrokerMailEndpoint(host="smtp.keyed.test", port=465)

        # 6. set
        set_res = config.set("mail", "password", "broker-secret", provider="aesLocal")
        assert set_res.ok, set_res.message

        # 7. set_namespace
        set_ns_res = config.set_namespace("mail", BrokerMailEndpoint(host="smtp.replace.test", port=2525))
        assert set_ns_res.result.ok, set_ns_res.result.message

        # 8. set_as
        set_as_res = config.set_as(
            "mail",
            "endpoint",
            BrokerMailEndpoint(host="smtp.keyed-write.test", port=8465),
            provider="aesLocal",
        )
        assert set_as_res.ok, set_as_res.message

        # 9. merge_settings
        merge_res = config.merge_settings("mail", BrokerMailPatch(port=9587))
        assert merge_res.result.ok, merge_res.result.message

        # 10. remove (remote_value_remains True and False)
        rem_remote = config.remove("mail", "apiKey")
        assert rem_remote.ok, rem_remote.message
        assert rem_remote.value.remote_value_remains is True

        rem_local = config.remove("mail", "host")
        assert rem_local.ok, rem_local.message
        assert rem_local.value.remote_value_remains is False

        # 11. move (sourceWithdrawn=False -> source_value_remains=True; sourceWithdrawn=True -> source_value_remains=False)
        move_aes = config.move("mail", "apiKey", "aesLocal")
        assert move_aes.result.ok, move_aes.result.message
        assert move_aes.result.value.source_value_remains is True

        move_plain = config.move("mail", "apiKey", "")
        assert move_plain.result.ok, move_plain.result.message
        assert move_plain.result.value.source_value_remains is False

        # 12. recover
        handle_res = ConfigurationRecoveryHandle.import_token("broker-recovery-handle-xyz")
        assert handle_res.ok, handle_res.message
        rec_res = config.recover(handle_res.value)
        assert rec_res.ok, rec_res.message
        assert rec_res.value.status == "Completed"

    recorded: list[dict[str, object]] = []
    while not recorded_queue.empty():
        recorded.append(recorded_queue.get_nowait())

    assert len(recorded) == 15

    set_req = recorded[6]
    assert set_req["operation"] == "set"
    assert set_req["namespace"] == "mail"
    assert set_req["key"] == "password"
    assert set_req["value"] == "broker-secret"
    assert set_req["provider"] == "aesLocal"
    assert not set_req.get("json")

    set_ns_req = recorded[7]
    assert set_ns_req["operation"] == "setNamespace"
    assert set_ns_req["namespace"] == "mail"
    assert _unwrap_json_value(set_ns_req["value"]) == {"host": "smtp.replace.test", "port": 2525}

    set_keyed_req = recorded[8]
    assert set_keyed_req["operation"] == "set"
    assert set_keyed_req["namespace"] == "mail"
    assert set_keyed_req["key"] == "endpoint"
    assert set_keyed_req["provider"] == "aesLocal"
    assert set_keyed_req["json"] is True
    assert _unwrap_json_value(set_keyed_req["value"]) == {"host": "smtp.keyed-write.test", "port": 8465}

    merge_req = recorded[9]
    assert merge_req["operation"] == "mergeNamespace"
    assert merge_req["namespace"] == "mail"
    assert _unwrap_json_value(merge_req["value"]) == {"port": 9587}

    rem_req_1 = recorded[10]
    assert rem_req_1["operation"] == "remove"
    assert rem_req_1["namespace"] == "mail"
    assert rem_req_1["key"] == "apiKey"

    rem_req_2 = recorded[11]
    assert rem_req_2["operation"] == "remove"
    assert rem_req_2["key"] == "host"

    move_req_1 = recorded[12]
    assert move_req_1["operation"] == "move"
    assert move_req_1["namespace"] == "mail"
    assert move_req_1["key"] == "apiKey"
    assert move_req_1["provider"] == "aesLocal"

    move_req_2 = recorded[13]
    assert move_req_2["operation"] == "move"
    assert move_req_2["namespace"] == "mail"
    assert move_req_2["key"] == "apiKey"
    assert move_req_2.get("provider") is None

    recover_req = recorded[14]
    assert recover_req["operation"] == "recover"
    assert recover_req["recoveryHandle"] == "broker-recovery-handle-xyz"

    # Local directory and OS keyring must never be touched in broker mode.
    assert not unused_local_dir.exists()
    assert failing_keyring.called is False


def test_broker_ipc_client_unreachable_endpoint_fails_closed_with_unavailable_without_local_dirs_or_keyring(
    tmp_path: Path,
) -> None:
    """An unreachable broker endpoint fails closed with Unavailable without creating local dirs or calling keyring."""
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"
    unused_local_dir = tmp_path / "never-created-fallback"
    missing_endpoint = (
        f"nyssa-config-missing-{uuid.uuid4().hex}"
        if sys.platform == "win32"
        else str(Path(tempfile.gettempdir()) / f"nc-miss-{uuid.uuid4().hex[:10]}.sock")
    )
    _write_broker_manifest(manifest_path, "broker-app", missing_endpoint)

    failing_keyring = _FailingKeyring()
    created = ConfigurationClient.create(
        BootstrapOptions(
            application_name="broker-app",
            configuration_directory=str(unused_local_dir),
            manifest_path=str(manifest_path),
        ),
        keyring=failing_keyring,
    )
    assert created.ok, created.message

    failed = created.value.get("mail", "host")
    assert not failed.ok
    assert failed.category == "Unavailable"
    assert not unused_local_dir.exists()
    assert failing_keyring.called is False


def test_broker_ipc_client_maps_forbidden_and_not_found_errors(tmp_path: Path) -> None:
    """Broker Forbidden and NotFound error responses preserve category, user_message, and technical_message."""

    def handle_request(request: dict[str, object]) -> str:
        if request.get("namespace") == "restricted":
            return (
                '{"ok":false,"error":{"category":"Forbidden",'
                '"userMessage":"Access denied by configuration broker.",'
                '"technicalMessage":"broker: caller denied for broker-app/restricted"}}'
            )
        return (
            '{"ok":false,"error":{"category":"NotFound",'
            '"userMessage":"The configuration entry was not found.",'
            '"technicalMessage":"broker: missing entry"}}'
        )

    failing_keyring = _FailingKeyring()
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"

    with _MockBrokerServer.start(handle_request) as server:
        _write_broker_manifest(manifest_path, "broker-app", server.endpoint)

        created = ConfigurationClient.create(
            BootstrapOptions(
                application_name="broker-app",
                manifest_path=str(manifest_path),
            ),
            keyring=failing_keyring,
        )
        assert created.ok, created.message
        config = created.value

        forbidden = config.get("restricted", "apiKey")
        assert not forbidden.ok
        assert forbidden.category == "Forbidden"
        assert isinstance(forbidden.error, Error)
        assert forbidden.error.user_message == "Access denied by configuration broker."
        assert "broker-app/restricted" in forbidden.message

        not_found = config.get("mail", "missing")
        assert not not_found.ok
        assert not_found.category == "NotFound"

    assert failing_keyring.called is False


def test_broker_ipc_client_move_normalizes_providers_and_rejects_authorize_provider(tmp_path: Path) -> None:
    """move normalizes empty/Default/literal providers to None and authorize_provider fails closed in broker mode."""
    recorded: list[dict[str, object]] = []

    def handle_request(request: dict[str, object]) -> str:
        recorded.append(request)
        return '{"ok":true,"move":{"sourceWithdrawn":true}}'

    failing_keyring = _FailingKeyring()
    manifest_path = tmp_path / ".nyssa-ai" / "config-manifest.json"

    with _MockBrokerServer.start(handle_request) as server:
        _write_broker_manifest(manifest_path, "broker-app", server.endpoint)

        created = ConfigurationClient.create(
            BootstrapOptions(
                application_name="broker-app",
                manifest_path=str(manifest_path),
            ),
            keyring=failing_keyring,
        )
        assert created.ok, created.message
        config = created.value

        for dest in ("default", "DEFAULT", " Default ", "literal", "Literal", "   ", ""):
            res = config.move("mail", "apiKey", dest)
            assert res.result.ok, res.result.message

        trimmed_res = config.move("mail", "apiKey", "  aesLocal  ")
        assert trimmed_res.result.ok, trimmed_res.result.message

        auth_res = config.authorize_provider("bws-prod")
        assert not auth_res.ok
        assert auth_res.category == "Validation"
        assert isinstance(auth_res.error, Error)
        assert "not supported in broker mode" in auth_res.error.user_message.lower()

    assert len(recorded) == 8
    for req in recorded[:7]:
        assert req.get("provider") is None
    assert recorded[7].get("provider") == "aesLocal"
    assert failing_keyring.called is False
