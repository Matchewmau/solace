import "express-async-errors";
import cookieParser from "cookie-parser";
import express from "express";
import { verifySessionToken } from "./auth/session.mjs";
import { sendError } from "./http.mjs";
import { registerAuthRoutes } from "./routes/auth.mjs";
import { registerBackupRoutes } from "./routes/backup.mjs";
import { registerBillsRoutes } from "./routes/bills.mjs";
import { registerDashboardRoutes } from "./routes/dashboard.mjs";
import { registerDueAlertsRoutes } from "./routes/due-alerts.mjs";
import { registerExpensesRoutes } from "./routes/expenses.mjs";
import { registerFinanceRoutes } from "./routes/finance.mjs";
import { registerLoansRoutes } from "./routes/loans.mjs";
import { registerMenuRoutes } from "./routes/menu.mjs";
import { registerOwnerRoutes } from "./routes/owner.mjs";
import { registerPayablesRoutes } from "./routes/payables.mjs";
import { registerRecipesRoutes } from "./routes/recipes.mjs";
import { registerSalariesRoutes } from "./routes/salaries.mjs";
import { registerSalesRoutes } from "./routes/sales.mjs";
import { registerStockRoutes } from "./routes/stock.mjs";

export function createApp({ db, config, fetch: fetchImpl = globalThis.fetch }) {
  const app = express();
  app.locals.db = db;
  app.locals.config = config;
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("X-Frame-Options", "DENY");
    res.set("Referrer-Policy", "no-referrer");
    // API responses carry payroll, loan and sales data: never cache them
    // (a shared POS device must not keep them after logout).
    res.set("Cache-Control", "no-store");
    res.set("Pragma", "no-cache");
    next();
  });
  // CSRF belt-and-braces on top of SameSite=Lax: every state-changing API
  // request must be JSON (a cross-site form or text/plain POST can't be).
  app.use("/api", (req, res, next) => {
    const mutating = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
    const length = Number(req.headers["content-length"] ?? 0);
    const hasBody = length > 0 || req.headers["transfer-encoding"] !== undefined;
    if (mutating && hasBody && !req.is("application/json")) {
      return sendError(res, 415, "content-type must be application/json");
    }
    next();
  });
  // inflate:false refuses compressed bodies (decompression-bomb DoS).
  app.use(express.json({ limit: "100kb", inflate: false }));
  app.use(cookieParser());

  // Public routes must be registered before the gate.
  registerAuthRoutes(app, { config, db });
  registerBackupRoutes(app, { db, config, fetch: fetchImpl });

  app.use("/api", async (req, res, next) => {
    const token = req.cookies?.[config.sessionCookieName];
    if (await verifySessionToken(token, config)) return next();
    return sendError(res, 401, "auth required");
  });

  // Domain routes go HERE: after the session gate, before the /api 404
  // handler. Never append them after app.use("/api", 404).
  registerMenuRoutes(app, { db });
  registerSalesRoutes(app, { db });
  registerRecipesRoutes(app, { db });
  registerStockRoutes(app, { db });
  registerBillsRoutes(app, { db });
  registerExpensesRoutes(app, { db });
  registerPayablesRoutes(app, { db });
  registerLoansRoutes(app, { db });
  registerSalariesRoutes(app, { db });
  registerDueAlertsRoutes(app, { db });
  registerDashboardRoutes(app, { db });
  registerFinanceRoutes(app, { db });
  registerOwnerRoutes(app, { db });

  app.use("/api", (req, res) => sendError(res, 404, "not found"));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === "entity.parse.failed") {
      return sendError(res, 400, "invalid json");
    }
    // body-parser client errors (413 too large, 415 encoding/charset...).
    const status = err?.status ?? err?.statusCode;
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      return sendError(res, status, err.expose ? err.message : "bad request");
    }
    // Log what identifies the failure, not whole driver error objects
    // (pg errors can embed row values in `detail`).
    console.error("unhandled error", {
      method: req.method,
      path: req.path,
      code: err?.code,
      message: err?.message,
    });
    return sendError(res, 500, "internal server error");
  });

  return app;
}
