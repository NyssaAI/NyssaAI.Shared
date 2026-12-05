# Responsibility: Route Configuration operations to the host-local configuration broker over mode="config" NDJSON IPC.
# Public interface:
# `-- ConfigurationStoreBrokerIpc
#     +-- authorize(namespace, key, options, browser_launcher)
#     +-- authorize_provider(provider_name, browser_launcher)
#     +-- clear_cache()
#     +-- get(namespace, key)
#     +-- get_available_secret_providers()
#     +-- get_json_value(namespace, key, encode_string)
#     +-- get_namespace(namespace)
#     +-- list(namespace)
#     +-- list_entry_metadata(namespace)
#     +-- merge_settings(namespace, serialized)
#     +-- move(namespace, key, destination_provider)
#     +-- new(application_name, endpoint, timeout_ms, clock)
#     +-- reauthorize(namespace, key, browser_launcher)
#     +-- recover(handle)
#     +-- remove(namespace, key)
#     +-- set(namespace, key, value, provider, is_json)
#     +-- set_document_write_interceptor(interceptor)
#     `-- set_namespace(namespace, serialized)
"""Broker-backed configuration store implementing mode='config' NDJSON IPC."""

from __future__ import annotations

import builtins
import json
import time
import uuid
from collections.abc import Callable
from typing import Final

from nyssa_ai_result import Error, ErrorCategory, Result, fail, fail_error, ok

from nyssa_ai_configuration.file_security.directory_safety import DirectorySafety
from nyssa_ai_configuration.oauth.browser_launcher import BrowserLauncher
from nyssa_ai_configuration.oauth.types import OAuthOptions
from nyssa_ai_configuration.recovery.configuration_recovery_handle import ConfigurationRecoveryHandle
from nyssa_ai_configuration.recovery.types import (
    ConfigurationAttempt,
    ConfigurationMove,
    ConfigurationOperationKind,
    ConfigurationOperationProgress,
    ConfigurationPublicationState,
    ConfigurationRecoveryOutcome,
    ConfigurationRecoveryStatus,
)
from nyssa_ai_configuration.values.broker_ipc_transport import BrokerIpcTransport
from nyssa_ai_configuration.values.types import ConfigurationEntryMetadata, ConfigurationRemoval

_MODE_CONFIG: Final[str] = "config"
_ZERO_UUID: Final[str] = str(uuid.UUID(int=0))
_OAUTH_UNSUPPORTED_ERR: Final[Error] = Error.from_messages(
    "Interactive sign-in is not supported in broker mode.",
    "configuration: interactive OAuth authorization is not available when routing through the configuration broker",
    ErrorCategory.VALIDATION,
)


def _validate_address(namespace: str, key: str) -> Result[None]:
    ns_ok = DirectorySafety.validate_segment(namespace, "namespace")
    if not ns_ok.ok:
        return ns_ok
    return ok(None) if key and key.strip() else fail("Configuration key cannot be blank.", "Validation")


def _extract_value_string(response: dict[str, object], namespace: str, key: str) -> Result[str]:
    if "value" not in response:
        err = Error.from_messages(
            "The configuration broker response was incomplete.",
            f"broker: response for '{namespace}/{key}' omitted 'value'",
            ErrorCategory.UNEXPECTED,
        )
        return fail_error(err)
    raw = response["value"]
    if isinstance(raw, str):
        return ok(raw)
    return ok(json.dumps(raw, separators=(",", ":")))


def _import_optional_handle(token: str | None) -> ConfigurationRecoveryHandle | None:
    if not token or not token.strip():
        return None
    res = ConfigurationRecoveryHandle.import_token(token)
    return res.value if res.ok else None


def _parse_recovery_status(raw_status: object) -> ConfigurationRecoveryStatus:
    if not isinstance(raw_status, str):
        return "Unfinished"
    mapping: dict[str, ConfigurationRecoveryStatus] = {
        "completed": "Completed",
        "unfinished": "Unfinished",
        "conflict": "Conflict",
        "manualreconciliation": "ManualReconciliation",
        "manual_reconciliation": "ManualReconciliation",
        "manual": "ManualReconciliation",
    }
    return mapping.get(raw_status.strip().lower(), "Unfinished")


def _create_progress(namespace: str, kind: ConfigurationOperationKind, status: ConfigurationRecoveryStatus) -> ConfigurationOperationProgress:
    pub: ConfigurationPublicationState = "Published" if status == "Completed" else "Unknown"
    return ConfigurationOperationProgress(operation_id=_ZERO_UUID, namespace=namespace, kind=kind, publication=pub, recovery=status, steps=())


class ConfigurationStoreBrokerIpc:
    """Routes configuration operations to the host-local broker without creating local directories or touching keyring."""

    def __init__(
        self,
        application_name: str,
        endpoint: str | None = None,
        timeout_ms: int | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """Initialize a broker-backed configuration store for application_name."""
        self._application = application_name
        self._transport = BrokerIpcTransport(endpoint=endpoint, timeout_ms=timeout_ms, clock=clock)

    def set_document_write_interceptor(self, interceptor: Callable[[str], Result[None]] | None = None) -> None:
        """No-op in broker mode because namespace documents live behind the broker."""
        del interceptor

    def get_available_secret_providers(self) -> list[str]:
        """Return the baseline local provider names advertised in broker mode."""
        return ["aesLocal", "literal"]

    def clear_cache(self) -> None:
        """No-op in broker mode."""

    def get(self, namespace: str, key: str) -> Result[str]:
        """Read a string setting or secret via the broker."""
        valid = _validate_address(namespace, key)
        if not valid.ok:
            return valid
        outcome, _ = self._send("get", namespace, key=key)
        if not outcome.ok:
            return outcome
        return _extract_value_string(outcome.value, namespace, key)

    def get_json_value(self, namespace: str, key: str, encode_string: bool = False) -> Result[str]:
        """Read a keyed value via the broker and JSON-encode unquoted strings when encode_string is True."""
        valid = _validate_address(namespace, key)
        if not valid.ok:
            return valid
        outcome, _ = self._send("get", namespace, key=key)
        if not outcome.ok:
            return outcome
        extracted = _extract_value_string(outcome.value, namespace, key)
        if not extracted.ok:
            return extracted
        if encode_string and outcome.value.get("json") is not True:
            return ok(json.dumps(extracted.value, separators=(",", ":")))
        return extracted

    def set(self, namespace: str, key: str, value: str, provider: str | None = None, is_json: bool = False) -> Result[None]:
        """Write a string or JSON-serialized value via the broker."""
        valid = _validate_address(namespace, key)
        if not valid.ok:
            return valid
        if provider == "oauth":
            return fail("The 'oauth' provider requires interactive authorization via authorize().", "Validation")
        outcome, _ = self._send("set", namespace, key=key, value=value, provider=provider or None, is_json=True if is_json else None)
        return ok(None) if outcome.ok else outcome

    def get_namespace(self, namespace: str) -> Result[str]:
        """Read and assemble all entries in namespace via the broker."""
        valid = DirectorySafety.validate_segment(namespace, "namespace")
        if not valid.ok:
            return valid
        outcome, _ = self._send("getNamespace", namespace)
        if not outcome.ok:
            return outcome
        return _extract_value_string(outcome.value, namespace, "namespaceSettings")

    def set_namespace(self, namespace: str, serialized: str) -> ConfigurationAttempt[None]:
        """Replace namespace entries via the broker."""
        return self._write_namespace(namespace, serialized, replace=True)

    def merge_settings(self, namespace: str, serialized: str) -> ConfigurationAttempt[None]:
        """Shallow-merge properties into namespace via the broker."""
        return self._write_namespace(namespace, serialized, replace=False)

    def list(self, namespace: str) -> Result[list[str]]:
        """List all keys in namespace via the broker."""
        valid = DirectorySafety.validate_segment(namespace, "namespace")
        if not valid.ok:
            return valid
        outcome, _ = self._send("list", namespace)
        if not outcome.ok:
            return outcome
        raw_keys = outcome.value.get("keys")
        if raw_keys is None:
            return ok([])
        if not isinstance(raw_keys, list) or any(not isinstance(item, str) for item in raw_keys):
            return fail("The configuration broker returned an invalid key list.", "Unexpected")
        return ok(list(raw_keys))

    def list_entry_metadata(self, namespace: str) -> Result[builtins.list[ConfigurationEntryMetadata]]:
        """List entry metadata in namespace without resolving values via the broker."""
        valid = DirectorySafety.validate_segment(namespace, "namespace")
        if not valid.ok:
            return valid
        outcome, _ = self._send("listMetadata", namespace)
        if not outcome.ok:
            return outcome
        raw_meta = outcome.value.get("metadata")
        if raw_meta is None:
            return ok([])
        if not isinstance(raw_meta, list):
            return fail("The configuration broker returned an invalid metadata list.", "Unexpected")
        items: builtins.list[ConfigurationEntryMetadata] = []
        for entry in raw_meta:
            if not isinstance(entry, dict):
                return fail("The configuration broker returned an invalid metadata item.", "Unexpected")
            items.append(ConfigurationEntryMetadata(
                key=str(entry.get("key") or ""),
                provider=str(entry.get("provider") or ""),
                is_secret=bool(entry.get("isSecret", False)),
                reauth_required=bool(entry.get("reauthRequired", False)),
            ))
        return ok(items)

    def remove(self, namespace: str, key: str) -> Result[ConfigurationRemoval]:
        """Remove an entry via the broker."""
        valid = _validate_address(namespace, key)
        if not valid.ok:
            return valid
        outcome, _ = self._send("remove", namespace, key=key)
        if not outcome.ok:
            return outcome
        rem_obj = outcome.value.get("removal")
        remote_remains = bool(rem_obj.get("remoteValueRemains", False)) if isinstance(rem_obj, dict) else False
        return ok(ConfigurationRemoval(remote_value_remains=remote_remains))

    def move(self, namespace: str, key: str, destination_provider: str) -> ConfigurationAttempt[ConfigurationMove]:
        """Migrate an entry to destination_provider via the broker."""
        valid = _validate_address(namespace, key)
        if not valid.ok:
            return ConfigurationAttempt(result=valid)
        trimmed = destination_provider.strip() if destination_provider else ""
        if trimmed == "oauth":
            return ConfigurationAttempt(result=fail("Cannot move an entry to the 'oauth' provider.", "Validation"))
        target_provider = None if not trimmed or trimmed.lower() in ("default", "literal") else trimmed
        outcome, token = self._send("move", namespace, key=key, provider=target_provider)
        handle = _import_optional_handle(token)
        if not outcome.ok:
            progress = _create_progress(namespace, "Move", "Unfinished") if handle is not None else None
            return ConfigurationAttempt(result=outcome, progress=progress, recovery_handle=handle)

        move_obj = outcome.value.get("move")
        source_withdrawn = bool(move_obj.get("sourceWithdrawn", True)) if isinstance(move_obj, dict) else True
        progress = _create_progress(namespace, "Move", "Unfinished") if handle is not None else None
        move_val = ConfigurationMove(source_value_remains=not source_withdrawn, progress=progress, recovery_handle=handle)
        return ConfigurationAttempt(result=ok(move_val), progress=progress, recovery_handle=handle)

    def authorize(
        self, namespace: str, key: str, options: OAuthOptions, browser_launcher: BrowserLauncher | None = None
    ) -> Result[None]:
        """Reject interactive OAuth authorization in broker mode."""
        del namespace, key, options, browser_launcher
        return fail_error(_OAUTH_UNSUPPORTED_ERR)

    def authorize_provider(
        self, provider_name: str, browser_launcher: BrowserLauncher | None = None
    ) -> Result[None]:
        """Reject interactive OAuth provider authorization in broker mode."""
        del provider_name, browser_launcher
        return fail_error(_OAUTH_UNSUPPORTED_ERR)

    def reauthorize(
        self, namespace: str, key: str, browser_launcher: BrowserLauncher | None = None
    ) -> Result[None]:
        """Reject interactive OAuth reauthorization in broker mode."""
        del namespace, key, browser_launcher
        return fail_error(_OAUTH_UNSUPPORTED_ERR)

    def recover(self, handle: ConfigurationRecoveryHandle) -> Result[ConfigurationRecoveryOutcome]:
        """Resume and reconcile an interrupted operation via the broker."""
        outcome, next_token = self._send("recover", "", recovery_handle=handle.export())
        if not outcome.ok:
            return outcome
        rec_obj = outcome.value.get("recovery")
        raw_status = rec_obj.get("status") if isinstance(rec_obj, dict) else None
        status = _parse_recovery_status(raw_status)
        next_handle = _import_optional_handle(next_token)
        progress = _create_progress("", "Replace", status)
        return ok(ConfigurationRecoveryOutcome(status=status, progress=progress, recovery_handle=next_handle))

    def _write_namespace(self, namespace: str, serialized: str, replace: bool) -> ConfigurationAttempt[None]:
        valid = DirectorySafety.validate_segment(namespace, "namespace")
        if not valid.ok:
            return ConfigurationAttempt(result=valid)
        operation = "setNamespace" if replace else "mergeNamespace"
        kind: ConfigurationOperationKind = "Replace" if replace else "Merge"
        outcome, token = self._send(operation, namespace, value=serialized)
        if outcome.ok:
            return ConfigurationAttempt(result=ok(None))
        handle = _import_optional_handle(token)
        progress = _create_progress(namespace, kind, "Unfinished") if handle is not None else None
        return ConfigurationAttempt(result=outcome, progress=progress, recovery_handle=handle)

    def _send(
        self,
        operation: str,
        namespace: str,
        key: str | None = None,
        value: str | None = None,
        provider: str | None = None,
        is_json: bool | None = None,
        recovery_handle: str | None = None,
    ) -> tuple[Result[dict[str, object]], str | None]:
        req: dict[str, object] = {
            "mode": _MODE_CONFIG,
            "operation": operation,
            "application": self._application,
            "namespace": namespace,
        }
        if key is not None:
            req["key"] = key
        if value is not None:
            req["value"] = value
        if provider is not None:
            req["provider"] = provider
        if is_json is not None:
            req["json"] = is_json
        if recovery_handle is not None:
            req["recoveryHandle"] = recovery_handle
        return self._transport.send(req)
