// Responsibility: Map broker IPC wire payloads and error categories to configuration contracts and Results.
// Public interface:
// `-- BrokerIpcPayloadMapper
//     +-- createProgress(namespace, kind, status)
//     +-- deserializeKeyedValue(value, jsonFlag, namespace, key)
//     +-- deserializeNamespaceValue(value, namespace)
//     +-- extractValueString(value, namespace, key)
//     +-- importOptionalHandle(token)
//     +-- mapBrokerError(error, operation)
//     +-- mapMetadata(items)
//     +-- parseErrorCategory(category)
//     +-- parseRecoveryStatus(status)
//     `-- serializePayload(value, emptyMessage)

import { Error as ResultError, ok, fail, type ErrorCategory, type Result } from "@nyssa-ai/result";
import { ConfigurationRecoveryHandle } from "../recovery/ConfigurationRecoveryHandle.js";
import type {
  ConfigurationOperationKind,
  ConfigurationOperationProgress,
  ConfigurationRecoveryStatus
} from "../recovery/Types.js";
import type { ConfigurationEntryMetadata } from "./ConfigurationEntryMetadata.js";
import type { BrokerIpcEntryMetadata, BrokerIpcError } from "./Types.js";

/** Maps broker wire payloads and error responses to configuration contracts and Result errors. */
export class BrokerIpcPayloadMapper {
  public static extractValueString(value: unknown, namespace: string, key: string): Result<string> {
    if (value === undefined) {
      return fail(
        ResultError.fromMessages(
          "The configuration broker response was incomplete.",
          `broker: response for '${namespace}/${key}' omitted 'value'`,
          "Unexpected"
        )
      );
    }

    if (typeof value === "string") {
      return ok(value);
    }
    return ok(JSON.stringify(value));
  }

  public static deserializeKeyedValue<T>(
    value: unknown,
    jsonFlag: boolean | undefined,
    namespace: string,
    key: string
  ): Result<T> {
    if (value === undefined) {
      return fail(
        ResultError.fromMessages(
          "The configuration broker response was incomplete.",
          `broker: response for '${namespace}/${key}' omitted 'value'`,
          "Unexpected"
        )
      );
    }
    if (value === null) {
      return fail(`The configuration value at '${namespace}/${key}' deserialized to null.`, "Validation");
    }
    if (typeof value === "string") {
      if (jsonFlag === true) {
        try {
          const parsed = JSON.parse(value) as unknown;
          if (parsed === null) {
            return fail(`The configuration value at '${namespace}/${key}' deserialized to null.`, "Validation");
          }
          return ok(parsed as T);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return fail(`Failed to deserialize JSON value for '${namespace}/${key}': ${message}`, "Validation");
        }
      }
      return ok(value as unknown as T);
    }
    return ok(value as T);
  }

  public static deserializeNamespaceValue<T>(value: unknown, namespace: string): Result<T> {
    if (value === undefined) {
      return fail(
        ResultError.fromMessages(
          "The configuration broker response was incomplete.",
          `broker: response for '${namespace}/namespaceSettings' omitted 'value'`,
          "Unexpected"
        )
      );
    }
    let parsed: unknown = value;
    if (typeof value === "string") {
      try {
        parsed = JSON.parse(value) as unknown;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return fail(`Failed to deserialize JSON value for '${namespace}/namespaceSettings': ${message}`, "Validation");
      }
    }
    if (parsed === null) {
      return fail(`The configuration value at '${namespace}/namespaceSettings' deserialized to null.`, "Validation");
    }
    return ok(parsed as T);
  }

  public static serializePayload(value: unknown, emptyMessage: string): Result<string> {
    if (value === undefined) {
      return fail(emptyMessage, "Validation");
    }
    try {
      return ok(JSON.stringify(value));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return fail(`The configuration value could not be stored: ${message}`, "Validation");
    }
  }

  public static mapMetadata(items?: readonly BrokerIpcEntryMetadata[]): readonly ConfigurationEntryMetadata[] {
    if (!items || items.length === 0) {
      return [];
    }

    return items.map((item) => ({
      key: item.key ?? "",
      provider: item.provider ?? "",
      isSecret: Boolean(item.isSecret),
      reauthRequired: Boolean(item.reauthRequired)
    }));
  }

  public static importOptionalHandle(token?: string | null): ConfigurationRecoveryHandle | undefined {
    if (!token || token.trim().length === 0) {
      return undefined;
    }
    const res = ConfigurationRecoveryHandle.import(token);
    return res.ok ? res.value : undefined;
  }

  public static parseRecoveryStatus(status?: string | null): ConfigurationRecoveryStatus {
    switch (status?.trim().toLowerCase()) {
      case "completed":
        return "Completed";
      case "unfinished":
        return "Unfinished";
      case "conflict":
        return "Conflict";
      case "manualreconciliation":
      case "manual_reconciliation":
      case "manual":
        return "ManualReconciliation";
      default:
        return "Unfinished";
    }
  }

  public static createProgress(
    namespace: string,
    kind: ConfigurationOperationKind,
    status: ConfigurationRecoveryStatus
  ): ConfigurationOperationProgress {
    return {
      operationId: "00000000-0000-0000-0000-000000000000",
      namespace,
      kind,
      steps: [],
      publication: status === "Completed" ? "Published" : "Unknown",
      recovery: status
    };
  }

  public static mapBrokerError(error: BrokerIpcError | undefined, operation: string): ResultError {
    const category = this.parseErrorCategory(error?.category);
    const userMessage =
      error?.userMessage && error.userMessage.trim().length > 0
        ? error.userMessage
        : "The configuration broker rejected the request.";
    const technicalMessage =
      error?.technicalMessage && error.technicalMessage.trim().length > 0
        ? error.technicalMessage
        : `broker: operation '${operation}' failed with category ${category}`;
    return ResultError.fromMessages(userMessage, technicalMessage, category);
  }

  public static parseErrorCategory(category?: string | null): ErrorCategory {
    switch (category?.trim().toLowerCase()) {
      case "validation":
        return "Validation";
      case "notfound":
        return "NotFound";
      case "forbidden":
        return "Forbidden";
      case "conflict":
        return "Conflict";
      case "unavailable":
        return "Unavailable";
      case "canceled":
      case "cancelled":
        return "Canceled";
      case "indeterminate":
        return "Indeterminate";
      default:
        return "Unexpected";
    }
  }
}
