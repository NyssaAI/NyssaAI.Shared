// Responsibility: Send newline-delimited UTF-8 JSON requests to the host-local configuration broker over Windows Named Pipes or POSIX Unix Domain Sockets.
// Public interface:
// `-- BrokerIpcTransport
//     +-- endpoint
//     +-- new(endpoint, timeoutMs)
//     +-- resolveEndpoint(endpoint)
//     `-- send(request, signal)

import * as net from "node:net";
import { getLogger } from "@nyssa-ai/logging";
import { Error as ResultError, ok, fail, type Result } from "@nyssa-ai/result";
import { BrokerIpcPayloadMapper } from "./BrokerIpcPayloadMapper.js";
import type { BrokerIpcRequest, BrokerIpcResponse } from "./Types.js";

const brokerLogger = getLogger("nyssa_ai_configuration.broker_ipc");

const WINDOWS_PIPE_PREFIX = "\\\\.\\pipe\\";
const DEFAULT_WINDOWS_PIPE = "nyssa-config";
const DEFAULT_MACOS_SOCKET = "/var/run/nyssa-config/nyssa-config.sock";
const DEFAULT_LINUX_SOCKET = "/run/nyssa-config/nyssa-config.sock";
const DEFAULT_OPERATION_TIMEOUT_MS = 10000;

/**
 * Transport client executing single-line NDJSON RPCs over Windows Named Pipes or POSIX Unix Domain Sockets.
 */
export class BrokerIpcTransport {
  public readonly endpoint: string;
  private readonly _operationTimeoutMs: number;

  public constructor(endpoint?: string | null, timeoutMs?: number) {
    this.endpoint = BrokerIpcTransport.resolveEndpoint(endpoint);
    this._operationTimeoutMs =
      timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? Math.round(timeoutMs)
        : DEFAULT_OPERATION_TIMEOUT_MS;
  }

  /** Resolves a manifest endpoint string or falls back to the platform default pipe or socket path. */
  public static resolveEndpoint(endpoint?: string | null): string {
    if (endpoint !== undefined && endpoint !== null && endpoint.trim().length > 0) {
      const trimmed = endpoint.trim();
      if (process.platform === "win32") {
        return trimmed.startsWith("\\\\") ? trimmed : `${WINDOWS_PIPE_PREFIX}${trimmed}`;
      }
      return trimmed;
    }

    if (process.platform === "win32") {
      return `${WINDOWS_PIPE_PREFIX}${DEFAULT_WINDOWS_PIPE}`;
    }
    return process.platform === "darwin" ? DEFAULT_MACOS_SOCKET : DEFAULT_LINUX_SOCKET;
  }

  /** Sends one `mode: "config"` NDJSON request and maps unavailability, transport failures, and broker errors. */
  public async send(
    request: BrokerIpcRequest,
    signal?: AbortSignal
  ): Promise<{ readonly result: Result<BrokerIpcResponse>; readonly recoveryHandle?: string | undefined }> {
    signal?.throwIfAborted();

    if (!this.endpoint || this.endpoint.trim().length === 0) {
      return {
        result: fail(
          ResultError.fromMessages(
            "The configuration broker endpoint is not valid.",
            `broker: endpoint '${this.endpoint}' is not valid for the current platform`,
            "Validation"
          )
        )
      };
    }

    const started = performance.now();
    const rawLineRes = await this.exchangeLine(JSON.stringify(request), signal);
    const elapsedMs = Math.round(performance.now() - started);

    if (!rawLineRes.ok) {
      brokerLogger.error(
        "Broker IPC {operation} failed ({category}) in {elapsedMs}ms via {endpoint}",
        undefined,
        { operation: request.operation, category: rawLineRes.category, elapsedMs, endpoint: this.endpoint },
        "broker.ipc"
      );
      return { result: rawLineRes };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLineRes.value) as unknown;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        result: fail(
          ResultError.fromMessages(
            "The configuration broker returned an invalid response.",
            `broker: invalid JSON response from '${this.endpoint}' for operation '${request.operation}': ${message}`,
            "Unexpected"
          )
        )
      };
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        result: fail(
          ResultError.fromMessages(
            "The configuration broker returned an empty response.",
            `broker: empty JSON response from '${this.endpoint}' for operation '${request.operation}'`,
            "Unexpected"
          )
        )
      };
    }

    const response = parsed as BrokerIpcResponse;
    if (response.ok !== true) {
      const mapped = BrokerIpcPayloadMapper.mapBrokerError(response.error, request.operation);
      brokerLogger.warn(
        "Broker IPC {operation} for namespace {namespace} rejected with {category} in {elapsedMs}ms",
        { operation: request.operation, namespace: request.namespace, category: mapped.category, elapsedMs },
        "broker.ipc"
      );
      return {
        result: fail(mapped),
        ...(response.error?.recoveryHandle !== undefined ? { recoveryHandle: response.error.recoveryHandle } : {})
      };
    }

    brokerLogger.debug(
      "Broker IPC {operation} for namespace {namespace} completed in {elapsedMs}ms",
      { operation: request.operation, namespace: request.namespace, elapsedMs },
      "broker.ipc"
    );
    const recoveryHandle = response.recovery?.recoveryHandle ?? response.move?.recoveryHandle;
    return {
      result: ok(response),
      ...(recoveryHandle !== undefined ? { recoveryHandle } : {})
    };
  }

  private exchangeLine(payload: string, signal?: AbortSignal): Promise<Result<string>> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let buffer = "";
      let connected = false;

      const socket = net.createConnection({ path: this.endpoint });
      socket.setEncoding("utf8");

      const connectTimeoutMs = Math.min(Math.max(this._operationTimeoutMs, 100), 1500);
      const connectTimer = setTimeout(() => {
        if (!connected && !settled) {
          finishOk(fail(this.brokerUnavailable("timed out connecting to configuration broker")));
        }
      }, connectTimeoutMs);

      const operationTimer = setTimeout(() => {
        if (!settled) {
          finishOk(fail(this.brokerUnavailable("timed out waiting for configuration broker response")));
        }
      }, this._operationTimeoutMs);

      const onAbort = (): void => {
        if (settled) return;
        cleanup();
        socket.destroy();
        reject(signal?.reason ?? new globalThis.Error("The operation was aborted."));
      };

      const cleanup = (): void => {
        clearTimeout(connectTimer);
        clearTimeout(operationTimer);
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      };

      const finishOk = (result: Result<string>): void => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.destroy();
        resolve(result);
      };

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      socket.once("connect", () => {
        connected = true;
        clearTimeout(connectTimer);
        if (!settled) {
          socket.write(`${payload}\n`, "utf8");
        }
      });

      socket.on("data", (chunk: string) => {
        if (settled) return;
        buffer += chunk;
        const newlineIdx = buffer.indexOf("\n");
        if (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, "");
          finishOk(ok(line));
        }
      });

      socket.once("end", () => {
        if (settled) return;
        const trimmed = buffer.trim();
        if (trimmed.length > 0) {
          finishOk(ok(trimmed));
        } else {
          finishOk(fail(this.brokerUnavailable("broker connection closed before returning a response")));
        }
      });

      socket.once("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EACCES" || err.code === "EPERM") {
          finishOk(fail(this.brokerForbidden(`${err.name}: ${err.message}`)));
          return;
        }
        finishOk(fail(this.brokerUnavailable(`${err.name}: ${err.message}`)));
      });

      socket.once("close", () => {
        if (!settled) {
          finishOk(fail(this.brokerUnavailable("broker connection closed before returning a response")));
        }
      });
    });
  }

  private brokerUnavailable(detail: string): ResultError {
    return ResultError.fromMessages(
      "The configuration broker is unavailable.",
      `broker: could not reach configuration broker at '${this.endpoint}': ${detail}`,
      "Unavailable"
    );
  }

  private brokerForbidden(detail: string): ResultError {
    return ResultError.fromMessages(
      "Access to the configuration broker was denied.",
      `broker: access denied for endpoint '${this.endpoint}': ${detail}`,
      "Forbidden"
    );
  }
}
