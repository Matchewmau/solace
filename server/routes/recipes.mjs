import { cleanText, isInt, parseId, sendError, TEXT_MAX } from "../http.mjs";

export function registerRecipesRoutes(app, { db }) {
  // --- recipes (read-only barista guide; seeded from the brew PDF) ---
  const RECIPE_COLS =
    "r.id, r.menu_item_id, m.name AS menu_item_name, r.steps";

  async function recipeLines(db, recipeId) {
    return db.all(
      "SELECT id, ingredient, qty, unit FROM recipe_lines WHERE recipe_id = ? ORDER BY id",
      [recipeId],
    );
  }

  app.get("/api/recipes", async (req, res) => {
    const where = [];
    const params = [];
    if (req.query.menu_item_id !== undefined) {
      const menuItemId = Number(req.query.menu_item_id);
      if (!isInt(menuItemId)) {
        return sendError(res, 400, "menu_item_id must be an integer");
      }
      where.push("r.menu_item_id = ?");
      params.push(menuItemId);
    }
    const rows = await db.all(
      `SELECT ${RECIPE_COLS} FROM recipes r JOIN menu_items m ON m.id = r.menu_item_id${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY r.id`,
      params,
    );
    res.json(rows);
  });

  app.get("/api/recipes/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id
      ? await db.get(
          `SELECT ${RECIPE_COLS} FROM recipes r JOIN menu_items m ON m.id = r.menu_item_id WHERE r.id = ?`,
          [id],
        )
      : undefined;
    if (!row) return sendError(res, 404, "recipe not found");
    res.json({ ...row, lines: await recipeLines(db, id) });
  });

  async function recipeById(db, id) {
    const row = await db.get(
      `SELECT ${RECIPE_COLS} FROM recipes r JOIN menu_items m ON m.id = r.menu_item_id WHERE r.id = ?`,
      [id],
    );
    if (!row) return undefined;
    return { ...row, lines: await recipeLines(db, id) };
  }

  function validateRecipeLines(lines) {
    if (lines === undefined) return { lines: [] };
    if (!Array.isArray(lines)) return { error: "lines must be an array" };
    if (lines.length > 20) {
      return { error: "lines must have at most 20 items" };
    }
    const clean = [];
    for (const line of lines) {
      if (cleanText(line?.ingredient, TEXT_MAX.name) === null) {
        return { error: "ingredient is required" };
      }
      const qty = line?.qty ?? null;
      if (
        qty !== null &&
        (typeof qty !== "number" || !Number.isFinite(qty) || qty < 0)
      ) {
        return { error: "qty must be a non-negative number or null" };
      }
      const unit = line?.unit ?? null;
      if (unit !== null && (typeof unit !== "string" || unit.length > TEXT_MAX.unit)) {
        return { error: "unit must be a string or null" };
      }
      clean.push({ ingredient: line.ingredient.trim(), qty, unit });
    }
    return { lines: clean };
  }

  app.post("/api/recipes", async (req, res) => {
    const { menu_item_id, steps, lines } = req.body ?? {};
    if (!isInt(menu_item_id)) {
      return sendError(res, 400, "menu_item_id must be an integer");
    }
    const item = await db.get(
      "SELECT mi.id, c.has_variants FROM menu_items mi JOIN categories c ON c.id = mi.category_id WHERE mi.id = ?",
      [menu_item_id],
    );
    if (!item) return sendError(res, 400, "unknown menu_item_id");
    // Food (variant) categories have no drink guides.
    if (item.has_variants === 1) {
      return sendError(res, 400, "food items cannot have guides");
    }
    if (
      await db.get("SELECT id FROM recipes WHERE menu_item_id = ?", [
        menu_item_id,
      ])
    ) {
      return sendError(res, 400, "recipe already exists for this menu item");
    }
    if (cleanText(steps, TEXT_MAX.steps) === null) {
      return sendError(res, 400, "steps is required");
    }
    const validated = validateRecipeLines(lines);
    if (validated.error) return sendError(res, 400, validated.error);
    const insertId = await db.tx(async (tx) => {
      const info = await tx.run(
        "INSERT INTO recipes (menu_item_id, steps) VALUES (?, ?) returning id",
        [menu_item_id, steps],
      );
      for (const line of validated.lines) {
        await tx.run(
          "INSERT INTO recipe_lines (recipe_id, ingredient, qty, unit) VALUES (?, ?, ?, ?)",
          [info.lastInsertRowid, line.ingredient, line.qty, line.unit],
        );
      }
      return info.lastInsertRowid;
    });
    res.status(201).json(await recipeById(db, insertId));
  });

  app.patch("/api/recipes/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id
      ? await db.get("SELECT id, menu_item_id, steps FROM recipes WHERE id = ?", [
          id,
        ])
      : undefined;
    if (!current) return sendError(res, 404, "recipe not found");
    if (
      req.body?.menu_item_id !== undefined &&
      req.body.menu_item_id !== current.menu_item_id
    ) {
      return sendError(res, 400, "menu_item_id cannot be changed");
    }
    const steps = req.body?.steps ?? current.steps;
    if (cleanText(steps, TEXT_MAX.steps) === null) {
      return sendError(res, 400, "steps is required");
    }
    let nextLines = null;
    if (req.body?.lines !== undefined) {
      const validated = validateRecipeLines(req.body.lines);
      if (validated.error) return sendError(res, 400, validated.error);
      nextLines = validated.lines;
    }
    await db.tx(async (tx) => {
      await tx.run("UPDATE recipes SET steps = ? WHERE id = ?", [steps, id]);
      if (nextLines !== null) {
        await tx.run("DELETE FROM recipe_lines WHERE recipe_id = ?", [id]);
        for (const line of nextLines) {
          await tx.run(
            "INSERT INTO recipe_lines (recipe_id, ingredient, qty, unit) VALUES (?, ?, ?, ?)",
            [id, line.ingredient, line.qty, line.unit],
          );
        }
      }
    });
    res.json(await recipeById(db, id));
  });

  app.delete("/api/recipes/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "recipe not found");
    const result = await db.tx(async (tx) => {
      await tx.run("DELETE FROM recipe_lines WHERE recipe_id = ?", [id]);
      return tx.run("DELETE FROM recipes WHERE id = ?", [id]);
    });
    if (result.changes === 0) return sendError(res, 404, "recipe not found");
    res.status(204).end();
  });
}
