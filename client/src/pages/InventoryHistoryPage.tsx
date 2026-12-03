import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  fetchMovements,
  MOVEMENT_LABELS,
  type StockMovement,
} from "../api/stock";
import DataTable, { type Column } from "../components/DataTable";
import { TABLE_PANEL } from "../components/tableStyles";
import { Button, EmptyState, PageFrame, PageHeader } from "../components/ui";

/** Left chevron for the back link (decorative). */
function BackGlyph() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M10 3.5L5.5 8l4.5 4.5" />
    </svg>
  );
}

/** Signed change: "+20" in ok green, "-5" in danger red. */
function formatDelta(delta: number) {
  return (
    <span
      className={`font-semibold ${
        delta > 0 ? "text-ok" : delta < 0 ? "text-danger" : "text-ink"
      }`}
    >
      {delta > 0 ? `+${delta}` : String(delta)}
    </span>
  );
}

/**
 * Dedicated movement history for one stock item (?item=<id>).
 * Owns the ledger read so InventoryPage stays a counts-and-controls list.
 * Motion-free: this route is eager (see the routes.tsx chunk-split note).
 */
export default function InventoryHistoryPage() {
  const [params] = useSearchParams();
  const raw = params.get("item");
  const itemId = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;

  const movementsQuery = useQuery({
    queryKey: ["stock-movements", itemId],
    queryFn: () => fetchMovements(itemId as number),
    enabled: itemId !== null,
  });

  const columns: Column<StockMovement>[] = [
    {
      key: "reason",
      label: "Reason",
      render: (movement) => MOVEMENT_LABELS[movement.reason],
      className: "font-medium",
      cardClassName: "max-md:col-start-1 max-md:row-start-1",
    },
    {
      key: "item",
      label: "Item",
      render: (movement) =>
        movement.item_name
          ? `${movement.item_name}${movement.item_unit ? ` · ${movement.item_unit}` : ""}`
          : "—",
    },
    {
      key: "change",
      label: "Change",
      align: "right",
      render: (movement) => formatDelta(movement.delta),
      className: "whitespace-nowrap",
      cardClassName: "max-md:col-start-2 max-md:row-start-1 max-md:text-right",
    },
    {
      key: "note",
      label: "Note",
      render: (movement) =>
        movement.note && movement.note !== "" ? movement.note : "—",
      className: "text-muted",
      cardClassName: "max-md:col-start-1 max-md:row-start-2 max-md:min-w-0 max-md:text-sm",
    },
    {
      key: "date",
      label: "Date",
      sortable: true,
      value: (movement) => movement.created_at,
      render: (movement) => movement.created_at,
      className: "whitespace-nowrap text-muted",
      cardClassName:
        "max-md:col-start-2 max-md:row-start-2 max-md:text-right max-md:text-xs",
    },
  ];

  const movements = movementsQuery.data ?? [];
  const itemName = movements.find((m) => m.item_name)?.item_name ?? null;

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader
          eyebrow={
            <Link
              to="/inventory"
              aria-label="Back to inventory"
              className="-ml-1 inline-flex min-h-11 items-center gap-1 rounded-box px-1 text-sm font-medium text-muted hover:text-ink"
            >
              <BackGlyph />
              Inventory
            </Link>
          }
          title={itemName ? `${itemName} history` : "Inventory history"}
          description={
            itemId === null
              ? "Stock movements ledger."
              : itemName
                ? `Every stock movement recorded for ${itemName}.`
                : `Movements for item #${itemId}.`
          }
        />
        {itemId === null ? (
          <p role="alert" className="text-base text-danger">
            Unknown item.
          </p>
        ) : movementsQuery.isLoading ? (
          <p className="text-sm text-muted" aria-busy="true">
            Loading history…
          </p>
        ) : movementsQuery.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-base text-danger">
              Could not load history.
            </p>
            <Button
              variant="outline"
              onClick={() => {
                void movementsQuery.refetch();
              }}
            >
              Try again
            </Button>
          </div>
        ) : movements.length === 0 ? (
          <EmptyState message="No movements recorded." />
        ) : (
          <div className={TABLE_PANEL}>
            <DataTable
              label="Movement history"
              columns={columns}
              rows={movements}
              rowKey={(movement) => movement.id}
              emptyMessage="No movements recorded."
              card={{ row: "max-md:grid-cols-[minmax(0,1fr)_auto]" }}
            />
          </div>
        )}
      </PageFrame>
    </main>
  );
}
