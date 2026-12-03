import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchCategories,
  fetchItemTotals,
  fetchMenuItems,
  patchMenuItem,
  postMenuItem,
  type Category,
  type ItemTotals,
  type MenuItem,
  type MenuItemInput,
} from "../api/menu";
import { formatPeso } from "../lib/formatPeso";
import { sortCategories } from "../lib/sortCategories";
import { parseVariants } from "../lib/variants";
import {
  StaggerGroup,
  StaggerItem,
  StaggerList,
  StaggerSection,
} from "../components/motion";
import {
  Badge,
  Box,
  Button,
  EmptyState,
  PageFrame,
  PageHeader,
} from "../components/ui";
import { Dialog, DialogActions } from "../components/Dialog";
import { Field } from "../components/Field";

/** Page copy; keep MenuFallback in routes.tsx in step so lazy loading does not flash. */
const MENU_TITLE = "Menu";
const MENU_DESCRIPTION =
  "Everything on the register, by type. Tap an item to see its sales or edit it.";

interface ShowcaseProps {
  categories: Category[];
  items: MenuItem[];
}

/**
 * Case-insensitive substring match on the item name, scoped to the active
 * type. Mirrors the Guide browser so both pages filter the same way.
 */
export function filterMenuItems(
  items: MenuItem[],
  query: string,
  category: number | "all" = "all",
): MenuItem[] {
  const needle = query.trim().toLowerCase();
  return items.filter((item) => {
    if (category !== "all" && item.category_id !== category) return false;
    if (needle === "") return true;
    return item.name.toLowerCase().includes(needle);
  });
}

/** Sort one category's cards alphabetically without mutating the data. */
function sortMenuItems(items: MenuItem[]): MenuItem[] {
  return [...items].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id - b.id,
  );
}

function useOptionalQueryClient() {
  try {
    return useQueryClient();
  } catch {
    return null;
  }
}

export interface MenuItemDialogProps {
  categories: Category[];
  initial: MenuItem | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: MenuItemInput) => void;
}

/**
 * Owner Add/Edit form. Type is a select over existing categories only —
 * no on-the-fly creation. Price is entered in pesos and converted to
 * integer price_cents on submit. Variants are comma-separated and Food-only:
 * drinks are always iced, so a drink never carries choices and POS prompts
 * only for Food items that have them.
 */
export function MenuItemDialog({
  categories,
  initial,
  pending,
  error,
  onClose,
  onSubmit,
}: MenuItemDialogProps) {
  const isEdit = initial !== null;
  const [formError, setFormError] = useState<string | null>(null);
  const pricePesos =
    initial === null
      ? ""
      : initial.price_cents % 100 === 0
        ? String(initial.price_cents / 100)
        : (initial.price_cents / 100).toFixed(2);
  const variantsDefault = initial?.variants.join(", ") ?? "";
  const defaultCategoryId = initial?.category_id ?? categories[0]?.id ?? 0;
  const [categoryId, setCategoryId] = useState(defaultCategoryId);
  const isFood =
    categories.find((category) => category.id === categoryId)?.name === "Food";
  const title = isEdit ? `Edit ${initial.name}` : "Add menu item";

  return (
    <Dialog open onClose={onClose} title={title}>
      <form
        aria-label={isEdit ? `Edit ${initial.name} form` : "Add menu item form"}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const name = String(data.get("name") ?? "").trim();
          const category_id = Number(data.get("category_id"));
          const priceValue = Number(String(data.get("price") ?? ""));
          const variantsRaw = String(data.get("variants") ?? "");
          if (name === "") {
            setFormError("Enter a name.");
            return;
          }
          if (!Number.isFinite(category_id)) {
            setFormError("Choose a type.");
            return;
          }
          if (!categories.some((c) => c.id === category_id)) {
            setFormError("Choose a type.");
            return;
          }
          if (!Number.isFinite(priceValue) || priceValue < 0) {
            setFormError("Enter a valid price.");
            return;
          }
          setFormError(null);
          onSubmit({
            category_id,
            name,
            price_cents: Math.round(priceValue * 100),
            variants: isFood ? parseVariants(variantsRaw) : [],
          });
        }}
      >
        <Field label="Name">
          <input
            name="name"
            type="text"
            required
            defaultValue={initial?.name ?? ""}
            placeholder="e.g. Spanish Latte"
            aria-label="Name"
            className="field"
          />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Type">
            <select
              name="category_id"
              aria-label="Type"
              value={categoryId}
              onChange={(event) => setCategoryId(Number(event.target.value))}
              className="field"
            >
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Price (₱)">
            <input
              name="price"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              required
              defaultValue={pricePesos}
              placeholder="0"
              aria-label="Price"
              className="field"
            />
          </Field>
        </div>
        {isFood ? (
          <Field
            label="Variants"
            hint="Separate variants with commas, e.g. Fried, Steamed. POS will prompt for a choice when variants exist."
          >
            <input
              name="variants"
              type="text"
              defaultValue={variantsDefault}
              placeholder="Fried, Steamed"
              aria-label="Variants"
              className="field"
            />
          </Field>
        ) : null}
        {formError ?? error ? (
          <p
            role="alert"
            className="rounded-box bg-danger-tint px-3 py-2 text-sm text-danger"
          >
            {formError ?? error}
          </p>
        ) : null}
        <DialogActions className="mt-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={pending}>
            {isEdit ? "Save changes" : "Add item"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export interface ItemPopupProps {
  item: MenuItem;
  categoryName: string;
  onClose: () => void;
  onEdit: () => void;
  onToggleActive: () => void;
  togglePending: boolean;
  toggleError?: string | null;
}

/**
 * Owner details popup: name, type, price plus status plus all-time
 * totals, with Edit and Deactivate/Activate actions.
 */
export function ItemPopup({
  item,
  categoryName,
  onClose,
  onEdit,
  onToggleActive,
  togglePending,
  toggleError = null,
}: ItemPopupProps) {
  const [totals, setTotals] = useState<ItemTotals | null>(null);
  const [totalsLoading, setTotalsLoading] = useState(true);
  const [totalsError, setTotalsError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setTotalsLoading(true);
    setTotalsError(null);
    fetchItemTotals(item.id).then(
      (data) => {
        if (cancelled) return;
        setTotals(data);
        setTotalsLoading(false);
      },
      () => {
        if (cancelled) return;
        setTotalsError("Could not load totals.");
        setTotalsLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [item.id]);

  // The shared Dialog owns the contract: Escape / backdrop close, focus
  // trap, and focus restore to the card that opened it.
  return (
    <Dialog
      open
      onClose={onClose}
      title={item.name}
      closeLabel="Close"
      backdropTestId="menu-popup-backdrop"
    >
      <div className="flex flex-wrap items-center gap-2">
        {categoryName !== "" ? <Badge tone="accent">{categoryName}</Badge> : null}
        <Badge tone={item.active === 1 ? "ok" : "neutral"}>
          {item.active === 1 ? "Active" : "Inactive"}
        </Badge>
      </div>
      <p className="figure mt-3 text-3xl">{formatPeso(item.price_cents)}</p>
      <div className="mt-5 rounded-box border border-line bg-paper px-4 py-3">
        <p className="label mb-1.5 text-xs text-muted">All-time sales</p>
        {totalsLoading ? (
          <p className="text-sm text-muted" aria-busy="true">
            Loading totals…
          </p>
        ) : totalsError ? (
          <p role="alert" className="text-sm text-danger">
            {totalsError}
          </p>
        ) : totals ? (
          <div className="flex flex-col gap-1 text-sm">
            <p>Total sold: {totals.total_qty}</p>
            <p>Total revenue: {formatPeso(totals.total_revenue_cents)}</p>
          </div>
        ) : null}
      </div>
      {toggleError ? (
        <p
          role="alert"
          className="mt-4 rounded-box bg-danger-tint px-3 py-2 text-sm text-danger"
        >
          {toggleError}
        </p>
      ) : null}
      <DialogActions>
        <Button
          variant="outline"
          onClick={onToggleActive}
          disabled={togglePending}
        >
          {item.active === 1 ? "Deactivate" : "Activate"}
        </Button>
        <Button variant="primary" onClick={onEdit}>
          Edit
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * Item card: a compact name/price row on phones, a two-line card from `sm`.
 * Hairline border on surface; `card-interactive` adds the hover lift.
 */
const CARD_CLASS =
  "press flex h-full min-h-14 w-full items-center justify-between gap-3 rounded-box border border-line bg-surface px-4 py-3 text-left sm:min-h-24 sm:flex-col sm:items-start";

/**
 * Category filter chips. One horizontally scrolling row on phones (no
 * wrap, no page overflow); wraps from `md`. Selection is aria-pressed.
 */
function CategoryChips({
  categories,
  active,
  onChange,
}: {
  categories: Category[];
  active: number | "all";
  onChange: (value: number | "all") => void;
}) {
  const options: { value: number | "all"; label: string }[] = [
    { value: "all", label: "All" },
    ...categories.map((category) => ({
      value: category.id,
      label: category.name,
    })),
  ];
  return (
    <div
      role="group"
      aria-label="Category filter"
      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] sm:-mx-5 sm:px-5 md:flex-wrap md:overflow-visible"
    >
      {options.map((option) => {
        const selected = active === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
            className={`press min-h-11 shrink-0 whitespace-nowrap rounded-full border px-4 text-sm font-semibold ${
              selected
                ? "border-ink bg-ink text-paper"
                : "border-ink/15 bg-surface text-ink hover:border-ink/45"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

type DialogState = { mode: "add" } | { mode: "edit"; item: MenuItem } | null;

/**
 * Type-forward showcase with owner controls: Add opens MenuItemDialog,
 * item click opens ItemPopup with totals plus Edit and
 * Deactivate/Activate. Active items list first; inactive items are
 * reachable via the Show inactive affordance and render distinctly.
 */
export function MenuShowcase({ categories, items }: ShowcaseProps) {
  const queryClient = useOptionalQueryClient();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [popupItem, setPopupItem] = useState<MenuItem | null>(null);
  const [savePending, setSavePending] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [togglePending, setTogglePending] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<number | "all">("all");

  async function invalidateMenuItems() {
    try {
      await queryClient?.invalidateQueries({ queryKey: ["menu-items"] });
    } catch {
      // No provider in unit tests — mutations still resolve.
    }
  }

  async function handleAddSubmit(input: MenuItemInput) {
    setSavePending(true);
    setSaveError(null);
    try {
      await postMenuItem(input);
      setDialog(null);
      await invalidateMenuItems();
    } catch (err) {
      // Surface the server's {error} text when the API layer provided one.
      setSaveError(
        err instanceof Error && err.message !== ""
          ? err.message
          : "Could not save that item.",
      );
    } finally {
      setSavePending(false);
    }
  }

  async function handleEditSubmit(id: number, input: MenuItemInput) {
    setSavePending(true);
    setSaveError(null);
    try {
      await patchMenuItem(id, input);
      setDialog(null);
      await invalidateMenuItems();
    } catch (err) {
      setSaveError(
        err instanceof Error && err.message !== ""
          ? err.message
          : "Could not save those changes.",
      );
    } finally {
      setSavePending(false);
    }
  }

  async function handleToggleActive(item: MenuItem) {
    setTogglePending(true);
    setToggleError(null);
    try {
      await patchMenuItem(item.id, { active: item.active === 1 ? 0 : 1 });
      setPopupItem(null);
      await invalidateMenuItems();
    } catch (err) {
      setToggleError(
        err instanceof Error && err.message !== ""
          ? err.message
          : "Could not update that item.",
      );
    } finally {
      setTogglePending(false);
    }
  }

  const visible = filterMenuItems(
    items.filter((item) => item.active === 1),
    query,
    activeCategory,
  );
  const inactive = filterMenuItems(
    items.filter((item) => item.active !== 1),
    query,
    activeCategory,
  );
  const byCategory = new Map<number, MenuItem[]>();
  for (const item of visible) {
    const list = byCategory.get(item.category_id) ?? [];
    list.push(item);
    byCategory.set(item.category_id, list);
  }
  const inactiveByCategory = new Map<number, MenuItem[]>();
  for (const item of inactive) {
    const list = inactiveByCategory.get(item.category_id) ?? [];
    list.push(item);
    inactiveByCategory.set(item.category_id, list);
  }
  const groups = sortCategories(categories)
    .map((category) => ({
      category,
      rows: sortMenuItems(byCategory.get(category.id) ?? []),
    }))
    .filter((group) => group.rows.length > 0);
  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));

  const addButton = (
    <Button
      variant="primary"
      className="shrink-0"
      onClick={() => {
        setSaveError(null);
        setDialog({ mode: "add" });
      }}
    >
      Add item
    </Button>
  );

  return (
    <div className="flex flex-col gap-6">
      {categories.length === 0 || items.length === 0 ? (
        <EmptyState message="No items available">{addButton}</EmptyState>
      ) : (
        <>
          <Box className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by name"
                aria-label="Search drinks"
                className="field min-w-0 flex-1"
              />
              {addButton}
            </div>
            <CategoryChips
              categories={sortCategories(categories)}
              active={activeCategory}
              onChange={setActiveCategory}
            />
          </Box>
          {visible.length === 0 && inactive.length === 0 ? (
            <EmptyState message="No items found" />
          ) : (
            <>
              {groups.length > 0 ? (
                <StaggerGroup className="flex flex-col gap-6">
                  {groups.map(({ category, rows }) => (
                    <StaggerSection key={category.id}>
                      <Box title={category.name}>
                        <StaggerList className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
                          {rows.map((item) => (
                            <StaggerItem key={item.id} className="min-w-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setToggleError(null);
                                  setPopupItem(item);
                                }}
                                className={`card-interactive ${CARD_CLASS}`}
                              >
                                <span className="min-w-0 text-base font-medium leading-snug sm:text-lg">
                                  {item.name}
                                </span>
                                <span className="figure shrink-0 text-base text-accent">
                                  {formatPeso(item.price_cents)}
                                </span>
                              </button>
                            </StaggerItem>
                          ))}
                        </StaggerList>
                      </Box>
                    </StaggerSection>
                  ))}
                </StaggerGroup>
              ) : null}
              {inactive.length > 0 ? (
                <div className="flex flex-col gap-4">
                  <button
                    type="button"
                    onClick={() => setShowInactive((value) => !value)}
                    aria-expanded={showInactive}
                    className="press inline-flex min-h-11 items-center self-start rounded-box border border-ink/15 bg-surface px-4 text-sm font-semibold hover:border-ink/45"
                  >
                    {showInactive ? "Hide inactive" : "Show inactive"}
                  </button>
                  {showInactive ? (
                    <Box
                      title={`Inactive (${inactive.length})`}
                      description="Hidden from the register. Open one to activate it again."
                    >
                      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
                        {sortCategories(categories).flatMap((category) =>
                          sortMenuItems(
                            inactiveByCategory.get(category.id) ?? [],
                          ).map((item) => (
                            <li key={item.id} className="min-w-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setToggleError(null);
                                  setPopupItem(item);
                                }}
                                className={`card-interactive ${CARD_CLASS} text-muted`}
                              >
                                <span className="flex min-w-0 flex-wrap items-center gap-2 text-base sm:text-lg">
                                  {item.name}
                                  <Badge tone="neutral">Inactive</Badge>
                                </span>
                                <span className="figure shrink-0 text-base">
                                  {formatPeso(item.price_cents)}
                                </span>
                              </button>
                            </li>
                          )),
                        )}
                      </ul>
                    </Box>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </>
      )}
      {dialog !== null ? (
        <MenuItemDialog
          categories={categories}
          initial={dialog.mode === "edit" ? dialog.item : null}
          pending={savePending}
          error={saveError}
          onClose={() => {
            setDialog(null);
            setSaveError(null);
          }}
          onSubmit={(input) => {
            if (dialog.mode === "add") void handleAddSubmit(input);
            else void handleEditSubmit(dialog.item.id, input);
          }}
        />
      ) : null}
      {popupItem !== null && dialog === null ? (
        <ItemPopup
          item={popupItem}
          categoryName={categoryNameById.get(popupItem.category_id) ?? ""}
          onClose={() => {
            setPopupItem(null);
            setToggleError(null);
          }}
          onEdit={() => {
            setPopupItem(null);
            setSaveError(null);
            setToggleError(null);
            setDialog({ mode: "edit", item: popupItem });
          }}
          onToggleActive={() => void handleToggleActive(popupItem)}
          togglePending={togglePending}
          toggleError={toggleError}
        />
      ) : null}
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading menu">
      <div className="h-32 rounded-[var(--radius-panel)] border border-line bg-surface" />
      {[0, 1].map((section) => (
        <div
          key={section}
          className="flex flex-col gap-4 rounded-[var(--radius-panel)] border border-line bg-surface p-4 sm:p-5"
        >
          <div className="h-5 w-32 rounded-full bg-ink/[0.06]" />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
            {[0, 1, 2].map((card) => (
              <div key={card} className="h-14 rounded-box bg-ink/[0.04] sm:h-24" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function MenuPage() {
  const categoriesQuery = useQuery({
    queryKey: ["categories"],
    queryFn: fetchCategories,
  });
  const itemsQuery = useQuery({
    queryKey: ["menu-items"],
    queryFn: fetchMenuItems,
  });

  const isLoading = categoriesQuery.isLoading || itemsQuery.isLoading;
  const isError = categoriesQuery.isError || itemsQuery.isError;

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader title={MENU_TITLE} description={MENU_DESCRIPTION} />
        {isLoading ? (
          <LoadingSkeleton />
        ) : isError ? (
          <Box className="flex flex-col items-start gap-3">
            <p role="alert" className="text-base font-medium">
              Could not load the menu.
            </p>
            <Button
              variant="outline"
              onClick={() => {
                void categoriesQuery.refetch();
                void itemsQuery.refetch();
              }}
            >
              Try again
            </Button>
          </Box>
        ) : (
          <MenuShowcase
            categories={categoriesQuery.data ?? []}
            items={itemsQuery.data ?? []}
          />
        )}
      </PageFrame>
    </main>
  );
}
