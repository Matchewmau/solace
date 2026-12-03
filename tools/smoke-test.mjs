// Usage:
//   node tools/smoke-test.mjs https://your-app.vercel.app
//   node tools/smoke-test.mjs https://your-app.vercel.app --write
// Env: SOLACE_USER, SOLACE_PASS (for production:
//   node --env-file=.env.production.local tools/smoke-test.mjs <url>).
// Without --write it only reads. With --write it creates one unpaid cash sale,
// checks it, then deletes it; that uses up one Order # for the day, so on
// production run --write only while the cafe is closed.

const base = (process.argv[2] ?? process.env.SOLACE_URL ?? "").replace(/\/$/, "");
const write = process.argv.includes("--write");
if (!base) {
  console.error("usage: node tools/smoke-test.mjs <base-url> [--write]");
  process.exit(1);
}
const user = process.env.SOLACE_USER;
const pass = process.env.SOLACE_PASS;
if (!user || !pass) {
  console.error("SOLACE_USER and SOLACE_PASS are required");
  process.exit(1);
}

let cookie = "";
async function call(path, init = {}) {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("Cookie", cookie);
  const res = await fetch(`${base}${path}`, { ...init, headers });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  return res;
}

const checks = [];
function check(name, condition, detail = "") {
  checks.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

const health = await call("/api/health");
check("health", health.status === 200 && (await health.json()).ok === true);

const login = await call("/api/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: user, password: pass }),
});
check("login", login.status === 200 && cookie.includes("solace_session="));

const session = await call("/api/auth/session");
check("session", session.status === 200 && (await session.json()).loggedIn === true);

const categories = await call("/api/categories");
check("categories", categories.status === 200 && Array.isArray(await categories.json()));

const menu = await call("/api/menu_items?active=1");
const menuRows = menu.status === 200 ? await menu.json() : [];
check("menu", menuRows.length > 0, `${menuRows.length} active items`);

const dashboard = await call("/api/dashboard");
check("dashboard", dashboard.status === 200);

if (write) {
  const item = menuRows[0];
  const sale = await call("/api/sales", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      payment: "cash",
      items: [{ menu_item_id: item.id, qty: 1 }],
    }),
  });
  const saleBody = sale.status === 201 ? await sale.json() : null;
  check(
    "cash sale",
    sale.status === 201 && saleBody.total_cents === item.price_cents,
    `sale ${saleBody?.id ?? "?"}`,
  );
  if (saleBody) {
    const summary = await call(
      // The business day is Asia/Manila (UTC+8, no DST).
      `/api/sales/summary?date=${new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)}`,
    );
    check("today summary", summary.status === 200 && (await summary.json()).sale_count >= 1);
    const fetched = await call(`/api/sales/${saleBody.id}`);
    check("sale fetch", fetched.status === 200 && (await fetched.json()).items.length === 1);
    const deleted = await call(`/api/sales/${saleBody.id}`, { method: "DELETE" });
    check("sale cleanup", deleted.status === 204);
  }
}

const logout = await call("/api/auth/logout", { method: "POST" });
check("logout", logout.status === 204);

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
if (failed.length > 0) process.exit(1);
