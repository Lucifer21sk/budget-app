import { getEurRate } from "./currency.js";
import { fixedOccurrences } from "./expense-allocation.mjs";
import { budgetTotals, incomeInEur, incomeReceipts, loadVersions, savingsInEur } from "./expenses.js";
import { brokerageBudgetRange } from "./ibkr/portfolio.mjs";
import { savingsMovements } from "./savings.js";

export async function monthlyDevelopment(db, userId, end) {
    const firstPossible = "0001-01-01";
    const through = `${end}-31`;
    const [income, versions, fixed, everyday, savings, brokerage] = (await db.batch([
        incomeReceipts(db, userId, firstPossible, through),
        loadVersions(db, userId, through),
        db.prepare(`SELECT source_id, scheduled_date, expected_amount_cents, actual_amount_cents
            FROM fixed_expense_payments WHERE user_id=? AND scheduled_date<=?`).bind(userId, through),
        db.prepare(`SELECT substr(expense_date,1,7) AS month, SUM(amount_cents) AS amount_cents
            FROM everyday_expenses WHERE user_id=? AND expense_date<=? GROUP BY month`).bind(userId, through),
        savingsMovements(db, userId, firstPossible, through),
        brokerageBudgetRange(db, userId, firstPossible, through)
    ])).map(result => result.results);
    const incomeByMonth = Map.groupBy(income, row => row.month);
    const fixedByMonth = Map.groupBy(fixed, row => row.scheduled_date.slice(0, 7));
    const everydayByMonth = Map.groupBy(everyday, row => row.month);
    const savingsByMonth = Map.groupBy(savings, row => row.month);
    const brokerageByMonth = new Map(brokerage.map(row => [row.month, row]));
    const start = [
        ...incomeByMonth.keys(), ...fixedByMonth.keys(), ...everydayByMonth.keys(),
        ...savingsByMonth.keys(), ...brokerageByMonth.keys(),
        ...versions.filter(row => row.is_active)
            .map(row => (row.start_date > row.effective_date ? row.start_date : row.effective_date).slice(0, 7))
    ].sort()[0];
    if (!start || start > end) return [];

    // Load each rate once, including failures. Non-finite results become missing bars.
    const rates = new Map();
    const currencies = new Set([...income, ...savings].map(row => row.currency.toUpperCase()));
    currencies.delete("EUR");
    for (const currency of currencies) {
        try {
            const result = await getEurRate(currency, rates);
            if (Number.isFinite(result.rate) && result.rate > 0) continue;
        } catch {
            // A rate failure must not hide unrelated months or the expenses series.
        }
        rates.set(currency, { rate: NaN });
    }

    const months = [];
    const cursor = new Date(`${start}-01T00:00:00Z`);
    while (true) {
        const month = cursor.toISOString().slice(0, 7);
        const received = await incomeInEur(incomeByMonth.get(month) ?? [], rates);
        const contribution = await savingsInEur(savingsByMonth.get(month) ?? [], rates);
        const transfers = brokerageByMonth.get(month);
        const { total_cents, available_cents } = budgetTotals(
            fixedOccurrences(versions, fixedByMonth.get(month) ?? [], month),
            everydayByMonth.get(month) ?? [], received, contribution, transfers?.transfer_cents ?? 0
        );
        months.push({
            month, income_cents: Number.isFinite(received) ? received : null, expenses_cents: total_cents,
            available_cents: Number.isFinite(available_cents) && !transfers?.unconverted && !transfers?.unclassified
                ? available_cents : null
        });
        if (month === end) break;
        cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return months;
}
