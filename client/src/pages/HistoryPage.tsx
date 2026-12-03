import { useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  fetchPastSales,
  HISTORY_PAGE_LIMIT,
  type SaleRow,
} from "../api/sales";
import { useBusinessDay } from "../lib/dates";
import { formatPeso } from "../lib/formatPeso";
import SaleDetailDialog from "../components/SaleDetailDialog";
import SalesTable, { sortSaleRows, type SalesSortKey } from "../components/SalesTable";
import {
  Box,
  Button,
  EmptyState,
  PageFrame,
  PageHeader,
  StatChip,
} from "../components/ui";

/** Rows per page in the history pager. */
const PAGE_SIZE = 20;

/** Filter buttons in the payment-method switch. */
const PAYMENT_OPTIONS = [
  { value: "all", label: "All" },
  { value: "cash", label: "Cash" },
  { value: "gcash", label: "GCash" },
] as const;

type PaymentOption = (typeof PAYMENT_OPTIONS)[number]["value"];

/** Live (non-voided) count and peso total for a set of rows. */
function liveCountTotal(rows: SaleRow[]): { count: number; total: number } {
  const live = rows.filter((row) => row.voided !== 1);
  return {
    count: live.length,
    total: live.reduce((sum, row) => sum + row.total_cents, 0),
  };
}

/**
 * Read-only past-sales ledger (everything before today's Manila business date).
 * No Mark paid, no Mark unpaid, no Void/Unvoid, no line editing — the
 * table is sortable but never alterable.
 *
 * Rows load from the server newest-first in pages of HISTORY_PAGE_LIMIT
 * (`limit` + `before_id`); "Load older sales" appears while the last page
 * came back full. The loaded rows are filtered on the client by an inclusive
 * From/To date range and an All/Cash/GCash payment switch, then sorted
 * newest-first (created_at DESC, id DESC) over the full filtered set before
 * paging; changing a filter snaps back to page 1.
 */
export default function HistoryPage() {
  const today = useBusinessDay();
  const historyQuery = useInfiniteQuery({
    queryKey: ["sales", "history", today],
    queryFn: ({ pageParam }) =>
      fetchPastSales(today, { limit: HISTORY_PAGE_LIMIT, beforeId: pageParam }),
    initialPageParam: undefined as number | undefined,
    // A full page means there may be more: continue below its smallest id.
    getNextPageParam: (lastPage) =>
      lastPage.length >= HISTORY_PAGE_LIMIT
        ? lastPage.reduce((min, row) => Math.min(min, row.id), Infinity)
        : undefined,
  });

  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [payment, setPayment] = useState<PaymentOption>("all");
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<SalesSortKey | null>(null);
  const [sortDir, setSortDir] = useState<1 | -1>(-1);
  const [selectedSaleId, setSelectedSaleId] = useState<number | null>(null);

  // Pages may overlap if a sale was deleted between loads; keep ids unique.
  const rows = useMemo(() => {
    const seen = new Set<number>();
    const out: SaleRow[] = [];
    for (const page of historyQuery.data?.pages ?? []) {
      for (const row of page) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(row);
      }
    }
    return out;
  }, [historyQuery.data]);
  const loadOlder = historyQuery.hasNextPage ? (
    <div className="flex flex-col items-start gap-2">
      <p className="text-sm text-muted">
        Showing the {rows.length} most recent past sales. Filters and totals
        cover loaded sales only.
      </p>
      <Button
        variant="outline"
        onClick={() => {
          void historyQuery.fetchNextPage();
        }}
        disabled={historyQuery.isFetchingNextPage}
      >
        {historyQuery.isFetchingNextPage ? "Loading older sales…" : "Load older sales"}
      </Button>
      {historyQuery.isFetchNextPageError ? (
        <p role="alert" className="text-sm text-danger">
          Could not load older sales.
        </p>
      ) : null}
    </div>
  ) : null;

  const filtered = useMemo(
    () =>
      rows.filter((row) => {
        const date = row.created_at.slice(0, 10);
        return (from === "" || date >= from) && (to === "" || date <= to);
      }),
    [rows, from, to],
  );

  // Rows of the selected payment method, sorted over the whole filtered
  // ledger (never just the visible page) and voided rows still listed.
  const paymentRows = useMemo(
    () =>
      filtered.filter(
        (row) => payment === "all" || row.payment === payment,
      ),
    [filtered, payment],
  );
  const sortedRows = useMemo(
    () =>
      sortKey === null
        ? sortSaleRows(paymentRows, "date", -1)
        : sortSaleRows(paymentRows, sortKey, sortDir),
    [paymentRows, sortKey, sortDir],
  );

  // Switch counts/totals and summary ignore voided rows per option.
  const optionCounts = useMemo(
    () => ({
      all: liveCountTotal(filtered),
      cash: liveCountTotal(
        filtered.filter((row) => row.payment === "cash"),
      ),
      gcash: liveCountTotal(
        filtered.filter((row) => row.payment === "gcash"),
      ),
    }),
    [filtered],
  );
  const paymentLive = useMemo(
    () => paymentRows.filter((row) => row.voided !== 1),
    [paymentRows],
  );

  const pageCount = Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const firstIndex = (currentPage - 1) * PAGE_SIZE;
  const lastIndex = Math.min(firstIndex + PAGE_SIZE, sortedRows.length);
  const visible = sortedRows.slice(firstIndex, firstIndex + PAGE_SIZE);

  const revenueCents = paymentLive.reduce((sum, row) => sum + row.total_cents, 0);
  const paidCount = paymentLive.filter((row) => row.paid === 1).length;
  const unpaidCount = paymentLive.filter((row) => row.paid !== 1).length;
  const averageCents =
    paymentLive.length > 0
      ? Math.round(revenueCents / paymentLive.length)
      : 0;

  function changeFrom(value: string) {
    setFrom(value);
    setPage(1);
  }

  function changeTo(value: string) {
    setTo(value);
    setPage(1);
  }

  function changePayment(value: PaymentOption) {
    setPayment(value);
    setPage(1);
  }

  function handleSort(key: SalesSortKey) {
    if (sortKey !== key) {
      // A new key starts descending (newest/largest first).
      setSortKey(key);
      setSortDir(-1);
    } else {
      setSortDir((dir) => (dir === -1 ? 1 : -1));
    }
  }

  function clearFilters() {
    setFrom("");
    setTo("");
    setPage(1);
  }

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader
          title="History"
          description="Past sales before today. Read-only: open a sale to see its receipt."
        />
        {historyQuery.isLoading ? (
          <p className="text-sm text-muted" aria-busy="true">
            Loading past sales…
          </p>
        ) : historyQuery.isError && historyQuery.data === undefined ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-base text-danger">
              Could not load past sales.
            </p>
            <Button
              variant="outline"
              onClick={() => {
                void historyQuery.refetch();
              }}
            >
              Try again
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <EmptyState message="No past sales yet. Settled days will appear here." />
        ) : (
          <div className="flex flex-col gap-4 sm:gap-6">
            <Box>
              <div className="flex flex-col gap-4">
                <div
                  role="group"
                  aria-label="Filter past sales"
                  className="grid grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap"
                >
                  <label className="label flex min-w-0 flex-col gap-1.5 text-sm text-muted">
                    From
                    <input
                      type="date"
                      aria-label="From date"
                      value={from}
                      onChange={(event) => changeFrom(event.target.value)}
                      className="field w-full min-w-0 sm:w-44"
                    />
                  </label>
                  <label className="label flex min-w-0 flex-col gap-1.5 text-sm text-muted">
                    To
                    <input
                      type="date"
                      aria-label="To date"
                      value={to}
                      onChange={(event) => changeTo(event.target.value)}
                      className="field w-full min-w-0 sm:w-44"
                    />
                  </label>
                  <Button
                    onClick={clearFilters}
                    className="col-span-2 sm:col-span-1"
                  >
                    Clear dates
                  </Button>
                </div>
                {filtered.length > 0 ? (
                  <div
                    role="group"
                    aria-label="Payment method"
                    className="grid grid-cols-3 gap-0.5 rounded-box bg-ink/[0.05] p-0.5 sm:inline-grid sm:w-fit"
                  >
                    {PAYMENT_OPTIONS.map((option) => {
                      const active = payment === option.value;
                      const counts = optionCounts[option.value];
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => changePayment(option.value)}
                          className={`press flex min-h-11 min-w-0 flex-col items-center justify-center rounded-[8px] px-2 py-1.5 text-center sm:px-4 ${
                            active
                              ? "bg-surface text-ink shadow-soft"
                              : "text-muted hover:text-ink"
                          }`}
                        >
                          <span className="text-sm font-semibold">
                            {option.label}
                          </span>{" "}
                          <span className="text-xs">
                            {`${counts.count} ${
                              counts.count === 1 ? "sale" : "sales"
                            } · ${formatPeso(counts.total)}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </Box>
            {filtered.length === 0 ? (
              <EmptyState message="No sales in this date range. Clear the dates to see the full ledger." />
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-4">
                  <StatChip
                    label="Sales"
                    value={`${paymentLive.length} ${
                      paymentLive.length === 1 ? "sale" : "sales"
                    }`}
                  />
                  <StatChip
                    label="Revenue"
                    value={formatPeso(revenueCents)}
                  />
                  <StatChip
                    label="Paid / unpaid"
                    value={`${paidCount} / ${unpaidCount}`}
                  />
                  <StatChip
                    label="Average sale"
                    value={formatPeso(averageCents)}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <p className="text-sm text-muted">
                    Newest first. Sort by any column header.
                    {filtered.some((row) => row.voided === 1)
                      ? " Voided sales are listed but not counted."
                      : ""}
                  </p>
                  <SalesTable
                    rows={visible}
                    label="Past sales"
                    onRowClick={(row) => setSelectedSaleId(row.id)}
                    sortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                    emptyMessage={
                      payment === "all"
                        ? "No sales in this date range."
                        : `No ${payment} sales in this date range.`
                    }
                  />
                </div>
                <footer className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-muted">
                    {paymentRows.length === 0
                      ? "Showing 0 of 0"
                      : `Showing ${firstIndex + 1}–${lastIndex} of ${paymentRows.length}`}
                  </p>
                  {paymentRows.length > 0 ? (
                    <div className="flex gap-2">
                      <Button
                        onClick={() => setPage(currentPage - 1)}
                        disabled={currentPage <= 1}
                      >
                        Previous
                      </Button>
                      <Button
                        onClick={() => setPage(currentPage + 1)}
                        disabled={currentPage >= pageCount}
                      >
                        Next
                      </Button>
                    </div>
                  ) : null}
                </footer>
              </>
            )}
            {loadOlder}
          </div>
        )}
        <SaleDetailDialog
          saleId={selectedSaleId}
          onClose={() => setSelectedSaleId(null)}
        />
      </PageFrame>
    </main>
  );
}
