// Responsibility: Start and manage OpenTelemetry spans with AsyncLocalStorage correlation for structured logs.
// Public interface:
// +-- getActiveSpan()
// +-- isOtelEnabled()
// +-- setOtelEnabled(enabled)
// `-- startSpan(name, attributes, operationOrCallback, callback)

import { context, trace, TraceFlags } from "@opentelemetry/api";
import { AsyncLocalStorage } from "node:async_hooks";
import { SpanScope } from "./SpanScope.js";

const ACTIVE_SPAN_STORAGE = new AsyncLocalStorage<SpanScope | null>();
let otelEnabled = false;

/** Enable or disable OpenTelemetry span creation and log correlation. */
export function setOtelEnabled(enabled: boolean): void {
  otelEnabled = enabled;
}

/** Return true when OpenTelemetry integration is enabled. */
export function isOtelEnabled(): boolean {
  return otelEnabled;
}

/** Return the currently active SpanScope in the current async execution context when OpenTelemetry is enabled. */
export function getActiveSpan(): SpanScope | null {
  if (!otelEnabled) {
    return null;
  }
  const fromStorage = ACTIVE_SPAN_STORAGE.getStore();
  if (fromStorage !== undefined && fromStorage !== null && fromStorage.isRecording) {
    return fromStorage;
  }
  return null;
}

/**
 * Start a diagnostic span correlated with Nyssa structured logs and OpenTelemetry.
 *
 * When OpenTelemetry is disabled (the default unless `enableOtel: true` or `.withOtel()` is configured),
 * returns or executes with a non-recording no-op `SpanScope`.
 *
 * Can be used either with a scoped callback (`startSpan("checkout", { OrderId: 1042 }, async (span) => { ... })`)
 * or manually (`const span = startSpan("checkout", { OrderId: 1042 }); try { ... } finally { span.end(); }`).
 */
export function startSpan<T = SpanScope>(
  name: string,
  attributes?: Readonly<Record<string, unknown>>,
  operationOrCallback?: string | ((span: SpanScope) => T),
  callback?: (span: SpanScope) => T
): T {
  const operation = typeof operationOrCallback === "string" ? operationOrCallback : name;
  const fn = typeof operationOrCallback === "function" ? operationOrCallback : callback;

  if (!otelEnabled) {
    const noopScope = new SpanScope(name, attributes, operation, null, null, null, false);
    if (fn !== undefined) {
      return fn(noopScope);
    }
    return noopScope as unknown as T;
  }

  const parentSpan = getActiveSpan();
  const tracer = trace.getTracer("nyssa-ai-logging");
  const otelSpan = tracer.startSpan(name);

  if (fn !== undefined) {
    const scope = new SpanScope(name, attributes, operation, otelSpan, null, parentSpan, true);
    const spanForContext =
      otelSpan.spanContext().traceId === scope.traceId
        ? otelSpan
        : trace.wrapSpanContext({
            traceId: scope.traceId,
            spanId: scope.spanId,
            traceFlags: TraceFlags.SAMPLED
          });
    const otelCtx = trace.setSpan(context.active(), spanForContext);
    return ACTIVE_SPAN_STORAGE.run(scope, () =>
      context.with(otelCtx, () => {
        try {
          const result = fn(scope);
          if (result instanceof Promise) {
            return result.then(
              val => {
                scope.end();
                return val;
              },
              err => {
                scope.end(err);
                throw err;
              }
            ) as unknown as T;
          }
          scope.end();
          return result;
        } catch (err) {
          scope.end(err);
          throw err;
        }
      })
    );
  }

  let restored = false;
  const scope = new SpanScope(
    name,
    attributes,
    operation,
    otelSpan,
    () => {
      if (restored) {
        return;
      }
      restored = true;
      ACTIVE_SPAN_STORAGE.enterWith(parentSpan);
    },
    parentSpan,
    true
  );
  ACTIVE_SPAN_STORAGE.enterWith(scope);
  return scope as unknown as T;
}
