import "express-async-errors";
import cookieParser from "cookie-parser";
import express from "express";
import { verifySessionToken } from "./auth/session.mjs";
import { sendError } from "./http.mjs";
import { registerAuthRoutes } from "./routes/auth.mjs";
import { registerBillsRoutes } from "./routes/bills.mjs";
import { registerDashboardRoutes } from "./routes/dashboard.mjs";
import { registerDueAlertsRoutes } from "./routes/due-alerts.mjs";
import { registerExpensesRoutes } from "./routes/expenses.mjs";
import { registerLoansRoutes } from "./routes/loans.mjs";
import { registerMenuRoutes } from "./routes/menu.mjs";
import { registerPayablesRoutes } from "./routes/payables.mjs";
import { registerRecipesRoutes } from "./routes/recipes.mjs";
import { registerSalariesRoutes } from "./routes/salaries.mjs";
import { registerSalesRoutes } from "./routes/sales.mjs";
import { registerStockRoutes } from "./routes/stock.mjs";

export function createApp({ db, config }) {
  const app = express();
  app.locals.db = db;
  app.locals.config = config;

  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("X-Frame-Options", "DENY");
    res.set("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(express.json());
  app.use(cookieParser());

  // Public routes must be registered before the gate.
  registerAuthRoutes(app, { config });

  app.use("/api", async (req, res, next) => {
    const token = req.cookies?.[config.sessionCookieName];
    if (await verifySessionToken(token, config)) return next();
    return sendError(res, 401, "auth required");
  });

  // Domain route registrations are inserted HERE by Tasks 7-14, before the
  // 404 handler. Never append them after app.use("/api", 404).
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

  app.use("/api", (req, res) => sendError(res, 404, "not found"));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === "entity.parse.failed") {
      return sendError(res, 400, "invalid json");
    }
    console.error(err);
    return sendError(res, 500, "internal server error");
  });

  return app;
}
