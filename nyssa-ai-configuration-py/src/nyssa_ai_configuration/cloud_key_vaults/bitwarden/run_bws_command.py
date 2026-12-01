# Responsibility: Execute the Bitwarden Secrets Manager CLI (bws) subprocess with token redaction and error classification.
# Public interface:
# `-- run_bws_command(binary_path, args, env)
"""Subprocess runner for Bitwarden Secrets Manager CLI commands."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import os
import subprocess

from nyssa_ai_result import Result, fail, ok


def run_bws_command(
    binary_path: str,
    args: Sequence[str],
    env: Mapping[str, str],
) -> Result[str]:
    """Invoke the bws CLI with merged environment variables, redacting BWS_ACCESS_TOKEN on failures."""
    merged_env = dict(os.environ)
    merged_env.update(env)
    try:
        completed = subprocess.run(
            [binary_path, *args],
            env=merged_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
    except OSError as exc:
        return fail(f"Failed to start Bitwarden CLI '{binary_path}': {exc}", "Unavailable", exc)

    if completed.returncode != 0:
        detail = completed.stderr.strip() or completed.stdout.strip() or f"exit code {completed.returncode}"
        token = env.get("BWS_ACCESS_TOKEN", "")
        if token:
            detail = detail.replace(token, "[REDACTED]")
        lower = detail.lower()
        category = (
            "Forbidden"
            if "401" in detail or "403" in detail or "unauthorized" in lower or "unauthenticated" in lower
            else "Unavailable"
        )
        return fail(f"Bitwarden CLI command failed: {detail}", category)

    return ok(completed.stdout)
