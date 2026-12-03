import { useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteRecipe,
  fetchRecipe,
  fetchRecipes,
  patchRecipe,
  postRecipe,
  type Recipe,
  type RecipeDetail,
  type RecipeInput,
  type RecipeLine,
  type RecipeLineInput,
} from "../api/recipes";
import {
  fetchCategories,
  fetchMenuItems,
  type Category,
  type MenuItem,
} from "../api/menu";
import { sortCategories } from "../lib/sortCategories";
import { canonicalUnit } from "../lib/units";
import { StaggerGroup, StaggerItem, StaggerList, StaggerSection } from "../components/motion";
import {
  Box,
  Button,
  EmptyState,
  PageFrame,
  PageHeader,
} from "../components/ui";
import { Dialog, DialogActions } from "../components/Dialog";
import { Field } from "../components/Field";
import { UnitSelect } from "../components/UnitSelect";

/**
 * Case-insensitive substring match on the drink name, scoped to the
 * active type via the recipe's linked menu item category.
 */
export function filterRecipes(
  recipes: Recipe[],
  query: string,
  category: number | "all" = "all",
  categoryByMenuItemId?: Map<number, number>,
): Recipe[] {
  const needle = query.trim().toLowerCase();
  return recipes.filter((recipe) => {
    if (category !== "all") {
      const recipeCategory = categoryByMenuItemId?.get(recipe.menu_item_id);
      if (recipeCategory !== category) return false;
    }
    if (needle === "") return true;
    return recipe.menu_item_name.toLowerCase().includes(needle);
  });
}

export function formatLine(line: RecipeLine): string {
  if (line.qty === null || line.qty === undefined) return line.ingredient;
  const unit = canonicalUnit(line.unit);
  const amount = unit ? `${line.qty} ${unit}` : String(line.qty);
  return `${line.ingredient} — ${amount}`;
}

/**
 * Card hint derived from the list payload. The list endpoint carries the
 * brew steps but not the ingredient lines, so the count of non-empty
 * steps is the per-card secondary hint.
 */
function stepHint(steps: string): string {
  const count = steps.split("\n").filter((line) => line.trim() !== "").length;
  return `${count} ${count === 1 ? "step" : "steps"}`;
}

/** Sort one category's recipe cards alphabetically without mutating the data. */
function sortRecipes(recipes: Recipe[]): Recipe[] {
  return [...recipes].sort(
    (a, b) => a.menu_item_name.localeCompare(b.menu_item_name) || a.id - b.id,
  );
}

/** Page copy; keep GuideFallback in routes.tsx in step so lazy loading does not flash. */
const GUIDE_TITLE = "Barista guide";
const GUIDE_DESCRIPTION = "Brew steps and ingredients for every drink.";

/**
 * Recipe card: a compact name/steps row on phones, a two-line card from
 * `sm`. Hairline border on surface; the selected drink takes the accent.
 */
const CARD_CLASS =
  "press flex h-full min-h-14 w-full items-center justify-between gap-3 rounded-box border px-4 py-3 text-left sm:min-h-24 sm:flex-col sm:items-start";

/**
 * Category filter chips. One horizontally scrolling row on phones (no
 * wrap, no page overflow); wraps from `md`. Selection is aria-pressed.
 * Mirrors the Menu page chips.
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

interface BrowserProps {
  recipes: Recipe[];
  categories: Category[];
  activeCategory: number | "all";
  onCategoryChange: (value: number | "all") => void;
  categoryByMenuItemId: Map<number, number>;
  query: string;
  onQueryChange: (value: string) => void;
  selectedId: number | null;
  onSelect: (id: number) => void;
  /** Optional action (the Add button) beside the search box. */
  action?: ReactNode;
}

function LoadingSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading guide">
      <div className="h-32 rounded-[var(--radius-panel)] border border-line bg-surface" />
      <div className="flex flex-col gap-4 rounded-[var(--radius-panel)] border border-line bg-surface p-4 sm:p-5">
        <div className="h-5 w-32 rounded-full bg-ink/[0.06]" />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
          {[0, 1, 2].map((card) => (
            <div key={card} className="h-14 rounded-box bg-ink/[0.04] sm:h-24" />
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Pure list + type filter + search browser over mocked-or-fetched recipes.
 * The toolbar `Box` mirrors POS: `All` plus each drink type in the shared
 * `sortCategories` order (Food never lists) over the `Search drinks` input.
 * Matches render as Menu-style category boxes, one recipe row per drink;
 * the selected drink's detail is fetched by id (see GuidePage).
 */
export function GuideBrowser({
  recipes,
  categories,
  activeCategory,
  onCategoryChange,
  categoryByMenuItemId,
  query,
  onQueryChange,
  selectedId,
  onSelect,
  action,
}: BrowserProps) {
  const filtered = filterRecipes(
    recipes,
    query,
    activeCategory,
    categoryByMenuItemId,
  );
  const groups = sortCategories(categories)
    .map((category) => ({
      category,
      rows: sortRecipes(
        filtered.filter(
          (recipe) =>
            categoryByMenuItemId.get(recipe.menu_item_id) === category.id,
        ),
      ),
    }))
    .filter((group) => group.rows.length > 0);
  return (
    <div className="flex flex-col gap-6">
      <Box className="flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search drinks"
            aria-label="Search drinks"
            className="field min-w-0 flex-1"
          />
          {action}
        </div>
        <CategoryChips
          categories={categories}
          active={activeCategory}
          onChange={onCategoryChange}
        />
      </Box>
      {filtered.length === 0 ? (
        <EmptyState message="No drinks found" />
      ) : (
        <StaggerGroup className="flex flex-col gap-6">
          {groups.map(({ category, rows }) => (
            <StaggerSection key={category.id}>
              <Box title={category.name}>
                <StaggerList className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
                  {rows.map((recipe) => (
                    <StaggerItem key={recipe.id} className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelect(recipe.id)}
                        aria-pressed={recipe.id === selectedId}
                        aria-label={recipe.menu_item_name}
                        className={`${CARD_CLASS} ${
                          recipe.id === selectedId
                            ? "border-accent bg-accent-tint"
                            : "card-interactive border-line bg-surface"
                        }`}
                      >
                        <span className="min-w-0 text-base font-medium leading-snug sm:text-lg">
                          {recipe.menu_item_name}
                        </span>
                        <span className="shrink-0 text-sm text-muted">
                          {stepHint(recipe.steps)}
                        </span>
                      </button>
                    </StaggerItem>
                  ))}
                </StaggerList>
              </Box>
            </StaggerSection>
          ))}
        </StaggerGroup>
      )}
    </div>
  );
}

interface RowState {
  id: number;
  ingredient: string;
  qty: string;
  unit: string;
}

let nextRowId = 0;

function rowFromLine(line: RecipeLine): RowState {
  return {
    id: nextRowId++,
    ingredient: line.ingredient,
    qty: line.qty === null || line.qty === undefined ? "" : String(line.qty),
    unit: canonicalUnit(line.unit),
  };
}

function emptyRow(): RowState {
  return { id: nextRowId++, ingredient: "", qty: "", unit: "" };
}

export interface GuideFormProps {
  /** Drink items without guides — the Add picker. Ignored when editing. */
  drinks: MenuItem[];
  initial: RecipeDetail | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: RecipeInput) => void;
}

/**
 * Owner Add/Edit guide form on the shared `Dialog` primitive (focus trap,
 * Escape, backdrop close and focus restore all live there). The linked
 * drink comes from the picker on Add (drinks without guides only — the
 * menu row must exist first) and is fixed while editing (no relinking).
 * Steps plus ingredient rows carry the recipe; qty/unit are optional, so a
 * bare ingredient saves and displays as a plain description line. Rows
 * stack on phone.
 */
export function GuideForm({
  drinks,
  initial,
  pending,
  error,
  onClose,
  onSubmit,
}: GuideFormProps) {
  const isEdit = initial !== null;
  const [formError, setFormError] = useState<string | null>(null);
  const [steps, setSteps] = useState(initial?.steps ?? "");
  const [drinkId, setDrinkId] = useState(
    drinks[0] ? String(drinks[0].id) : "",
  );
  const [rows, setRows] = useState<RowState[]>(() =>
    initial && initial.lines.length > 0
      ? initial.lines.map(rowFromLine)
      : [emptyRow()],
  );

  function updateRow(id: number, patch: Partial<Omit<RowState, "id">>) {
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (steps.trim() === "") {
      setFormError("Enter brew steps.");
      return;
    }
    let menuItemId: number;
    if (initial === null) {
      menuItemId = Number(drinkId);
      if (!drinks.some((drink) => drink.id === menuItemId)) {
        setFormError("Choose a drink.");
        return;
      }
    } else {
      menuItemId = initial.menu_item_id;
    }
    const lines: RecipeLineInput[] = [];
    for (const row of rows) {
      const ingredient = row.ingredient.trim();
      if (ingredient === "") continue;
      const qtyRaw = row.qty.trim();
      let qty: number | null = null;
      if (qtyRaw !== "") {
        qty = Number(qtyRaw);
        if (!Number.isFinite(qty) || qty < 0) {
          setFormError("Enter a valid quantity.");
          return;
        }
      }
      const unit = row.unit.trim();
      lines.push({ ingredient, qty, unit: unit === "" ? null : unit });
    }
    setFormError(null);
    onSubmit({ menu_item_id: menuItemId, steps: steps.trim(), lines });
  }

  return (
    <Dialog open onClose={onClose} title={isEdit ? "Edit recipe" : "Add recipe"}>
      <form
        aria-label={isEdit ? "Edit recipe form" : "Add recipe form"}
        className="flex flex-col gap-4"
        onSubmit={handleSubmit}
      >
        {isEdit ? (
          <p className="text-sm text-muted">
            Drink:{" "}
            <span className="font-semibold text-ink">
              {initial.menu_item_name}
            </span>
          </p>
        ) : (
          <Field
            label="Drink"
            hint={
              drinks.length === 0
                ? "Every drink already has a guide. Add a drink on the Menu page first."
                : undefined
            }
          >
            <select
              value={drinkId}
              onChange={(event) => setDrinkId(event.target.value)}
              aria-label="Drink"
              className="field"
            >
              {drinks.map((drink) => (
                <option key={drink.id} value={drink.id}>
                  {drink.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Steps" hint="One step per line.">
          <textarea
            value={steps}
            onChange={(event) => setSteps(event.target.value)}
            required
            rows={4}
            placeholder={"1. …\n2. …"}
            aria-label="Steps"
            className="field"
          />
        </Field>
        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="mb-1.5 text-sm font-medium">Ingredients</legend>
          {rows.map((row, index) => (
            <div
              key={row.id}
              className="grid grid-cols-1 gap-3 rounded-box border border-line p-3 sm:grid-cols-[1fr_5rem_7rem_auto] sm:items-end sm:gap-2 sm:border-0 sm:p-0"
            >
              <Field label="Ingredient">
                <input
                  type="text"
                  value={row.ingredient}
                  onChange={(event) =>
                    updateRow(row.id, { ingredient: event.target.value })
                  }
                  placeholder="Ingredient or description"
                  aria-label={`Ingredient ${index + 1}`}
                  className="field"
                />
              </Field>
              <Field label="Qty">
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={row.qty}
                  onChange={(event) =>
                    updateRow(row.id, { qty: event.target.value })
                  }
                  placeholder="Qty"
                  aria-label={`Qty ${index + 1}`}
                  className="field"
                />
              </Field>
              <Field label="Unit">
                <UnitSelect
                  value={row.unit}
                  onChange={(unit) => updateRow(row.id, { unit })}
                  ariaLabel={`Unit ${index + 1}`}
                />
              </Field>
              <Button
                variant="danger"
                ariaLabel={`Remove ingredient ${index + 1}`}
                className="sm:w-11 sm:px-0"
                onClick={() =>
                  setRows((current) =>
                    current.filter((candidate) => candidate.id !== row.id),
                  )
                }
              >
                <span className="sm:hidden">Remove</span>
                <span aria-hidden="true" className="hidden text-lg sm:inline">
                  &minus;
                </span>
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            className="self-start"
            onClick={() => setRows((current) => [...current, emptyRow()])}
          >
            Add ingredient
          </Button>
          <p className="text-xs text-muted">
            Qty and unit are optional — leave both blank to save a plain
            description line.
          </p>
        </fieldset>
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
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            disabled={!isEdit && drinks.length === 0}
          >
            {isEdit ? "Save changes" : "Add recipe"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

type FormState = { mode: "add" } | { mode: "edit"; recipe: RecipeDetail } | null;

export default function GuidePage() {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<number | "all">("all");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [form, setForm] = useState<FormState>(null);
  const [savePending, setSavePending] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const listQuery = useQuery({ queryKey: ["recipes"], queryFn: fetchRecipes });
  const categoriesQuery = useQuery({
    queryKey: ["categories"],
    queryFn: fetchCategories,
  });
  const itemsQuery = useQuery({
    queryKey: ["menu-items"],
    queryFn: fetchMenuItems,
  });

  const recipes = listQuery.data ?? [];
  const categories = sortCategories(categoriesQuery.data ?? []);
  const foodCategoryId = categories.find((c) => c.name === "Food")?.id ?? null;
  const drinkCategories = categories.filter((c) => c.id !== foodCategoryId);
  const menuItemById = new Map(
    (itemsQuery.data ?? []).map((item) => [item.id, item] as const),
  );
  // Food never lists in the Guide — guard even if a recipe points at one.
  const drinkRecipes = recipes.filter((recipe) => {
    const item = menuItemById.get(recipe.menu_item_id);
    return item !== undefined && item.category_id !== foodCategoryId;
  });
  const categoryByMenuItemId = new Map<number, number>();
  for (const recipe of drinkRecipes) {
    const item = menuItemById.get(recipe.menu_item_id);
    if (item) categoryByMenuItemId.set(recipe.menu_item_id, item.category_id);
  }
  const guidedMenuItemIds = new Set(recipes.map((recipe) => recipe.menu_item_id));
  // Guides need an existing drink row and one guide per drink.
  const addableDrinks = (itemsQuery.data ?? []).filter(
    (item) => item.category_id !== foodCategoryId && !guidedMenuItemIds.has(item.id),
  );

  const active = drinkRecipes.find((recipe) => recipe.id === selectedId) ?? null;

  const detailQuery = useQuery({
    queryKey: ["recipe", selectedId],
    queryFn: () => fetchRecipe(selectedId as number),
    enabled: selectedId !== null,
  });

  const isLoading =
    listQuery.isLoading || categoriesQuery.isLoading || itemsQuery.isLoading;
  const isError =
    listQuery.isError || categoriesQuery.isError || itemsQuery.isError;

  function handleSelect(id: number) {
    setSelectedId(id);
    setDeleteError(null);
    setIsOpen(true);
  }

  function handleClose() {
    setIsOpen(false);
  }

  function handleFormClose() {
    setForm(null);
    setSaveError(null);
  }

  async function handleFormSubmit(input: RecipeInput) {
    const editing = form?.mode === "edit" ? form.recipe : null;
    setSavePending(true);
    setSaveError(null);
    try {
      if (editing) {
        await patchRecipe(editing.id, input);
        await queryClient.invalidateQueries({
          queryKey: ["recipe", editing.id],
        });
      } else {
        await postRecipe(input);
      }
      setForm(null);
      await queryClient.invalidateQueries({ queryKey: ["recipes"] });
    } catch (err) {
      // Surface the server's {error} text when the API layer provided one;
      // otherwise keep the generic copy.
      const fallback = editing
        ? "Could not save those changes."
        : "Could not save that guide.";
      setSaveError(
        err instanceof Error && err.message !== "" ? err.message : fallback,
      );
    } finally {
      setSavePending(false);
    }
  }

  async function handleDelete() {
    if (selectedId === null) return;
    setDeletePending(true);
    setDeleteError(null);
    try {
      await deleteRecipe(selectedId);
      setIsOpen(false);
      setSelectedId(null);
      await queryClient.invalidateQueries({ queryKey: ["recipes"] });
    } catch (err) {
      setDeleteError(
        err instanceof Error && err.message !== ""
          ? err.message
          : "Could not delete this guide.",
      );
    } finally {
      setDeletePending(false);
    }
  }

  const addButton = (
    <Button
      variant="primary"
      className="shrink-0"
      onClick={() => {
        setSaveError(null);
        setForm({ mode: "add" });
      }}
    >
      Add recipe
    </Button>
  );

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader title={GUIDE_TITLE} description={GUIDE_DESCRIPTION} />
        {isLoading ? (
          <LoadingSkeleton />
        ) : isError ? (
          <Box className="flex flex-col items-start gap-3">
            <p role="alert" className="text-base font-medium">
              Could not load the guide.
            </p>
            <Button
              variant="outline"
              onClick={() => {
                void listQuery.refetch();
                void categoriesQuery.refetch();
                void itemsQuery.refetch();
              }}
            >
              Try again
            </Button>
          </Box>
        ) : (
          <div className="flex flex-col gap-6">
            {recipes.length === 0 ? (
              <EmptyState message="No recipes available">{addButton}</EmptyState>
            ) : (
              <GuideBrowser
                recipes={drinkRecipes}
                categories={drinkCategories}
                activeCategory={activeCategory}
                onCategoryChange={setActiveCategory}
                categoryByMenuItemId={categoryByMenuItemId}
                query={query}
                onQueryChange={setQuery}
                selectedId={selectedId}
                onSelect={handleSelect}
                action={addButton}
              />
            )}
            {/*
              The detail dialog and the add/edit form can never both be
              open: the form takes priority in this single mount point, and
              opening Edit clears `isOpen` first. Each Dialog owns its own
              Escape / backdrop / focus contract — there is no document-level
              key handler doubling it.
            */}
            {form !== null ? (
              <GuideForm
                drinks={addableDrinks}
                initial={form.mode === "edit" ? form.recipe : null}
                pending={savePending}
                error={saveError}
                onClose={handleFormClose}
                onSubmit={(input) => void handleFormSubmit(input)}
              />
            ) : isOpen && selectedId !== null ? (
              <Dialog
                open
                onClose={handleClose}
                title={`Recipe — ${
                  detailQuery.data?.menu_item_name ?? active?.menu_item_name ?? "…"
                }`}
              >
                {detailQuery.isLoading ? (
                  <p className="text-sm text-muted" aria-busy="true">
                    Loading recipe…
                  </p>
                ) : detailQuery.isError ? (
                  <div className="flex flex-col items-start gap-3">
                    <p role="alert" className="text-base font-medium">
                      Could not load this recipe.
                    </p>
                    <Button
                      variant="outline"
                      onClick={() => {
                        void detailQuery.refetch();
                      }}
                    >
                      Try again
                    </Button>
                  </div>
                ) : detailQuery.data ? (
                  <div className="flex flex-col gap-5">
                    <section className="flex flex-col gap-2">
                      <h3 className="text-sm font-semibold text-muted">Steps</h3>
                      <p className="whitespace-pre-line text-base leading-relaxed">
                        {detailQuery.data.steps}
                      </p>
                    </section>
                    <section className="flex flex-col gap-2">
                      <h3 className="text-sm font-semibold text-muted">
                        Ingredients
                      </h3>
                      <ul className="flex flex-col divide-y divide-line rounded-box border border-line bg-paper">
                        {detailQuery.data.lines.map((line) => (
                          <li key={line.id} className="px-3 py-2.5 text-base">
                            {formatLine(line)}
                          </li>
                        ))}
                      </ul>
                    </section>
                    {deleteError ? (
                      <p
                        role="alert"
                        className="rounded-box bg-danger-tint px-3 py-2 text-sm text-danger"
                      >
                        {deleteError}
                      </p>
                    ) : null}
                    <DialogActions className="mt-1">
                      <Button
                        variant="danger"
                        disabled={deletePending}
                        onClick={() => void handleDelete()}
                      >
                        {deletePending ? "Deleting…" : "Delete"}
                      </Button>
                      <Button
                        variant="primary"
                        onClick={() => {
                          setSaveError(null);
                          setIsOpen(false);
                          setForm({
                            mode: "edit",
                            recipe: detailQuery.data,
                          });
                        }}
                      >
                        Edit
                      </Button>
                    </DialogActions>
                  </div>
                ) : null}
              </Dialog>
            ) : null}
          </div>
        )}
      </PageFrame>
    </main>
  );
}
