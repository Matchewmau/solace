import { useState, type ComponentType } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "./AuthProvider";
import { BottomSheet } from "./BottomSheet";
import DueAlerts from "./DueAlerts";
import {
  BoxIcon,
  BookIcon,
  CartIcon,
  ChartIcon,
  CupIcon,
  GridIcon,
  LogoutIcon,
  MoreIcon,
  ReceiptIcon,
  WalletIcon,
  type IconProps,
} from "./icons";

type Tab = { name: string; to: string; Icon: ComponentType<IconProps> };

/**
 * Rail groups, in the order the cafe works: the overview, the counter, the
 * kitchen (what we sell and stock), and the money.
 */
const groups: Array<{ name: string; tabs: Tab[] }> = [
  {
    name: "Overview",
    tabs: [{ name: "Dashboard", to: "/dashboard", Icon: GridIcon }],
  },
  {
    name: "Counter",
    tabs: [
      { name: "POS", to: "/pos", Icon: CartIcon },
      { name: "Today", to: "/today", Icon: WalletIcon },
      { name: "History", to: "/history", Icon: ReceiptIcon },
    ],
  },
  {
    name: "Kitchen",
    tabs: [
      { name: "Menu", to: "/menu", Icon: CupIcon },
      { name: "Guide", to: "/guide", Icon: BookIcon },
      { name: "Inventory", to: "/inventory", Icon: BoxIcon },
    ],
  },
  {
    name: "Money",
    tabs: [{ name: "Finance", to: "/finance", Icon: ChartIcon }],
  },
];

/** The five phone targets: four links + the More trigger. */
const phoneTabs: Tab[] = [
  { name: "Dashboard", to: "/dashboard", Icon: GridIcon },
  { name: "POS", to: "/pos", Icon: CartIcon },
  { name: "Today", to: "/today", Icon: WalletIcon },
  { name: "Money", to: "/finance", Icon: ChartIcon },
];

/** Overflow pages kept off the phone bar, shown in the More sheet. */
const moreTabs: Tab[] = [
  { name: "History", to: "/history", Icon: ReceiptIcon },
  { name: "Menu", to: "/menu", Icon: CupIcon },
  { name: "Guide", to: "/guide", Icon: BookIcon },
  { name: "Inventory", to: "/inventory", Icon: BoxIcon },
];

function isTabActive(pathname: string, to: string): boolean {
  if (pathname === to) return true;
  return (to === "/finance" || to === "/inventory") && pathname.startsWith(to);
}

/**
 * Global side rail (md and up), viewport-fixed and full height so it never
 * scrolls away. Tablets (md) get a compact 80px icon rail with small labels
 * so the register keeps its width; desktops (lg) get the full 240px rail
 * with group names. Logo up top, due alerts and Log out pinned at the
 * bottom. The current page carries the crema pill. Motion/three-free.
 */
export function SideNav() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  async function onLogout() {
    await logout();
    navigate("/login", { replace: true });
  }

  return (
    <nav
      aria-label="Pages"
      className="fixed top-0 left-0 z-30 hidden h-screen w-20 shrink-0 flex-col gap-5 overflow-hidden bg-ink px-2 py-5 text-paper md:flex lg:w-60 lg:px-4"
    >
      <Link
        to="/dashboard"
        className="focus-paper mx-auto block shrink-0 rounded-box lg:mx-1"
      >
        <img
          src="/solace-logo.png"
          alt="Solace Cafe"
          width={480}
          height={244}
          className="h-auto w-14 rounded-[8px] lg:w-24"
        />
      </Link>
      <div className="flex w-full flex-col gap-4">
        {groups.map((group) => (
          <div key={group.name} className="flex flex-col gap-1">
            <p className="px-3 text-xs font-medium text-paper/45 max-lg:sr-only">
              {group.name}
            </p>
            {group.tabs.map(({ name, to, Icon: TabIcon }) => {
              const active = isTabActive(pathname, to);
              return (
                <Link
                  key={to}
                  to={to}
                  aria-current={active ? "page" : undefined}
                  className={`press focus-paper flex min-h-11 w-full shrink-0 items-center rounded-box font-semibold max-lg:flex-col max-lg:gap-1 max-lg:py-2 max-lg:text-[11px] lg:flex-row lg:gap-3 lg:px-3 lg:py-2.5 lg:text-[15px] ${
                    active
                      ? "bg-accent text-white"
                      : "text-paper/75 hover:bg-paper/10 hover:text-paper"
                  }`}
                >
                  <TabIcon className="h-5 w-5 shrink-0" />
                  {name}
                </Link>
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-auto flex w-full flex-col gap-1">
        <DueAlerts variant="rail" />
        <button
          type="button"
          onClick={() => void onLogout()}
          className="press focus-paper flex min-h-11 w-full shrink-0 items-center rounded-box font-semibold text-paper/60 hover:bg-paper/10 hover:text-paper max-lg:flex-col max-lg:gap-1 max-lg:py-2 max-lg:text-[11px] lg:flex-row lg:gap-3 lg:px-3 lg:py-2.5 lg:text-[15px]"
        >
          <LogoutIcon className="h-5 w-5 shrink-0" />
          Log out
        </button>
      </div>
    </nav>
  );
}

const phoneItemBase =
  "press relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold";
const phoneItemActive =
  "text-accent after:absolute after:inset-x-5 after:top-0 after:h-0.5 after:rounded-full after:bg-accent after:content-['']";
const phoneItemInactive = "text-muted hover:text-ink";

/**
 * Phone bottom nav (below md): Dashboard / POS / Today / Money inline, with
 * History / Menu / Guide / Inventory behind a "More pages" sheet. Sits at
 * `bottom-0` at `--bottom-nav-height` (safe-area aware); content and the POS
 * cart bar reserve the same offset.
 */
export function BottomNav() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreActive = moreTabs.some(({ to }) => isTabActive(pathname, to));

  async function onLogout() {
    setMoreOpen(false);
    await logout();
    navigate("/login", { replace: true });
  }

  return (
    <>
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-40 flex h-[var(--bottom-nav-height)] items-stretch border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        {phoneTabs.map(({ name, to, Icon: TabIcon }) => {
          const active = isTabActive(pathname, to);
          return (
            <Link
              key={to}
              to={to}
              aria-current={active ? "page" : undefined}
              className={`${phoneItemBase} ${
                active ? phoneItemActive : phoneItemInactive
              }`}
            >
              <TabIcon className="h-5 w-5" />
              {name}
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          className={`${phoneItemBase} ${
            moreActive || moreOpen ? phoneItemActive : phoneItemInactive
          }`}
        >
          <MoreIcon className="h-5 w-5" />
          More
        </button>
      </nav>
      <BottomSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        title="More pages"
      >
        <nav aria-label="More pages" className="grid grid-cols-2 gap-2">
          {moreTabs.map(({ name, to, Icon: TabIcon }) => {
            const active = isTabActive(pathname, to);
            return (
              <Link
                key={to}
                to={to}
                aria-current={active ? "page" : undefined}
                onClick={() => setMoreOpen(false)}
                className={`press flex min-h-14 items-center gap-3 rounded-box border px-3 text-sm font-semibold ${
                  active
                    ? "border-accent bg-accent-tint text-accent"
                    : "border-line bg-surface text-ink hover:bg-ink/[0.03]"
                }`}
              >
                <TabIcon className="h-5 w-5" />
                {name}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => void onLogout()}
            className="press col-span-2 flex min-h-11 items-center justify-center gap-2 rounded-box text-sm font-semibold text-muted hover:bg-ink/[0.04] hover:text-ink"
          >
            <LogoutIcon className="h-5 w-5" />
            Log out
          </button>
        </nav>
      </BottomSheet>
    </>
  );
}

export function AuthedLayout() {
  return (
    <div className="flex min-h-screen bg-paper text-ink">
      <SideNav />
      <div className="min-w-0 flex-1 pb-[var(--bottom-nav-height)] md:pb-0 md:pl-20 lg:pl-60">
        <Outlet />
      </div>
      <div className="md:hidden">
        <DueAlerts variant="phone" />
      </div>
      <BottomNav />
    </div>
  );
}
