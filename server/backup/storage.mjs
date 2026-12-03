// Minimal Supabase Storage REST client for the nightly backup. Only the four
// calls the cron needs; no SDK dependency in the serverless bundle.
export function createStorageClient({ url, key, bucket, fetch: fetchImpl = globalThis.fetch }) {
  const base = `${url.replace(/\/+$/, "")}/storage/v1`;
  const headers = { apikey: key };
  // Legacy service_role keys are JWTs and go in Authorization too. New
  // sb_secret_ keys are not JWTs: the gateway accepts them via apikey only.
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;

  async function call(method, path, { body, contentType = "application/json", extra = {} } = {}) {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { ...headers, ...(body !== undefined ? { "Content-Type": contentType } : {}), ...extra },
      body,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, ok: res.ok, json };
  }

  function fail(step, result) {
    const detail = result.json?.message ?? result.json?.error ?? "";
    return new Error(`storage ${step} failed: HTTP ${result.status}${detail ? ` ${detail}` : ""}`);
  }

  return {
    async ensureBucket() {
      const found = await call("GET", `/bucket/${encodeURIComponent(bucket)}`);
      if (found.ok) {
        if (found.json?.public) throw new Error(`storage bucket ${bucket} is public; refusing to write backups to it`);
        return false;
      }
      const created = await call("POST", "/bucket", {
        body: JSON.stringify({ id: bucket, name: bucket, public: false }),
      });
      if (created.ok) return true;
      // A concurrent run may have created it in between.
      if (created.status === 409 || /already exists/i.test(created.json?.message ?? "")) return false;
      throw fail("create bucket", created);
    },

    async upload(name, text) {
      const result = await call("POST", `/object/${encodeURIComponent(bucket)}/${encodeURIComponent(name)}`, {
        body: text,
        extra: { "x-upsert": "true" },
      });
      if (!result.ok) throw fail("upload", result);
    },

    async list() {
      const names = [];
      const limit = 1000;
      for (let offset = 0; ; offset += limit) {
        const result = await call("POST", `/object/list/${encodeURIComponent(bucket)}`, {
          body: JSON.stringify({ prefix: "", limit, offset, sortBy: { column: "name", order: "asc" } }),
        });
        if (!result.ok || !Array.isArray(result.json)) throw fail("list", result);
        for (const entry of result.json) if (entry?.name) names.push(entry.name);
        if (result.json.length < limit) return names;
      }
    },

    async remove(names) {
      if (names.length === 0) return;
      const result = await call("DELETE", `/object/${encodeURIComponent(bucket)}`, {
        body: JSON.stringify({ prefixes: names }),
      });
      if (!result.ok) throw fail("delete", result);
    },
  };
}
