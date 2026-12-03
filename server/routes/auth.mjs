import {
  createSessionToken,
  sessionCookieOptions,
  verifySessionToken,
} from "../auth/session.mjs";
import { nowStamp } from "../dates.mjs";
import { safeEqual, sendError } from "../http.mjs";

// LOGIN THROTTLE RULING: attempts are recorded in login_attempts (shared by
// every serverless instance). Each attempt is recorded BEFORE the password is
// checked, so parallel requests see each other's rows and cannot all slip
// under the limit. More than PER_CLIENT attempts from one client IP within the
// window answers 429 until the window passes; a successful login clears that
// client's record. There is deliberately no global cap: one would let anyone
// lock the cafe out of its own login by failing from many addresses.
export const LOGIN_WINDOW_MINUTES = 15;
export const LOGIN_MAX_PER_CLIENT = 5;

// Vercel sets x-real-ip / x-forwarded-for itself; elsewhere fall back to the
// socket address. Used only to bucket throttle counts, never for trust.
export function clientIp(req) {
  const real = req.headers["x-real-ip"];
  if (typeof real === "string" && real !== "") return real;
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded !== "") {
    return forwarded.split(",")[0].trim();
  }
  return req.socket?.remoteAddress ?? "unknown";
}

function windowStart(now = new Date()) {
  return nowStamp(new Date(now.getTime() - LOGIN_WINDOW_MINUTES * 60_000));
}

export function registerAuthRoutes(app, { config, db }) {
  const cookieName = config.sessionCookieName;

  // Liveness + database reachability, for uptime monitors. No auth, no data.
  app.get("/api/health", async (req, res) => {
    if (!db) return res.json({ ok: true });
    try {
      await Promise.race([
        db.get("select 1 as ok"),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("db timeout")), 2_000),
        ),
      ]);
      res.json({ ok: true, db: "ok" });
    } catch {
      res.status(503).json({ ok: false, db: "unreachable" });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    const { username, password } = req.body ?? {};
    const key = `ip:${clientIp(req)}`;
    if (db) {
      await db.run(
        "INSERT INTO login_attempts (key, attempted_at) VALUES (?, ?)",
        [key, nowStamp()],
      );
      const { attempts } = await db.get(
        "SELECT COUNT(*)::int AS attempts FROM login_attempts WHERE key = ? AND attempted_at >= ?",
        [key, windowStart()],
      );
      if (attempts > LOGIN_MAX_PER_CLIENT) {
        res.set("Retry-After", String(LOGIN_WINDOW_MINUTES * 60));
        return sendError(res, 429, "too many attempts, try again later");
      }
    }
    if (!safeEqual(username, config.user) || !safeEqual(password, config.pass)) {
      if (db) {
        // Keep the table small: anything older than a day is irrelevant.
        await db.run("DELETE FROM login_attempts WHERE attempted_at < ?", [
          nowStamp(new Date(Date.now() - 24 * 60 * 60_000)),
        ]);
      }
      return res.status(401).json({ ok: false, error: "invalid credentials" });
    }
    if (db) {
      await db.run("DELETE FROM login_attempts WHERE key = ?", [key]);
    }
    const token = await createSessionToken(config);
    res.cookie(cookieName, token, sessionCookieOptions(config));
    return res.json({ ok: true });
  });

  app.post("/api/auth/logout", (req, res) => {
    res.clearCookie(cookieName, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: "lax",
      path: "/",
    });
    res.status(204).end();
  });

  app.get("/api/auth/session", async (req, res) => {
    const token = req.cookies?.[cookieName];
    res.json({ loggedIn: await verifySessionToken(token, config) });
  });
}
