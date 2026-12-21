import { ibkrRequest } from "../api.js";
import { dateLabel, escapeHTML as escape } from "../shared/format.js";
import { capitalIssueText, euro, original } from "./views.js";

const monthFormat = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
const monthLabel = date => monthFormat.format(new Date(date));
const rangeLabel = (from, to) => from && to ? `${dateLabel(from)} – ${dateLabel(to)}` : "Not recorded";
const classifications = { deposit: "External deposit", withdrawal: "External withdrawal",
    internal: "Internal transfer", transfer_unclassified: "Leave unclassified" };
const warningNames = {
    missing_identifier: "Record omitted: missing transaction identifier",
    missing_date: "Record omitted: missing transaction date",
    missing_amount_or_currency: "Record omitted: missing amount or currency",
    ambiguous_transfer: "Cash transfer was ambiguous at import",
    missing_fx: "EUR conversion unavailable",
    missing_realized_fx: "EUR conversion unavailable for reported realized P&L",
    missing_realized: "Execution lacks reported realized P&L",
    missing_type: "Imported row lacks fields needed to identify the activity type",
    unsupported_rows: "Statement did not contain usable rows at this detail level"
};
const reviewLabels = { unresolved: "Unresolved", reviewed: "Reviewed", changed: "Source changed—review again" };
const dataError = (view, error) => {
    if (view.current()) view.body.textContent = error.message || "Could not load this information.";
};

function warningDetails(report) {
    if (!report.evidence) return report.warnings ?
        `${report.warnings} legacy warnings; categories were not stored.` : "Legacy import; section evidence was not stored.";
    const warnings = Object.entries(report.evidence.warnings ?? {});
    return warnings.length ? warnings.map(([key, count]) => {
        const [section, reason] = key.split(":");
        const resolved = key === "cash:ambiguous_transfer" && report.effective_warnings &&
            !Object.hasOwn(report.effective_warnings, key);
        return `${escape(section)}: ${warningNames[reason] ?? "Other recorded warning"} (${escape(count)})${resolved ? " — no matching transfer remains unresolved" : ""}`;
    }).join("; ") : "No recorded warnings.";
}

function statusLabel(label, status) {
    const tone = { Complete: "complete", Partial: "partial", "Contains warnings": "partial",
        Missing: "missing", Future: "future" }[status] ?? "future";
    return `<small class="coverage-status coverage-${tone}">${label}: ${escape(status)}</small>`;
}

export function mountReconciliation(dialog, { backfill, back }) {
    async function coverage(year) {
        const view = dialog.show("Historical coverage", '<p role="status">Loading coverage…</p>');
        try {
            const result = await ibkrRequest(`/coverage${year ? `?year=${year}` : ""}`);
            if (!view.current()) return;
            const years = Array.from({ length: result.currentYear - 1999 }, (_, i) => result.currentYear - i);
            view.body.innerHTML = `<div class="income-actions">
                <button class="secondary-button" type="button" data-back>IBKR settings</button>
                <label>Year <select data-year>${years.map(value =>
                    `<option value="${value}" ${value === result.year ? "selected" : ""}>${value}</option>`).join("")}</select></label>
                </div>
                <p class="income-muted">Evaluated through ${dateLabel(result.cutoff)}. NAV uses observed valuations; other sections require statement evidence.</p>
                <div class="ibkr-month-grid">${result.months.map((month, i) => `<button class="secondary-button ibkr-month" type="button" data-month="${i}">
                    <strong>${monthLabel(month.start)}</strong>
                    ${statusLabel("NAV", month.valuation)}${statusLabel("Statements", month.statement)}
                    ${statusLabel("Trades", month.trades)}${statusLabel("Cash", month.cash)}${statusLabel("Capital", month.capital)}
                </button>`).join("")}</div>`;
            view.body.querySelector("[data-back]").onclick = back;
            view.body.querySelector("[data-year]").onchange = event => coverage(Number(event.target.value));
            view.body.querySelectorAll("[data-month]").forEach(button => {
                button.onclick = () => monthDetails(result, result.months[Number(button.dataset.month)]);
            });
        } catch (error) { dataError(view, error); }
    }

    function monthDetails(result, month) {
        const ranges = [...new Map([...(month.gaps ?? []), ...(month.tradeGaps ?? []), ...(month.cashGaps ?? []), ...(month.capitalGaps ?? [])]
            .map(range => [`${range.from}/${range.to}`, range])).values()];
        const gapList = (label, gaps) => gaps?.length ? `<p><strong>${label}:</strong>
            ${gaps.map(gap => rangeLabel(gap.from, gap.to)).join("; ")}</p>` : "";
        const jobs = result.jobs.filter(job => (job.imported_to ?? job.effective_to ?? job.requested_to ?? job.report_date ?? month.end) >= month.start &&
            (job.imported_from ?? job.effective_from ?? job.requested_from ?? job.report_date ?? month.start) <= month.end);
        const view = dialog.show(`${monthLabel(month.start)} ${result.year} coverage`, `
            <div class="income-actions"><button type="button" class="secondary-button" data-back>All months</button></div>
            <h3>Imported statement ranges</h3>
            ${month.reports?.length ? `<ul>${month.reports.map(report => `<li>${rangeLabel(report.from_date, report.to_date)}
                <p>${warningDetails(report)}</p>
                <small>${(report.evidence?.capital_issues ?? []).map(issue => capitalIssueText[issue]).filter(Boolean).join("; ")}</small>
                </li>`).join("")}</ul>` : "<p>No imported statements for these dates.</p>"}
            <h3>Dates without a statement</h3>
            ${month.gaps?.length ? `<ul>${month.gaps.map(gap => `<li>${rangeLabel(gap.from, gap.to)}</li>`).join("")}</ul>`
                : "<p>No known statement gaps for elapsed dates in this view.</p>"}
            ${gapList("Unverified trade dates", month.tradeGaps)}
            ${gapList("Unverified cash dates", month.cashGaps)}
            ${gapList("Unverified capital dates", month.capitalGaps)}
            <h3>Related synchronization jobs</h3>
            ${jobs.length ? `<ul>${jobs.map(job => `<li>#${escape(job.id)} · ${escape(job.kind)} · ${escape(job.status)}
                <small>Selected: ${rangeLabel(job.requested_from, job.requested_to)}. IBKR range: ${rangeLabel(job.effective_from, job.effective_to)}.
                Returned: ${rangeLabel(job.imported_from, job.imported_to)}.</small></li>`).join("")}</ul>` : "<p>No related jobs.</p>"}
            ${month.statement === "Future" ? "" : `<div class="income-actions">
                <button type="button" class="secondary-button" data-reimport="-1">Reimport elapsed month</button>
                ${ranges.map((gap, index) => `<button type="button" class="secondary-button" data-reimport="${index}">
                    Reimport ${rangeLabel(gap.from, gap.to)}</button>`).join("")}</div>`}`);
        view.body.querySelector("[data-back]").onclick = () => coverage(result.year);
        view.body.querySelectorAll("[data-reimport]").forEach(button => {
            button.onclick = () => {
                const range = ranges[Number(button.dataset.reimport)] ?? { from: month.start, to: month.end };
                dialog.form("Reimport statement dates", `<p>${rangeLabel(range.from, range.to)}. Weekend boundaries may expand.
                    Only returned statements count toward coverage.</p>`, "Queue reimport",
                () => backfill({ history: true, ...range }), { afterSave: back });
            };
        });
    }

    async function transfers(filter = "unresolved", page = 0) {
        const view = dialog.show("Review transfers", '<p role="status">Loading transfers…</p>');
        try {
            const result = await ibkrRequest(`/transfer-reviews?filter=${filter}&page=${page}`);
            if (!view.current()) return;
            view.body.innerHTML = `<div class="income-actions"><button type="button" class="secondary-button" data-back>IBKR settings</button>
                <label>Show <select data-filter>${["unresolved", "reviewed", "all"].map(value =>
                    `<option ${value === filter ? "selected" : ""}>${value}</option>`).join("")}</select></label></div>
                <p>${escape(result.unresolved)} awaiting review. Leaving a transfer unclassified does not count it as a contribution.</p>
                ${result.transfers.length ? `<ul class="income-list">${result.transfers.map((row, i) => `<li class="income-row">
                    <span class="income-row-text"><strong>${dateLabel(row.date)} · ${original(row.amount, row.currency)}</strong>
                    <small>${euro(row.eur_cents)} · ${escape(row.broker_type || "Original IBKR type not recorded")}</small>
                    <small>${escape(row.description || "No description")}</small>
                    <small>${escape(classifications[row.effective_type] ?? row.effective_type)} · ${row.cancelled ? "Cancelled by IBKR" : reviewLabels[row.review_status] ?? ""}</small></span>
                    <button class="secondary-button" type="button" data-review="${i}">${row.manual_type ? "Edit review" : "Review"}</button>
                </li>`).join("")}</ul>` : "<p>No matching transfers.</p>"}
                <div class="income-actions">
                    <button type="button" class="secondary-button" data-previous ${page ? "" : "disabled"}>Previous</button>
                    <button type="button" class="secondary-button" data-next ${result.more ? "" : "disabled"}>Next</button>
                </div>`;
            view.body.querySelector("[data-back]").onclick = back;
            view.body.querySelector("[data-filter]").onchange = event => transfers(event.target.value);
            view.body.querySelector("[data-previous]").onclick = () => transfers(filter, page - 1);
            view.body.querySelector("[data-next]").onclick = () => transfers(filter, page + 1);
            view.body.querySelectorAll("[data-review]").forEach(button => {
                button.onclick = () => review(result.transfers[Number(button.dataset.review)], filter, page);
            });
        } catch (error) { dataError(view, error); }
    }

    function review(row, filter, page) {
        const amount = Number(row.amount);
        const external = type => type === "deposit" || type === "withdrawal";
        const eligible = !row.cancelled && row.tracking_start && row.date >= row.tracking_start;
        const choices = Object.entries(classifications).filter(([key]) => !row.cancelled && row.type === "transfer_unclassified" &&
            (key === "deposit" ? amount > 0 : key === "withdrawal" ? amount < 0 : true));
        if (row.manual_type) choices.push(["remove", "Remove manual review"]);
        const view = dialog.show("Classify imported transfer", `<p>${dateLabel(row.date)} · ${original(row.amount, row.currency)} · ${euro(row.eur_cents)}</p>
            <p>${escape(row.description)}</p><p>Original automatic classification: ${escape(row.type)}</p>
            <div class="income-actions">${choices.map(([type, label]) => `<button type="button" class="secondary-button" data-classification="${type}">${label}</button>`).join("")}
            <button type="button" class="secondary-button" data-back>Back to transfers</button></div>`);
        view.body.querySelector("[data-back]").onclick = () => transfers(filter, page);
        view.body.querySelectorAll("[data-classification]").forEach(button => {
            button.onclick = () => {
                const type = button.dataset.classification;
                const next = type === "remove" ? row.type : type;
                const delta = (Number(external(next)) - Number(external(row.effective_type))) * row.eur_cents;
                const changesCash = external(next) !== external(row.effective_type);
                const message = !eligible || !changesCash ? "This will not change personal budget totals." :
                    row.eur_cents == null ? `Budget month ${row.date.slice(0, 7)}: no EUR amount is applied now; this changes how the transfer is treated if it can be converted.` :
                    `Budget month ${row.date.slice(0, 7)}: available money will change by ${euro(-delta)}.`;
                dialog.form("Confirm transfer review", `<p>${type === "remove" ? "Remove manual review" : classifications[type]}.
                    ${escape(message)}</p>`, "Confirm", () => ibkrRequest(`/transfer-reviews/${encodeURIComponent(row.source_id)}`, "PUT",
                    { classification: type === "remove" ? null : type, revision: row.revision, confirm: true }),
                    { afterSave: () => transfers(filter, page) });
            };
        });
    }

    return { coverage, transfers };
}
