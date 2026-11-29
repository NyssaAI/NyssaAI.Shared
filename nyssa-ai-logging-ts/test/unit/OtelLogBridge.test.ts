import { context, ROOT_CONTEXT, trace, TraceFlags } from "@opentelemetry/api";
import {
  SeverityNumber,
  type LogRecord as OtelLogRecord,
  type LoggerProvider
} from "@opentelemetry/api-logs";
import { describe, expect, it, vi } from "vitest";
import { LoggingBuilder } from "../../src/configuration/LoggingBuilder.js";
import { OtelLogBridge } from "../../src/telemetry/OtelLogBridge.js";
import { FixedClock } from "./helpers/FixedClock.js";
import { TempLogWorkspace } from "./helpers/TempLogWorkspace.js";

describe("OtelLogBridge", () => {
  it("emit_preservesEpochTimestamp", () => {
    const records: OtelLogRecord[] = [];
    const provider = {
      getLogger: () => ({
        emit: (record: OtelLogRecord) => records.push(record)
      })
    } as unknown as LoggerProvider;

    new OtelLogBridge("Trace", provider).emit({
      Timestamp: "1970-01-01T00:00:00.000Z",
      Level: "Information",
      Message: "Epoch event",
      Module: "checkout.service",
      Operation: "",
      Exception: null,
      AdditionalFields: {}
    });

    expect(records[0]?.timestamp).toBe(0);
  });

  it("emit_mapsNyssaFieldsAndPreservesTraceContextAsOtelContext", () => {
    const records: OtelLogRecord[] = [];
    const provider = {
      getLogger: () => ({
        emit: (record: OtelLogRecord) => records.push(record)
      })
    } as unknown as LoggerProvider;
    const bridge = new OtelLogBridge("Trace", provider);
    const traceId = "0123456789abcdef0123456789abcdef";
    const spanId = "0123456789abcdef";
    const activeContext = trace.setSpanContext(ROOT_CONTEXT, {
      traceId,
      spanId,
      traceFlags: TraceFlags.SAMPLED
    });
    const activeContextSpy = vi.spyOn(context, "active").mockReturnValue(activeContext);

    try {
      bridge.emit({
        Timestamp: "2026-11-29T15:52:27.629Z",
        Level: "Error",
        Message: "Order 1042 rejected",
        Module: "checkout.service",
        Operation: "OrderRejected",
        Exception: "payment declined",
        MessageTemplate: "Order {OrderId} rejected",
        ExceptionMessage: "payment declined",
        AdditionalFields: {
          OrderId: 1042,
          Tenant: "acme",
          Details: {
            currency: "USD",
            approved: true,
            occurredAt: new Date("2026-11-29T17:52:27.629+02:00"),
            ratio: Number.POSITIVE_INFINITY
          }
        }
      });
    } finally {
      activeContextSpy.mockRestore();
    }

    const record = records[0];
    expect(record).toBeDefined();
    expect(record!.body).toBe("Order {OrderId} rejected");
    expect(record!.severityText).toBe("Error");
    expect(record!.severityNumber).toBe(SeverityNumber.ERROR);
    expect(record!.timestamp).toBe(Date.parse("2026-11-29T15:52:27.629Z"));
    expect(record!.attributes).toMatchObject({
      "code.namespace": "checkout.service",
      "event.name": "OrderRejected",
      "exception.message": "payment declined",
      OrderId: 1042,
      Tenant: "acme",
      Details:
        "{\"currency\":\"USD\",\"approved\":true,\"occurredAt\":\"2026-11-29T15:52:27.629Z\",\"ratio\":\"Infinity\"}"
    });
    expect(record!.attributes).not.toHaveProperty("TraceId");
    expect(record!.attributes).not.toHaveProperty("SpanId");
    expect(trace.getSpanContext(record!.context ?? ROOT_CONTEXT)).toMatchObject({
      traceId,
      spanId,
      traceFlags: TraceFlags.SAMPLED
    });
  });

  it("LoggingBuilder_withOtelKeepsRawTemplateWhileJsonFileFormatsMessage", () => {
    const records: OtelLogRecord[] = [];
    const provider = {
      getLogger: () => ({
        emit: (record: OtelLogRecord) => records.push(record)
      })
    } as unknown as LoggerProvider;
    const workspace = new TempLogWorkspace();
    const logging = new LoggingBuilder(
      "Information",
      new FixedClock(new Date("2026-11-29T15:52:27.629Z"))
    )
      .withOtel("Trace", provider)
      .addNyssaJsonFile(workspace.logPath);

    try {
      logging.createLogger("orders.service").info("Order {OrderId} placed", {
        OrderId: 1042,
        Details: { currency: "USD", approved: true }
      });
      logging.dispose();

      expect(records).toHaveLength(1);
      const jsonRecords = workspace.readRecords();
      expect(jsonRecords).toHaveLength(1);
      expect(jsonRecords[0]?.Message).toBe("Order 1042 placed");
      expect(jsonRecords[0]?.AdditionalFields["OrderId"]).toBe(1042);
      expect(records[0]?.body).toBe("Order {OrderId} placed");
      expect(records[0]?.attributes).toMatchObject({
        OrderId: 1042,
        Details: "{\"currency\":\"USD\",\"approved\":true}"
      });
    } finally {
      logging.dispose();
      workspace.dispose();
    }
  });
});
