// Node >= 24 bundles undici 7, whose Request type-checks init.signal. Vitest 3's
// jsdom environment swaps in jsdom's AbortController/AbortSignal but keeps
// Node's Request, so react-router data-router navigations
// (new Request(url, { signal })) reject and every navigating test renders
// nothing. Strip the jsdom signal for undici and re-expose it on the instance
// for react-router's abort checks. Test-only: browsers have one realm.
const NodeRequest = globalThis.Request;
globalThis.Request = class Request extends NodeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    const signal = init?.signal;
    if (signal instanceof AbortSignal) {
      const { signal: _jsdomSignal, ...rest } = init!;
      void _jsdomSignal;
      super(input, rest);
      Object.defineProperty(this, "signal", { value: signal });
    } else {
      super(input, init);
    }
  }
} as typeof Request;

export {};
