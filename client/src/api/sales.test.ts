import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSessionState } from "../lib/auth";
import { ApiError, NetworkError } from "../lib/http";
import {
  fetchPastSales,
  HISTORY_PAGE_LIMIT,
  patchSalePaid,
  postSale,
  postSaleWithStatus,
  type Sale,
} from "./sales";

function saleResponse(): Sale {
  return {
    id: 7,
    daily_seq: 3,
    total_cents: 7000,
    payment: "cash",
    voided: 0,
    paid: 1,
    created_at: "2026-10-13 10:00:00",
    received_cents: 7500,
    change_cents: 500,
    items: [],
  };
}

type Captured = { url: string; init?: RequestInit };

let requests: Captured[] = [];

function installFetch(): void {
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return {
        ok: true,
        status: 200,
        json: async () => saleResponse(),
      } as Response;
    }),
  );
}

function lastBody(): string {
  const last = requests.at(-1);
  if (!last) throw new Error("no request captured");
  return String(last.init?.body);
}

describe("patchSalePaid", () => {
  beforeEach(() => {
    setSessionState("in");
    installFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setSessionState("unknown");
  });

  it("sends received_cents when a received amount is provided", async () => {
    await patchSalePaid(7, 1, 7500);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("/api/sales/7");
    expect(requests[0].init?.method).toBe("PATCH");
    expect(lastBody()).toBe('{"paid":1,"received_cents":7500}');
  });

  it("omits received_cents when no received amount is provided", async () => {
    await patchSalePaid(7, 1);
    expect(requests).toHaveLength(1);
    expect(lastBody()).toBe('{"paid":1}');
  });

  it("sends a provided received_cents of 0 (not treated as omitted)", async () => {
    await patchSalePaid(7, 1, 0);
    expect(lastBody()).toBe('{"paid":1,"received_cents":0}');
  });
});

describe("postSale idempotency key", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSessionState("unknown");
  });

  function stubPost(status: number) {
    requests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(url), init });
        return {
          ok: true,
          status,
          json: async () => saleResponse(),
        } as Response;
      }),
    );
  }

  it("sends client_key alongside {payment, items, paid}", async () => {
    stubPost(201);
    await postSale("cash", [{ menu_item_id: 1, qty: 1, variant: null }], 0, "abc-123_X");
    expect(JSON.parse(lastBody())).toEqual({
      payment: "cash",
      items: [{ menu_item_id: 1, qty: 1, variant: null }],
      paid: 0,
      client_key: "abc-123_X",
    });
  });

  it("omits a missing or malformed key", async () => {
    stubPost(201);
    await postSale("cash", [{ menu_item_id: 1, qty: 1 }]);
    expect(JSON.parse(lastBody())).not.toHaveProperty("client_key");
    await postSale("cash", [{ menu_item_id: 1, qty: 1 }], 0, "bad key!");
    expect(JSON.parse(lastBody())).not.toHaveProperty("client_key");
    await postSale("cash", [{ menu_item_id: 1, qty: 1 }], 0, "x".repeat(65));
    expect(JSON.parse(lastBody())).not.toHaveProperty("client_key");
  });

  it("reports a 200 answer to a keyed POST as a replay of the original sale", async () => {
    stubPost(201);
    expect(
      (await postSaleWithStatus("cash", [], 0, "key-1")).replayed,
    ).toBe(false);
    stubPost(200);
    const result = await postSaleWithStatus("cash", [], 0, "key-1");
    expect(result.replayed).toBe(true);
    expect(result.sale.id).toBe(7);
  });

  it("rejects a dropped connection with NetworkError, never a raw TypeError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(postSale("cash", [], 0, "key-1")).rejects.toBeInstanceOf(
      NetworkError,
    );
  });

  it("rejects a server refusal with ApiError carrying the status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: "menu item inactive" }),
      }) as Response),
    );
    const error = await postSale("cash", [], 0, "key-1").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(400);
    expect((error as ApiError).message).toBe("menu item inactive");
  });
});

describe("fetchPastSales paging", () => {
  beforeEach(() => {
    setSessionState("in");
    installFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setSessionState("unknown");
  });

  it("asks for the newest page with limit and no before_id", async () => {
    await fetchPastSales("2026-12-04");
    const url = new URL(requests[0].url, "http://localhost");
    expect(url.pathname).toBe("/api/sales");
    expect(url.searchParams.get("until")).toBe("2026-12-04 00:00:00");
    expect(url.searchParams.get("limit")).toBe(String(HISTORY_PAGE_LIMIT));
    expect(url.searchParams.has("before_id")).toBe(false);
    expect(HISTORY_PAGE_LIMIT).toBe(200);
  });

  it("asks for older rows below before_id", async () => {
    await fetchPastSales("2026-12-04", { beforeId: 501 });
    const url = new URL(requests[0].url, "http://localhost");
    expect(url.searchParams.get("before_id")).toBe("501");
    expect(url.searchParams.get("limit")).toBe("200");
  });
});
