# Responsibility: Seal and open aesLocal values using application or shared-namespace ciphers with legacy fallback.
# Public interface:
# `-- LocalEncryptionProvider
#     +-- check_available()
#     +-- new(cipher, shared_cipher_resolver)
#     +-- open_value(ciphertext, namespace, key)
#     `-- seal_value(value, namespace, key)
"""Local AES-256-GCM provider supporting shared-namespace key custody and app-cipher fallback."""

from __future__ import annotations

from collections.abc import Callable

from nyssa_ai_result import Result, fail, ok

from nyssa_ai_configuration.encryption.configuration_cipher import ConfigurationCipher


class LocalEncryptionProvider:
    """Routes aesLocal seal/open operations through shared-namespace ciphers when opted in."""

    def __init__(
        self,
        cipher: ConfigurationCipher | None = None,
        shared_cipher_resolver: Callable[[str, bool], Result[ConfigurationCipher | None]] | None = None,
    ) -> None:
        """Initialize with the application cipher and optional shared-namespace cipher resolver."""
        self._cipher = cipher
        self._shared_cipher_resolver = shared_cipher_resolver

    def check_available(self) -> Result[None]:
        """Verify that a local application cipher is configured."""
        return ok(None) if self._cipher is not None else fail("Local encryption cipher is not configured.", "Unavailable")

    def open_value(self, ciphertext: str, namespace: str, key: str) -> Result[str]:
        """Open an aesLocal entry using the shared cipher when present, falling back to the application cipher."""
        if self._shared_cipher_resolver is not None:
            shared_res = self._shared_cipher_resolver(namespace, False)
            if not shared_res.ok:
                return shared_res
            if shared_res.value is not None:
                opened = shared_res.value.open(ciphertext, f"shared/{namespace}", key)
                if opened.ok:
                    return opened
                if self._cipher is not None:
                    fallback = self._cipher.open(ciphertext, namespace, key)
                    if fallback.ok:
                        return fallback
                return opened
        if self._cipher is None:
            return fail("Local encryption cipher is not configured.", "Unavailable")
        return self._cipher.open(ciphertext, namespace, key)

    def seal_value(self, value: str, namespace: str, key: str) -> Result[str]:
        """Seal an aesLocal entry using the shared cipher when opted in, otherwise the application cipher."""
        if self._shared_cipher_resolver is not None:
            shared_res = self._shared_cipher_resolver(namespace, True)
            if not shared_res.ok:
                return shared_res
            if shared_res.value is not None:
                return shared_res.value.seal(value, f"shared/{namespace}", key)
        if self._cipher is None:
            return fail("Local encryption cipher is not configured.", "Unavailable")
        return self._cipher.seal(value, namespace, key)
