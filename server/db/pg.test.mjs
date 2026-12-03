import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sslFor } from "./pg.mjs";

describe("sslFor", () => {
  it("trusts the bundled Supabase CA for Supabase hosts", () => {
    const ssl = sslFor(
      "postgresql://postgres.project:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres",
    );
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.ca).toMatch(/-----BEGIN CERTIFICATE-----/);
    expect(ssl.ca).toMatch(/-----END CERTIFICATE-----/);
    expect(new X509Certificate(ssl.ca).subject).toContain(
      "Supabase Root 2021 CA",
    );
  });

  it("verifies other remote Postgres hosts with the system CA store", () => {
    expect(sslFor("postgresql://user:pass@db.example.com:5432/solace")).toEqual({
      rejectUnauthorized: true,
    });
  });

  it("disables TLS only for localhost", () => {
    expect(sslFor("postgresql://user:pass@localhost:5432/solace")).toBe(false);
    expect(sslFor("postgresql://user:pass@127.0.0.1:5432/solace")).toBe(false);
  });

  it("refuses ssl overrides in the connection string", () => {
    expect(() =>
      sslFor("postgresql://u:p@aws-0.pooler.supabase.com:6543/postgres?sslmode=no-verify"),
    ).toThrow(/sslmode/);
    expect(() =>
      sslFor("postgresql://u:p@db.example.com/solace?sslrootcert=/tmp/x.pem"),
    ).toThrow(/sslrootcert/);
  });
});
