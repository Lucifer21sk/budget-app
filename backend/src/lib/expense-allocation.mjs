import { daysInMonth, scheduledOn } from "./recurrence.mjs";

export function fixedOccurrences(versions, payments, month) {
    const records = new Map(payments
        .filter(payment => payment.scheduled_date.startsWith(month))
        .map(payment => [`${payment.source_id}/${payment.scheduled_date}`, payment]));
    const sources = new Map();
    for (const version of versions) {
        if (version.effective_date > `${month}-31`) continue;
        if (!sources.has(version.source_id)) sources.set(version.source_id, []);
        sources.get(version.source_id).push(version);
    }

    for (const [sourceId, revisions] of sources) {
        revisions.sort((a, b) => a.effective_date.localeCompare(b.effective_date));
        let revision = 0;
        const lastDay = daysInMonth(month);
        for (let day = 1; day <= lastDay; day++) {
            const date = `${month}-${String(day).padStart(2, "0")}`;
            while (revisions[revision + 1]?.effective_date <= date) revision++;
            const source = revisions[revision];
            const key = `${sourceId}/${date}`;
            if (source.effective_date > date || records.has(key) || !scheduledOn(source, date)) continue;
            records.set(key, {
                source_id: sourceId, scheduled_date: date, name: source.name,
                category_id: source.category_id, expected_amount_cents: source.amount_cents,
                actual_amount_cents: null, payment_date: null
            });
        }
    }
    return [...records.values()].sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date));
}

export function expenseTotals(occurrences, everyday, income = 0) {
    const fixed = occurrences.reduce((total, item) =>
        total + (item.actual_amount_cents ?? item.expected_amount_cents), 0);
    const daily = everyday.reduce((total, item) => total + item.amount_cents, 0);
    return {
        fixed_cents: fixed, everyday_cents: daily, total_cents: fixed + daily,
        available_cents: income - fixed - daily
    };
}
