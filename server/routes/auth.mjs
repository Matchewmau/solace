import {
  createSessionToken,
  sessionCookieOptions,
  verifySessionToken,
} from "../auth/session.mjs";
import { safeEqual } from "../http.mjs";

export function registerAuthRoutes(app, { config }) {
  const cookieName = config.sessionCookieName;

  app.get("/api/health", (req, res) => {
    res.json({ ok: true });
  });

  app.post("/api/auth/login", async (req, res) => {
    const { username, password } = req.body ?? {};
    if (!safeEqual(username, config.user) || !safeEqual(password, config.pass)) {
      return res.status(401).json({ ok: false, error: "invalid credentials" });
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
