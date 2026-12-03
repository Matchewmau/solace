import { MENU } from "./menu-data.mjs";
import { RECIPES } from "./recipe-data.mjs";

export async function seedMenu(db) {
  return db.tx(async (tx) => {
    let sort = 0;
    for (const group of MENU) {
      sort += 1;
      const category = await tx.run(
        "insert into categories (name, sort, has_variants) values (?, ?, ?) returning id",
        [group.category, sort, group.category === "Food" ? 1 : 0],
      );
      for (const item of group.items) {
        await tx.run(
          `insert into menu_items
             (category_id, name, price_cents, cost_cents, active, variants)
           values (?, ?, ?, 0, ?, ?) returning id`,
          [
            category.lastInsertRowid,
            item.name,
            item.price_cents,
            item.active ?? 1,
            JSON.stringify(item.variants ?? []),
          ],
        );
      }
    }
  });
}

export async function seedRecipes(db) {
  return db.tx(async (tx) => {
    for (const recipe of RECIPES) {
      const item = await tx.get("select id from menu_items where name = ?", [
        recipe.menu_item,
      ]);
      if (!item) throw new Error(`missing menu item: ${recipe.menu_item}`);
      const row = await tx.run(
        "insert into recipes (menu_item_id, steps) values (?, ?) returning id",
        [item.id, recipe.steps],
      );
      for (const line of recipe.lines) {
        await tx.run(
          `insert into recipe_lines (recipe_id, ingredient, qty, unit)
           values (?, ?, ?, ?)`,
          [row.lastInsertRowid, line.ingredient, line.qty, line.unit],
        );
      }
    }
  });
}

export async function seedStockFromRecipes(db) {
  const pairs = await db.all(
    `select distinct ingredient as name, coalesce(unit, '') as unit
       from recipe_lines order by ingredient, unit`,
  );
  for (const pair of pairs) {
    await db.run(
      "insert into stock_items (name, unit, qty, low_threshold) values (?, ?, 0, 0)",
      [pair.name, pair.unit],
    );
  }
  return pairs.length;
}

export async function seedDevDb(db) {
  const menu = await db.get("select count(*)::int as n from menu_items");
  if (menu.n === 0) await seedMenu(db);
  const recipes = await db.get("select count(*)::int as n from recipes");
  if (recipes.n === 0) await seedRecipes(db);
  const stock = await db.get("select count(*)::int as n from stock_items");
  if (stock.n === 0) await seedStockFromRecipes(db);
}
