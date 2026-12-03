import { isConstraintViolation } from "../db/sql.mjs";
import { TEXT_MAX, cleanText, isInt, parseId, sendError } from "../http.mjs";
import { parseVariants } from "../variants.mjs";

export function registerMenuRoutes(app, { db }) {
  // --- categories ---
  app.get("/api/categories", async (req, res) => {
    const rows = await db.all(
      "SELECT id, name, sort, has_variants FROM categories ORDER BY sort, id",
    );
    res.json(rows);
  });

  app.post("/api/categories", async (req, res) => {
    const { name, sort = 0 } = req.body ?? {};
    const cleanName = cleanText(name, TEXT_MAX.category);
    if (cleanName === null) {
      return sendError(res, 400, `name is required (at most ${TEXT_MAX.category} characters)`);
    }
    if (!isInt(sort)) {
      return sendError(res, 400, "sort must be an integer");
    }
    // has_variants: explicit 0/1, else the legacy default (only "Food").
    const hasVariants = req.body?.has_variants ?? (cleanName === "Food" ? 1 : 0);
    if (hasVariants !== 0 && hasVariants !== 1) {
      return sendError(res, 400, "has_variants must be 0 or 1");
    }
    try {
      const info = await db.run(
        "INSERT INTO categories (name, sort, has_variants) VALUES (?, ?, ?) returning id",
        [cleanName, sort, hasVariants],
      );
      const row = await db.get(
        "SELECT id, name, sort, has_variants FROM categories WHERE id = ?",
        [info.lastInsertRowid],
      );
      res.status(201).json(row);
    } catch (err) {
      if (isConstraintViolation(err)) {
        return sendError(res, 400, "category already exists");
      }
      throw err;
    }
  });

  app.get("/api/categories/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id
      ? await db.get("SELECT id, name, sort, has_variants FROM categories WHERE id = ?", [
          id,
        ])
      : undefined;
    if (!row) return sendError(res, 404, "category not found");
    res.json(row);
  });

  app.patch("/api/categories/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id
      ? await db.get("SELECT id, name, sort, has_variants FROM categories WHERE id = ?", [
          id,
        ])
      : undefined;
    if (!current) return sendError(res, 404, "category not found");
    const {
      name = current.name,
      sort = current.sort,
      has_variants: hasVariants = current.has_variants,
    } = req.body ?? {};
    const cleanName = cleanText(name, TEXT_MAX.category);
    if (cleanName === null) {
      return sendError(res, 400, `name is required (at most ${TEXT_MAX.category} characters)`);
    }
    if (!isInt(sort)) {
      return sendError(res, 400, "sort must be an integer");
    }
    if (hasVariants !== 0 && hasVariants !== 1) {
      return sendError(res, 400, "has_variants must be 0 or 1");
    }
    try {
      // Renaming a category never changes its variant support; only an
      // explicit has_variants does.
      await db.run("UPDATE categories SET name = ?, sort = ?, has_variants = ? WHERE id = ?", [
        cleanName,
        sort,
        hasVariants,
        id,
      ]);
    } catch (err) {
      if (isConstraintViolation(err)) {
        return sendError(res, 400, "category already exists");
      }
      throw err;
    }
    res.json(
      await db.get("SELECT id, name, sort, has_variants FROM categories WHERE id = ?", [id]),
    );
  });

  app.delete("/api/categories/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "category not found");
    try {
      const info = await db.run("DELETE FROM categories WHERE id = ?", [id]);
      if (info.changes === 0) return sendError(res, 404, "category not found");
    } catch (err) {
      if (isConstraintViolation(err)) {
        return sendError(res, 400, "category is in use by menu items");
      }
      throw err;
    }
    res.status(204).end();
  });

  // --- menu_items ---
  const MENU_COLS =
    "id, category_id, name, price_cents, cost_cents, active, variants";

  function withVariants(row) {
    if (!row) return row;
    return { ...row, variants: parseVariants(row.variants) };
  }

  // Variants exist only for categories flagged has_variants (Food by
  // default). Drinks come iced only, so a drink option is noise: writes
  // ignore it. The flag, not the category name, decides, so renaming
  // "Food" can never wipe its items' options.
  async function categoryAllowsVariants(categoryId) {
    const row = await db.get("SELECT has_variants FROM categories WHERE id = ?", [
      categoryId,
    ]);
    return row?.has_variants === 1;
  }

  // Accept array or comma string; split commas, trim, drop empties,
  // dedupe case-insensitively keeping first case, max 8 items each
  // 1-30 chars else 400. Parens are literal characters inside an option.
  function normalizeVariants(input) {
    let parts;
    if (typeof input === "string") {
      parts = input.split(",");
    } else if (Array.isArray(input)) {
      parts = [];
      for (const elem of input) {
        if (typeof elem !== "string") {
          return {
            error:
              "variants must be an array of strings or a comma-separated string",
          };
        }
        parts.push(...elem.split(","));
      }
    } else {
      return {
        error:
          "variants must be an array of strings or a comma-separated string",
      };
    }
    const trimmed = parts
      .map((part) => part.trim())
      .filter((part) => part !== "");
    const seen = new Set();
    const variants = [];
    for (const option of trimmed) {
      const key = option.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        variants.push(option);
      }
    }
    if (variants.length > 8) {
      return { error: "variants must have at most 8 options" };
    }
    for (const option of variants) {
      if (option.length < 1 || option.length > 30) {
        return { error: "variant option must be 1-30 characters" };
      }
    }
    return { variants };
  }

  app.get("/api/menu_items", async (req, res) => {
    const where = [];
    const params = [];
    if (req.query.category_id !== undefined) {
      const categoryId = Number(req.query.category_id);
      if (!isInt(categoryId)) {
        return sendError(res, 400, "category_id must be an integer");
      }
      where.push("category_id = ?");
      params.push(categoryId);
    }
    if (req.query.active !== undefined) {
      if (req.query.active !== "0" && req.query.active !== "1") {
        return sendError(res, 400, "active must be 0 or 1");
      }
      where.push("active = ?");
      params.push(Number(req.query.active));
    }
    const rows = await db.all(
      `SELECT ${MENU_COLS} FROM menu_items${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id`,
      params,
    );
    res.json(rows.map(withVariants));
  });

  app.post("/api/menu_items", async (req, res) => {
    const {
      category_id,
      name,
      price_cents,
      cost_cents = 0,
      active = 1,
    } = req.body ?? {};
    const rawVariants = req.body?.variants;
    if (!isInt(category_id)) {
      return sendError(res, 400, "category_id must be an integer");
    }
    if (
      !(await db.get("SELECT id FROM categories WHERE id = ?", [category_id]))
    ) {
      return sendError(res, 400, "unknown category_id");
    }
    if (cleanText(name, TEXT_MAX.name) === null) {
      return sendError(res, 400, `name is required (at most ${TEXT_MAX.name} characters)`);
    }
    if (!isInt(price_cents) || price_cents < 0) {
      return sendError(res, 400, "price_cents must be a non-negative integer");
    }
    if (!isInt(cost_cents) || cost_cents < 0) {
      return sendError(res, 400, "cost_cents must be a non-negative integer");
    }
    if (active !== 0 && active !== 1) {
      return sendError(res, 400, "active must be 0 or 1");
    }
    // Food-only: a variant sent for a drink is ignored, never stored.
    let variants = [];
    if (
      rawVariants !== undefined &&
      (await categoryAllowsVariants(category_id))
    ) {
      const normalized = normalizeVariants(rawVariants);
      if (normalized.error) return sendError(res, 400, normalized.error);
      variants = normalized.variants;
    }
    // Friendly duplicate check; UNIQUE(category_id, name) (migration 0002)
    // is the real guarantee and is also mapped to this 400 below.
    const trimmedName = name.trim();
    const clash = await db.get(
      "SELECT id FROM menu_items WHERE category_id = ? AND name = ?",
      [category_id, trimmedName],
    );
    if (clash) {
      return sendError(res, 400, "menu item already exists");
    }
    try {
      const info = await db.run(
        "INSERT INTO menu_items (category_id, name, price_cents, cost_cents, active, variants) VALUES (?, ?, ?, ?, ?, ?) returning id",
        [
          category_id,
          trimmedName,
          price_cents,
          cost_cents,
          active,
          JSON.stringify(variants),
        ],
      );
      res
        .status(201)
        .json(
          withVariants(
            await db.get(`SELECT ${MENU_COLS} FROM menu_items WHERE id = ?`, [
              info.lastInsertRowid,
            ]),
          ),
        );
    } catch (err) {
      if (isConstraintViolation(err)) {
        return sendError(res, 400, "menu item already exists");
      }
      throw err;
    }
  });

  app.get("/api/menu_items/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id
      ? await db.get(`SELECT ${MENU_COLS} FROM menu_items WHERE id = ?`, [id])
      : undefined;
    if (!row) return sendError(res, 404, "menu item not found");
    res.json(withVariants(row));
  });

  app.patch("/api/menu_items/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id
      ? await db.get(`SELECT ${MENU_COLS} FROM menu_items WHERE id = ?`, [id])
      : undefined;
    if (!current) return sendError(res, 404, "menu item not found");
    const currentVariants = parseVariants(current.variants);
    const {
      category_id = current.category_id,
      name = current.name,
      price_cents = current.price_cents,
      cost_cents = current.cost_cents,
      active = current.active,
    } = req.body ?? {};
    const rawVariants = req.body?.variants;
    if (!isInt(category_id)) {
      return sendError(res, 400, "category_id must be an integer");
    }
    if (
      !(await db.get("SELECT id FROM categories WHERE id = ?", [category_id]))
    ) {
      return sendError(res, 400, "unknown category_id");
    }
    if (cleanText(name, TEXT_MAX.name) === null) {
      return sendError(res, 400, `name is required (at most ${TEXT_MAX.name} characters)`);
    }
    if (!isInt(price_cents) || price_cents < 0) {
      return sendError(res, 400, "price_cents must be a non-negative integer");
    }
    if (!isInt(cost_cents) || cost_cents < 0) {
      return sendError(res, 400, "cost_cents must be a non-negative integer");
    }
    if (active !== 0 && active !== 1) {
      return sendError(res, 400, "active must be 0 or 1");
    }
    let variants = currentVariants;
    if (!(await categoryAllowsVariants(category_id))) {
      // Food-only: a drink keeps no options, even when moved from Food or
      // when it already carried a legacy one. No history guard applies
      // because the option is never offered again (drinks are always iced).
      variants = [];
    } else if (rawVariants !== undefined) {
      const normalized = normalizeVariants(rawVariants);
      if (normalized.error) return sendError(res, 400, normalized.error);
      variants = normalized.variants;
      const used = (
        await db.all(
          "SELECT DISTINCT variant FROM sale_items WHERE menu_item_id = ? AND variant IS NOT NULL",
          [id],
        )
      ).map((row) => row.variant);
      const nextKeys = new Set(variants.map((option) => option.toLowerCase()));
      for (const historic of used) {
        const key = String(historic).trim().toLowerCase();
        if (key === "") continue;
        if (!nextKeys.has(key)) {
          return sendError(
            res,
            400,
            `cannot remove variant in use: ${historic}`,
          );
        }
      }
    }
    // App-level rename-clash guard (same reason as the POST pre-check).
    const trimmedName = name.trim();
    const clash = await db.get(
      "SELECT id FROM menu_items WHERE category_id = ? AND name = ? AND id != ?",
      [category_id, trimmedName, id],
    );
    if (clash) {
      return sendError(res, 400, "menu item already exists");
    }
    try {
      await db.run(
        "UPDATE menu_items SET category_id = ?, name = ?, price_cents = ?, cost_cents = ?, active = ?, variants = ? WHERE id = ?",
        [
          category_id,
          trimmedName,
          price_cents,
          cost_cents,
          active,
          JSON.stringify(variants),
          id,
        ],
      );
    } catch (err) {
      if (isConstraintViolation(err)) {
        return sendError(res, 400, "menu item already exists");
      }
      throw err;
    }
    res.json(
      withVariants(
        await db.get(`SELECT ${MENU_COLS} FROM menu_items WHERE id = ?`, [id]),
      ),
    );
  });

  app.delete("/api/menu_items/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "menu item not found");
    if (await db.get("SELECT id FROM recipes WHERE menu_item_id = ?", [id])) {
      return sendError(res, 400, "menu item has a recipe guide; delete the guide first");
    }
    try {
      const info = await db.run("DELETE FROM menu_items WHERE id = ?", [id]);
      if (info.changes === 0) return sendError(res, 404, "menu item not found");
    } catch (err) {
      if (isConstraintViolation(err)) {
        return sendError(res, 400, "menu item is referenced by sales");
      }
      throw err;
    }
    res.status(204).end();
  });

  app.get("/api/menu_items/:id/sales-totals", async (req, res) => {
    const id = parseId(req.params.id);
    const exists = id
      ? await db.get("SELECT id FROM menu_items WHERE id = ?", [id])
      : undefined;
    if (!exists) return sendError(res, 404, "menu item not found");
    const row = await db.get(
      `SELECT
         COALESCE(SUM(si.qty), 0)::int AS total_qty,
         COALESCE(SUM(si.qty * si.unit_price_cents), 0)::int AS total_revenue_cents
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE si.menu_item_id = ? AND s.voided = 0`,
      [id],
    );
    res.json({
      menu_item_id: id,
      total_qty: row.total_qty,
      total_revenue_cents: row.total_revenue_cents,
    });
  });
}
