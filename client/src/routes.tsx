import { Suspense, lazy, type ReactNode } from "react";
import type { RouteObject } from "react-router-dom";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import InventoryPage from "./pages/InventoryPage";
import InventoryHistoryPage from "./pages/InventoryHistoryPage";
import PosPage from "./pages/PosPage";
import TodayPage from "./pages/TodayPage";
import HistoryPage from "./pages/HistoryPage";
import LoginPage from "./pages/LoginPage";
import { AuthedLayout } from "./components/AppHeader";
import { useAuth } from "./components/AuthProvider";
import { RouteFallback, SessionFallback } from "./components/RouteFallback";
import { NotFoundPage, RouteError } from "./components/RouteError";

/**
 * Binding route table for Tasks 7, 9–14.
 * /menu (Task 6) + /pos (Task 7) + /guide (Task 9) + /inventory (Task 10)
 * + /finance (Task 11) + /dashboard (Task 13) + /showcase (Task 14)
 * + /inventory/history (eager) + /finance/history (lazy with finance)
 * + /finance/{bills,expenses,payables,salaries,loans} (Task 15 drill-ins, lazy).
 * YAGNI — no placeholder pages for future routes.
 *
 * Chunk split (Task 14): motion/three weight must NOT land in the entry
 * chunk. The four motion routes (/menu, /guide, /finance, /dashboard)
 * and /showcase (which owns the lazy three.js scene) are React.lazy
 * route chunks; /finance/history rides the lazy finance chunk too.
 * /pos, /inventory, and /inventory/history stay eager so POS is boring
 * and instant. Every lazy boundary falls back to meaningful brand content,
 * never a spinner. This module (and everything it eagerly imports)
 * must stay motion/three-free — source-grep enforced.
 */

const MenuPage = lazy(() => import("./pages/MenuPage"));
const GuidePage = lazy(() => import("./pages/GuidePage"));
const FinancePage = lazy(() => import("./pages/FinancePage"));
const FinanceHistoryPage = lazy(() => import("./pages/FinanceHistoryPage"));
const FinanceBillsPage = lazy(() => import("./pages/FinanceBillsPage"));
const FinanceExpensesPage = lazy(() => import("./pages/FinanceExpensesPage"));
const FinancePayablesPage = lazy(() => import("./pages/FinancePayablesPage"));
const FinanceSalariesPage = lazy(() => import("./pages/FinanceSalariesPage"));
const FinanceLoansPage = lazy(() => import("./pages/FinanceLoansPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const ShowcasePage = lazy(() => import("./pages/ShowcasePage"));

function withBrandFallback(
  node: ReactNode,
  fallback: ReactNode,
): ReactNode {
  return <Suspense fallback={fallback}>{node}</Suspense>;
}

const MenuFallback = (
  <RouteFallback
    title="Menu"
    tagline="Everything on the register, by type. Tap an item to see its sales or edit it."
  />
);
const GuideFallback = (
  <RouteFallback
    title="Barista guide"
    tagline="Brew steps and ingredients for every drink."
  />
);
const FinanceFallback = (
  <RouteFallback
    title="Finance"
    tagline="Bills, expenses, and payables."
  />
);
const DashboardFallback = (
  <RouteFallback
    title="Dashboard"
    tagline="Month net, average day sale, dues, and best sellers."
  />
);
const ShowcaseFallbackRoute = (
  <RouteFallback
    title="Showcase"
    tagline="Warm espresso, quiet room. A slow-turning mark in brand ink and accent."
  />
);

export const routes: RouteObject[] = [
  {
    path: "/login",
    element: <LoginPage />,
    errorElement: <RouteError variant="screen" />,
  },
  {
    element: <RequireAuth />,
    errorElement: <RouteError variant="screen" />,
    children: [
      {
        element: <AuthedLayout />,
        children: [
          {
            // Render-time and lazy-chunk errors show inside the rail so
            // navigation keeps working (see RouteError).
            errorElement: <RouteError />,
            children: [
              { path: "/", element: <Navigate to="/dashboard" replace /> },
              {
                path: "/dashboard",
                element: withBrandFallback(<DashboardPage />, DashboardFallback),
              },
              { path: "/menu", element: withBrandFallback(<MenuPage />, MenuFallback) },
              { path: "/pos", element: <PosPage /> },
              { path: "/today", element: <TodayPage /> },
              { path: "/history", element: <HistoryPage /> },
              {
                path: "/guide",
                element: withBrandFallback(<GuidePage />, GuideFallback),
              },
              { path: "/inventory", element: <InventoryPage /> },
              { path: "/inventory/history", element: <InventoryHistoryPage /> },
              {
                path: "/finance",
                element: withBrandFallback(<FinancePage />, FinanceFallback),
              },
              {
                path: "/finance/history",
                element: withBrandFallback(
                  <FinanceHistoryPage />,
                  FinanceFallback,
                ),
              },
              {
                path: "/finance/bills",
                element: withBrandFallback(<FinanceBillsPage />, FinanceFallback),
              },
              {
                path: "/finance/expenses",
                element: withBrandFallback(
                  <FinanceExpensesPage />,
                  FinanceFallback,
                ),
              },
              {
                path: "/finance/payables",
                element: withBrandFallback(
                  <FinancePayablesPage />,
                  FinanceFallback,
                ),
              },
              {
                path: "/finance/salaries",
                element: withBrandFallback(
                  <FinanceSalariesPage />,
                  FinanceFallback,
                ),
              },
              {
                path: "/finance/loans",
                element: withBrandFallback(<FinanceLoansPage />, FinanceFallback),
              },
              {
                path: "/showcase",
                element: withBrandFallback(<ShowcasePage />, ShowcaseFallbackRoute),
              },
              { path: "*", element: <NotFoundPage /> },
            ],
          },
        ],
      },
    ],
  },
];

/**
 * Logged-out visits bounce to /login carrying the current location as
 * router state `from`, so login (or a 401 mid-shift) returns the user to the
 * page they were on. While the session is unknown — first probe or retrying
 * an unreachable server — the brand shell shows instead of a blank page.
 */
function RequireAuth() {
  const { loggedIn, ready, reconnecting, signedOut } = useAuth();
  const location = useLocation();
  if (!ready) return <SessionFallback reconnecting={reconnecting} />;
  if (!loggedIn) {
    // A deliberate Log out starts the next login fresh at the dashboard; only
    // an expired or revoked session returns the user to where they were.
    if (signedOut) return <Navigate to="/login" replace />;
    const from = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }
  return <Outlet />;
}
