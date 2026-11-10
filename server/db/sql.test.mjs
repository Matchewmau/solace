import { describe, expect, it } from "vitest";
import { convertPlaceholders, isConstraintViolation } from "./sql.mjs";

describe("convertPlaceholders", () => {
  it("numbers plain placeholders in order", () => {
    expect(convertPlaceholders("select * from t where a = ? and b = ?"))
      .toBe("select * from t where a = $1 and b = $2");
  });

  it("ignores question marks inside single-quoted strings", () => {
    expect(convertPlaceholders("select '?' as q, id from t where id = ?"))
      .toBe("select '?' as q, id from t where id = $1");
  });

  it("ignores escaped quotes and double-quoted identifiers", () => {
    expect(
      convertPlaceholders(`select 'it''s ?', "weird?column" from t where x = ?`),
    ).toBe(`select 'it''s ?', "weird?column" from t where x = $1`);
  });

  it("ignores question marks in line and block comments", () => {
    expect(
      convertPlaceholders("select 1 -- why? because ?\nfrom t /* huh? */ where x = ?"),
    ).toBe("select 1 -- why? because ?\nfrom t /* huh? */ where x = $1");
  });
});

describe("isConstraintViolation", () => {
  it("recognizes Postgres class 23 errors", () => {
    for (const code of ["23505", "23503", "23514", "23502"]) {
      expect(isConstraintViolation({ code })).toBe(true);
    }
  });

  it("recognizes legacy SQLite errors and ignores others", () => {
    expect(isConstraintViolation({ code: "SQLITE_CONSTRAINT_UNIQUE" })).toBe(true);
    expect(isConstraintViolation({ code: "ECONNREFUSED" })).toBe(false);
    expect(isConstraintViolation(null)).toBe(false);
  });
});
