import { describe, expect, it } from "vitest";
import { LoggingBuilder } from "../../src/configuration/LoggingBuilder.js";
import { FixedClock } from "./helpers/FixedClock.js";
import { TempLogWorkspace } from "./helpers/TempLogWorkspace.js";

describe("JSONL record contract", () => {
  it("writesCanonicalUtcMillisecondTimestampAndStructuredJsonValues", () => {
    const workspace = new TempLogWorkspace();
    const clock = new FixedClock(new Date("2026-11-29T15:52:27.629Z"));
    try {
      const logging = new LoggingBuilder("Information", clock).addNyssaJsonFile(workspace.logPath);
      logging.createLogger("checkout.service").info(
        "Order {OrderId} placed",
        {
          OrderId: 1042,
          Details: {
            currency: "USD",
            approved: true,
            occurredAt: new Date("2026-11-29T17:52:27.629+02:00"),
            ratio: Number.POSITIVE_INFINITY
          },
          Items: [1, 2, 3],
          LineItems: [{ sku: "SKU-1", quantity: 2 }],
          OccurredAt: new Date("2026-11-29T17:52:27.629+02:00"),
          NotFinite: Number.NaN
        },
        "OrderAccepted"
      );
      logging.dispose();

      const line = workspace.readRecords()[0];
      expect(line).toBeDefined();
      expect(Object.keys(line!)).toEqual([
        "Timestamp",
        "Level",
        "Message",
        "Module",
        "Operation",
        "Exception",
        "AdditionalFields"
      ]);
      expect(line!.Timestamp).toBe("2026-11-29T15:52:27.629Z");
      expect(line!.Level).toBe("Information");
      expect(line!.Message).toBe("Order 1042 placed");
      expect(line!.Module).toBe("checkout.service");
      expect(line!.Operation).toBe("OrderAccepted");
      expect(line!.Exception).toBeNull();
      expect(line!.AdditionalFields).toEqual({
        OrderId: 1042,
        Details: {
          currency: "USD",
          approved: true,
          occurredAt: "2026-11-29T15:52:27.629Z",
          ratio: "Infinity"
        },
        Items: [1, 2, 3],
        LineItems: [{ sku: "SKU-1", quantity: 2 }],
        OccurredAt: "2026-11-29T15:52:27.629Z",
        NotFinite: "NaN"
      });
    } finally {
      workspace.dispose();
    }
  });
});
