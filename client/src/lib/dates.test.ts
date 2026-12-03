import { describe, expect, it } from "vitest";
import { manilaToday } from "./dates";

describe("manilaToday", () => {
  it("rolls over at midnight Manila (16:00 UTC), not UTC midnight", () => {
    expect(manilaToday(new Date("2026-12-03T15:59:59Z"))).toBe("2026-12-03");
    expect(manilaToday(new Date("2026-12-03T16:00:00Z"))).toBe("2026-12-04");
    // 7am Manila is still the previous UTC date; business day is already today.
    expect(manilaToday(new Date("2026-12-03T23:00:00Z"))).toBe("2026-12-04");
  });
});
