// Responsibility: Define the process execution callback contract and default subprocess runner for the Bitwarden Secrets Manager CLI (bws).
// Public interface:
// +-- BwsCommandRunner
// |   `-- call(binaryPath, args, env, signal)
// `-- defaultBwsCommandRunner(binaryPath, args, env, signal)

import { execFile } from "node:child_process";
import { ok, fail, type Result } from "@nyssa-ai/result";

/**
 * Process execution delegate for running the bws CLI.
 */
export type BwsCommandRunner = (
  binaryPath: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  signal?: AbortSignal
) => Promise<Result<string>>;

/**
 * Default process execution runner invoking the Bitwarden Secrets Manager CLI (`bws`) with token redaction.
 */
export function defaultBwsCommandRunner(
  binaryPath: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  signal?: AbortSignal
): Promise<Result<string>> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Operation was aborted."));
      return;
    }
    execFile(
      binaryPath,
      [...args],
      { env: { ...process.env, ...env }, encoding: "utf8", ...(signal ? { signal } : {}) },
      (error, stdout, stderr) => {
        if (signal?.aborted) {
          reject(signal.reason ?? new Error("Operation was aborted."));
          return;
        }
        if (error) {
          let detail = stderr?.trim() || error.message;
          const token = env["BWS_ACCESS_TOKEN"] ?? "";
          if (token.length > 0) {
            detail = detail.replaceAll(token, "[REDACTED]");
          }
          const lower = detail.toLowerCase();
          const category =
            detail.includes("401") ||
            detail.includes("403") ||
            lower.includes("unauthorized") ||
            lower.includes("unauthenticated")
              ? "Forbidden"
              : "Unavailable";
          resolve(fail(`vault: Bitwarden CLI command failed: ${detail}`, category));
          return;
        }
        resolve(ok(stdout));
      }
    );
  });
}
