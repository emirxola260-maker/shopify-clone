import { describe, expect, it } from "vitest";
import { isoToZonedInput, zonedInputToIso } from "@/lib/dates";

/**
 * The step between "09:00" in the Schedule dialog and the instant the scheduler compares against.
 *
 * It is the step the campaign editor got wrong: the field says times are in the *store's* zone, and
 * `new Date("2026-03-10T09:00")` reads them in the *browser's*, so a merchant whose laptop is not in
 * the store's zone scheduled the campaign hours off while the confirmation banner — rendered in the
 * store's zone — read back a time they never typed. These cases pin the conversion against real
 * zones rather than against whatever zone this test process happens to run in.
 */

describe("a datetime-local value read in a store's zone", () => {
  it("means the same wall clock in the zone named, not in the one running the test", () => {
    // 09:00 in New York on a March morning is EDT, four hours behind UTC
    expect(zonedInputToIso("2026-03-10T09:00", "America/New_York")).toBe("2026-03-10T13:00:00.000Z");
    // and the same string is a different instant in every other zone
    expect(zonedInputToIso("2026-03-10T09:00", "Europe/London")).toBe("2026-03-10T09:00:00.000Z");
    expect(zonedInputToIso("2026-03-10T09:00", "Asia/Tokyo")).toBe("2026-03-10T00:00:00.000Z");
    expect(zonedInputToIso("2026-03-10T09:00", "UTC")).toBe("2026-03-10T09:00:00.000Z");
    // the bug this replaced: the browser's own parse, which answers with this process's zone
    expect(new Date("2026-03-10T09:00").toISOString()).not.toBe(zonedInputToIso("2026-03-10T09:00", "America/New_York"));
  });

  it("follows the zone's own summer time rather than a fixed offset", () => {
    // London is GMT in March and BST in July; the input string is identical
    expect(zonedInputToIso("2026-03-10T09:00", "Europe/London")).toBe("2026-03-10T09:00:00.000Z");
    expect(zonedInputToIso("2026-07-01T09:00", "Europe/London")).toBe("2026-07-01T08:00:00.000Z");
  });

  it("resolves the two hours a year that are missing or doubled instead of failing", () => {
    // 02:30 on the spring-forward night does not exist in New York: it lands an hour before the jump
    expect(zonedInputToIso("2026-03-08T02:30", "America/New_York")).toBe("2026-03-08T06:30:00.000Z");
    // 01:30 on the autumn night happens twice: the first of them
    expect(zonedInputToIso("2026-11-01T01:30", "America/New_York")).toBe("2026-11-01T05:30:00.000Z");
  });

  it("refuses anything that is not a datetime-local value", () => {
    for (const bad of ["", "   ", "2026-03-10", "tomorrow", "10/03/2026 09:00"]) {
      expect(zonedInputToIso(bad, "UTC")).toBeNull();
    }
  });

  it("round-trips, so reopening the dialog shows the time that was typed", () => {
    for (const zone of ["America/New_York", "Europe/London", "Asia/Tokyo", "UTC", "Pacific/Auckland"]) {
      for (const typed of ["2026-03-10T09:00", "2026-07-01T23:59", "2026-12-31T00:00"]) {
        expect(isoToZonedInput(zonedInputToIso(typed, zone), zone)).toBe(typed);
      }
    }
  });

  it("shows an instant as the wall clock of the zone asked for, and nothing for no instant", () => {
    expect(isoToZonedInput("2026-03-10T13:00:00.000Z", "America/New_York")).toBe("2026-03-10T09:00");
    expect(isoToZonedInput(new Date("2026-03-10T13:00:00.000Z"), "UTC")).toBe("2026-03-10T13:00");
    expect(isoToZonedInput(null, "UTC")).toBe("");
    expect(isoToZonedInput("not a date", "UTC")).toBe("");
  });

  it("falls back to UTC for a zone the runtime does not know, rather than throwing", () => {
    expect(zonedInputToIso("2026-03-10T09:00", "Mars/Olympus")).toBe("2026-03-10T09:00:00.000Z");
    expect(zonedInputToIso("2026-03-10T09:00", null)).toBe("2026-03-10T09:00:00.000Z");
  });
});
