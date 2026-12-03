import { useEffect, useState } from "react";

/**
 * BUSINESS TIME RULING: the cafe runs on Asia/Manila time (UTC+8, no DST).
 * The server stamps every sale/payment in Manila wall time, so the
 * YYYY-MM-DD prefix of a stamp is its business day. Never use
 * toISOString().slice(0, 10) for "today": that is the UTC date, which is
 * yesterday in Manila until 8am.
 */
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

export function manilaToday(now: Date = new Date()): string {
  return new Date(now.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * The current business day, re-checked every minute and whenever the tab
 * regains focus, so a till left open past midnight rolls over on its own.
 */
export function useBusinessDay(): string {
  const [day, setDay] = useState(() => manilaToday());
  useEffect(() => {
    const check = () => {
      const next = manilaToday();
      setDay((current) => (current === next ? current : next));
    };
    const timer = window.setInterval(check, 60_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return day;
}
