// Responsibility: Parse JSONC manifest payloads and validate root broker policy sections.
// Public interface:
// `-- ManifestJsonParser
//     +-- parseBroker(manifestPath, rawBroker)
//     `-- parseJsonc(manifestPath, raw)

import { ok, fail, type Result } from "@nyssa-ai/result";

/**
 * ManifestJsonParser parses JSON with comments/trailing commas and validates broker policy fields.
 */
export class ManifestJsonParser {
  /**
   * Strips JSON comments and trailing commas and parses a manifest root object.
   */
  public static parseJsonc(manifestPath: string, raw: string): Result<Record<string, unknown>> {
    let parsed: unknown;
    try {
      const stripped = this.stripJsonCommentsAndTrailingCommas(raw);
      parsed = JSON.parse(stripped) as unknown;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return fail(`manifest: '${manifestPath}' failed validation: ${message}`, "Validation");
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return fail(`manifest: '${manifestPath}' failed validation: root must be a JSON object`, "Validation");
    }

    return ok(parsed as Record<string, unknown>);
  }

  /**
   * Validates and normalizes the optional root `broker` policy section.
   */
  public static parseBroker(
    manifestPath: string,
    rawBroker: unknown
  ): Result<{ readonly isEnabled?: boolean | undefined; readonly endpoint?: string | null | undefined } | undefined> {
    if (rawBroker === undefined || rawBroker === null) {
      return ok(undefined);
    }

    if (typeof rawBroker !== "object" || Array.isArray(rawBroker)) {
      return fail(`manifest: '${manifestPath}' failed validation: 'broker' must be an object`, "Validation");
    }

    const obj = rawBroker as Record<string, unknown>;
    const rawEnabled = obj["isEnabled"];
    if (rawEnabled !== undefined && rawEnabled !== null && typeof rawEnabled !== "boolean") {
      return fail(`manifest: broker.isEnabled in '${manifestPath}' must be a boolean`, "Validation");
    }

    const rawEndpoint = obj["endpoint"];
    if (rawEndpoint !== undefined && rawEndpoint !== null) {
      if (
        typeof rawEndpoint !== "string" ||
        rawEndpoint.trim().length === 0 ||
        /[\x00-\x1F\x7F]/.test(rawEndpoint)
      ) {
        return fail(
          `manifest: broker.endpoint in '${manifestPath}' must be non-blank and must not contain control characters`,
          "Validation"
        );
      }
    }

    return ok({
      isEnabled: rawEnabled === true,
      ...(typeof rawEndpoint === "string"
        ? { endpoint: rawEndpoint }
        : rawEndpoint === null
          ? { endpoint: null }
          : {})
    });
  }

  private static stripJsonCommentsAndTrailingCommas(input: string): string {
    let out = "";
    let inString = false;
    let escaped = false;
    for (let i = 0; i < input.length; i++) {
      const ch = input[i]!;
      const next = input[i + 1];
      if (inString) {
        out += ch;
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === "\"") inString = false;
      } else if (ch === "\"") {
        inString = true;
        out += ch;
      } else if (ch === "/" && next === "/") {
        i += 2;
        while (i < input.length && input[i] !== "\n") i++;
        i--;
      } else if (ch === "/" && next === "*") {
        i += 2;
        while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i++;
        i++;
      } else {
        out += ch;
      }
    }

    let finalOut = "";
    inString = false;
    escaped = false;
    for (let j = 0; j < out.length; j++) {
      const ch = out[j]!;
      if (inString) {
        finalOut += ch;
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === "\"") inString = false;
      } else if (ch === "\"") {
        inString = true;
        finalOut += ch;
      } else if (ch === ",") {
        let k = j + 1;
        while (k < out.length && /\s/.test(out[k]!)) k++;
        if (k < out.length && (out[k] === "}" || out[k] === "]")) continue;
        finalOut += ch;
      } else {
        finalOut += ch;
      }
    }
    return finalOut;
  }
}
