import { describe, expect, it } from "vitest";
import { sslFor } from "./pg.mjs";

describe("sslFor", () => {
  it("verifies certificates for remote Postgres hosts", () => {
    expect(
      sslFor(
        "postgresql://postgres.project:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
      ),
    ).toEqual({ rejectUnauthorized: true });
  });

  it("disables TLS only for localhost", () => {
    expect(sslFor("postgresql://user:pass@localhost:5432/solace")).toBe(false);
    expect(sslFor("postgresql://user:pass@127.0.0.1:5432/solace")).toBe(false);
  });
});
