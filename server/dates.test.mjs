import { describe, expect, it } from "vitest";
import { manilaToday, nowStamp } from "./dates.mjs";

describe("Manila business time", () => {
  it("rolls the business day at 16:00 UTC (midnight in Manila)", () => {
    expect(manilaToday(new Date("2026-12-03T15:59:59Z"))).toBe("2026-12-03");
    expect(manilaToday(new Date("2026-12-03T16:00:00Z"))).toBe("2026-12-04");
  });

  it("stamps Manila wall time", () => {
    // 23:30 PHT sale lands on its own business day.
    expect(nowStamp(new Date("2026-12-04T15:30:00Z"))).toBe("2026-12-04 23:30:00");
    expect(nowStamp(new Date("2026-12-04T06:05:09Z"))).toBe("2026-12-04 14:05:09");
  });
});
