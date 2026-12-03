import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchSale,
  fetchSalesForDate,
  fetchSummary,
  patchSaleVoid,
  type SaleRow,
} from "../api/sales";
import { useBusinessDay } from "../lib/dates";
import { formatPeso } from "../lib/formatPeso";
import { useOrders } from "../store/orders";
import SaleDetailDialog from "../components/SaleDetailDialog";
import SalesTable from "../components/SalesTable";
import {
  Badge,
  Button,
  EmptyState,
  PageFrame,
  PageHeader,
  StatChip,
} from "../components/ui";

/** "Friday, 4 December" for the business date; falls back to the raw date. */
function formatDayLabel(date: string): string {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString("en-PH", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Today's sales page (Manila business day). Rows carry Void/Unvoid only — zero
 * Mark paid / Mark unpaid buttons: settlement lives exclusively in the
 * Order Details confirmation button on /pos.
 *
 * Each unpaid row carries a Reopen button: when a holding tab exists it is
 * selected, otherwise a tab bound to that sale is created, so orphaned
 * unpaid sales can still be settled via Order Details.
 */
export default function TodayPage() {
  const today = useBusinessDay();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const orders = useOrders((s) => s.orders);
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [selectedSaleId, setSelectedSaleId] = useState<number | null>(null);

  const summaryQuery = useQuery({
    queryKey: ["sales", "summary", today],
    queryFn: () => fetchSummary(today),
  });
  const todaySalesQuery = useQuery({
    queryKey: ["sales", "today", today],
    queryFn: () => fetchSalesForDate(today),
  });

  const rows = todaySalesQuery.data ?? [];
  const unpaid = rows.filter((row) => row.paid !== 1);
  const paid = rows.filter((row) => row.paid === 1);
  const paidTotal = paid
    .filter((row) => row.voided !== 1)
    .reduce((sum, row) => sum + row.total_cents, 0);

  // Readability strip uses only live rows (voided sales never count).
  const liveRows = rows.filter((row) => row.voided !== 1);
  const paidLive = liveRows.filter((row) => row.paid === 1);
  const unpaidLive = liveRows.filter((row) => row.paid !== 1);
  const summary = summaryQuery.data;
  const averageCents =
    liveRows.length > 0
      ? Math.round(
          liveRows.reduce((sum, row) => sum + row.total_cents, 0) /
            liveRows.length,
        )
      : summary !== undefined && summary.sale_count > 0
        ? Math.round(
            (summary.cash_total_cents + summary.gcash_total_cents) /
              summary.sale_count,
          )
        : 0;

  function countLabel(count: number, singular: string): string {
    return `${count} ${count === 1 ? singular : `${singular}s`}`;
  }

  function noteFor(row: SaleRow): string | null {
    const holder = orders.find((order) => order.sale?.id === row.id);
    return holder ? holder.label : null;
  }

  async function toggleVoid(row: SaleRow) {
    if (busyId !== null) return;
    setBusyId(row.id);
    setActionError("");
    try {
      await patchSaleVoid(row.id, row.voided === 1 ? 0 : 1);
      await queryClient.invalidateQueries({ queryKey: ["sales"] });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Void failed.");
    } finally {
      setBusyId(null);
    }
  }

  async function reopen(row: SaleRow) {
    if (busyId !== null) return;
    const held = useOrders.getState().orders.find((order) => order.sale?.id === row.id);
    if (held) {
      useOrders.getState().setActive(held.key);
      navigate("/pos");
      return;
    }
    setBusyId(row.id);
    setActionError("");
    try {
      const sale = await fetchSale(row.id);
      useOrders.getState().openSaleTab(sale);
      navigate("/pos");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Reopen failed.");
    } finally {
      setBusyId(null);
    }
  }

  function actions(row: SaleRow) {
    return (
      <>
        <Button
          variant="outline"
          ariaLabel={
            row.voided === 1 ? `Unvoid sale ${row.id}` : `Void sale ${row.id}`
          }
          onClick={() => void toggleVoid(row)}
          disabled={busyId !== null}
        >
          {row.voided === 1 ? "Unvoid" : "Void"}
        </Button>
        {row.paid !== 1 && row.voided !== 1 ? (
          <Button
            variant="outline"
            ariaLabel={`Reopen sale ${row.id}`}
            onClick={() => void reopen(row)}
            disabled={busyId !== null}
          >
            Reopen
          </Button>
        ) : null}
      </>
    );
  }

  const unpaidCount = unpaid.length;

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader
          eyebrow={formatDayLabel(today)}
          title="Today"
          description="Void corrections only. Settle orders in Order details on the POS."
        />
        {summaryQuery.data ? (
          <div className="flex flex-col gap-2 sm:gap-3">
            <div className="grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-4">
              <StatChip
                label="Cash"
                value={formatPeso(summaryQuery.data.cash_total_cents)}
              />
              <StatChip
                label="GCash"
                value={formatPeso(summaryQuery.data.gcash_total_cents)}
              />
              <StatChip
                label="Sales"
                value={`${summaryQuery.data.sale_count} ${
                  summaryQuery.data.sale_count === 1 ? "sale" : "sales"
                }${
                  summaryQuery.data.voided_count > 0
                    ? ` · ${summaryQuery.data.voided_count} voided`
                    : ""
                }`}
              />
              <StatChip
                label="Next order"
                value={`#${summaryQuery.data.next_order_number}`}
              />
            </div>
            <dl className="grid grid-cols-3 divide-x divide-line rounded-box border border-line bg-surface">
              <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5 sm:px-4">
                <dt className="label truncate text-xs text-muted">Paid sales</dt>
                <dd className="text-base font-semibold text-ok">
                  {countLabel(paidLive.length, "sale")}
                </dd>
              </div>
              <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5 sm:px-4">
                <dt className="label truncate text-xs text-muted">Unpaid sales</dt>
                <dd
                  className={`text-base font-semibold ${
                    unpaidLive.length > 0 ? "text-danger" : "text-ink"
                  }`}
                >
                  {countLabel(unpaidLive.length, "sale")}
                </dd>
              </div>
              <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5 sm:px-4">
                <dt className="label truncate text-xs text-muted">Average sale</dt>
                <dd className="text-base font-semibold">
                  {formatPeso(averageCents)}
                </dd>
              </div>
            </dl>
          </div>
        ) : summaryQuery.isLoading ? (
          <p className="text-sm text-muted" aria-busy="true">
            Loading today&apos;s summary…
          </p>
        ) : (
          <p role="alert" className="text-sm text-danger">
            Could not load today&apos;s summary.
          </p>
        )}
        {actionError !== "" ? (
          <p
            role="alert"
            className="rounded-box bg-danger-tint px-4 py-3 text-sm text-danger"
          >
            {actionError}
          </p>
        ) : null}
        {todaySalesQuery.isLoading ? (
          <p className="text-sm text-muted" aria-busy="true">
            Loading today&apos;s sales…
          </p>
        ) : todaySalesQuery.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-base text-danger">
              Could not load today&apos;s sales.
            </p>
            <Button
              variant="outline"
              onClick={() => {
                void todaySalesQuery.refetch();
              }}
            >
              Try again
            </Button>
          </div>
        ) : (
          <>
            <section aria-label="Unpaid today" className="flex flex-col gap-3">
              <h2 className="flex items-center gap-2 text-xl font-semibold">
                Unpaid
                <Badge tone={unpaidCount > 0 ? "danger" : "neutral"}>
                  {unpaidCount}
                </Badge>
              </h2>
              {unpaidCount === 0 ? (
                <EmptyState message="No unpaid sales. Every tab is settled." />
              ) : (
                <SalesTable
                  rows={unpaid}
                  label="Unpaid sales"
                  rowNote={noteFor}
                  renderActions={actions}
                  onRowClick={(row) => setSelectedSaleId(row.id)}
                  phoneDate={false}
                />
              )}
            </section>
            <section aria-label="Paid today" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h2 className="text-xl font-semibold">Paid today</h2>
                {paid.length > 0 ? (
                  <p className="text-sm text-muted">
                    Paid total{" "}
                    <span className="figure text-lg text-ink">
                      {formatPeso(paidTotal)}
                    </span>
                  </p>
                ) : null}
              </div>
              {paid.length === 0 ? (
                <EmptyState message="No paid sales yet. Settle an order on the POS to see it here." />
              ) : (
                <SalesTable
                  rows={paid}
                  label="Paid today sales"
                  rowNote={noteFor}
                  renderActions={actions}
                  onRowClick={(row) => setSelectedSaleId(row.id)}
                  phoneDate={false}
                />
              )}
            </section>
          </>
        )}
        <SaleDetailDialog
          saleId={selectedSaleId}
          onClose={() => setSelectedSaleId(null)}
        />
      </PageFrame>
    </main>
  );
}
