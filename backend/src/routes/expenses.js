import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import { colors, expenseDevelopment, icons, initializeCategories, loadSources, monthlyExpenses, receivedIncome } from "../lib/expenses.js";
import { readBody, todayKey, validId, validMonth, validText } from "../lib/income.js";

const expenses = new Hono();
expenses.use("*", requireAuth);

expenses.get("/", async c => {
    const month = c.req.query("month") ?? todayKey().slice(0, 7);
    if (!validMonth(month)) return c.json({ error: "Invalid month." }, 400);
    const db = c.env.DB;
    const user = c.get("user").id;
    const rates = new Map();
    const income = await receivedIncome(db, user, month, rates);
    return c.json({ month, ...(await monthlyExpenses(db, user, month, income, rates)) });
});

expenses.get("/development", async c => c.json({
    months: await expenseDevelopment(c.env.DB, c.get("user").id, todayKey().slice(0, 7))
}));

expenses.get("/setup", async c => {
    const db = c.env.DB;
    const user = c.get("user").id;
    await initializeCategories(db, user);
    const [categories, sources] = await db.batch([
        db.prepare("SELECT * FROM expense_categories WHERE user_id=? ORDER BY name COLLATE NOCASE").bind(user),
        loadSources(db, user, todayKey())
    ]);
    return c.json({ categories: categories.results, sources: sources.results, icons, colors });
});

const normalize = name => name.trim().normalize("NFKC").toLowerCase();

async function saveCategory(c, id) {
    const body = await readBody(c);
    if (!body) return c.json({ error: "Invalid request." }, 400);
    const db = c.env.DB;
    const user = c.get("user").id;
    await initializeCategories(db, user);
    const { results } = await db.prepare("SELECT * FROM expense_categories WHERE user_id=?").bind(user).all();
    const previous = id === null ? null : results.find(row => row.id === id);
    if (id !== null && !previous) return c.json({ error: "Category not found." }, 404);
    const { name = previous?.name, icon = previous?.icon, color = previous?.color,
        archived = Boolean(previous?.archived) } = body;
    if (!validText(name, 60) || !icons.includes(icon) || !colors.includes(color) || typeof archived !== "boolean") {
        return c.json({ error: "Enter a category name and select a supported icon and color." }, 400);
    }
    const key = normalize(name);
    if (results.some(row => row.id !== id && normalize(row.name) === key)) {
        return c.json({ error: "A category with this name already exists." }, 409);
    }
    const values = [name.trim(), key, icon, color, +archived];
    try {
        const category = id === null
            ? await db.prepare(`
                INSERT INTO expense_categories(user_id,name,name_key,icon,color,archived)
                VALUES (?,?,?,?,?,?) RETURNING *
            `).bind(user, ...values).first()
            : await db.prepare(`
                UPDATE expense_categories SET name=?,name_key=?,icon=?,color=?,archived=?
                WHERE id=? AND user_id=? RETURNING *
            `).bind(...values, id, user).first();
        if (!category) return c.json({ error: "Category not found." }, 404);
        return c.json({ category }, id === null ? 201 : 200);
    } catch (error) {
        if (!String(error).includes("UNIQUE constraint")) throw error;
        return c.json({ error: "A category with this name already exists." }, 409);
    }
}

expenses.post("/categories", c => saveCategory(c, null));
expenses.patch("/categories/:id", c => {
    const id = Number(c.req.param("id"));
    return validId(id) ? saveCategory(c, id) : c.json({ error: "Invalid category ID." }, 400);
});
expenses.delete("/categories/:id", async c => {
    const id = Number(c.req.param("id"));
    if (!validId(id)) return c.json({ error: "Invalid category ID." }, 400);
    try {
        const result = await c.env.DB.prepare("DELETE FROM expense_categories WHERE id=? AND user_id=?")
            .bind(id, c.get("user").id).run();
        if (!result.meta.changes) return c.json({ error: "Category not found." }, 404);
        return c.json({ success: true });
    } catch (error) {
        if (!String(error).includes("FOREIGN KEY constraint")) throw error;
        return c.json({ error: "This category is used by expense records. Archive it instead." }, 409);
    }
});

export default expenses;
