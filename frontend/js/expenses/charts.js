import { applyChartPeriod } from "../settings/preferences.js";
import { localDateKey, monthLabel, shiftMonth } from "../month-navigation.js";
import { escapeHTML as escape } from "../shared/format.js";
import { money } from "../shared/finance.js";
import { categoryColor, categoryName, categoryTotals } from "./views.js";

function chartPanel(panel, build) {
    const canvas = panel.querySelector("canvas");
    const frame = canvas.parentElement;
    const status = panel.querySelector("[role=status]");
    let chart;
    function destroy() {
        chart?.destroy();
        chart = null;
    }
    return {
        destroy,
        render(input, message) {
            destroy();
            const config = build(input);
            const ready = Boolean(config && window.Chart);
            frame.hidden = !ready;
            status.hidden = ready;
            if (!ready) {
                status.textContent = config ? "Chart.js could not load." : message;
                return;
            }
            chart = new window.Chart(canvas, config);
        }
    };
}

const themeColor = (key, node = document.documentElement) => getComputedStyle(node).getPropertyValue(`--${key}`).trim();
const chartOptions = { responsive: true, maintainAspectRatio: false, animation: false };

function barConfig({ history, period }) {
    const end = localDateKey().slice(0, 7);
    const start = period === "all" ? history?.[0]?.month : shiftMonth(end, period === "6" ? -5 : -11);
    if (!start || !history?.some(item => item.month >= start && item.month <= end)) return null;
    const byMonth = new Map(history.map(item => [item.month, item]));
    const labels = [], fixed = [], everyday = [];
    for (let month = start; month <= end; month = shiftMonth(month, 1)) {
        labels.push(monthLabel(month, true));
        fixed.push((byMonth.get(month)?.fixed_cents ?? 0) / 100);
        everyday.push((byMonth.get(month)?.everyday_cents ?? 0) / 100);
        if (month === end) break;
    }
    const ticks = { color: themeColor("text-secondary") };
    return {
        type: "bar",
        data: { labels, datasets: [
            { label: "Fixed expenses", data: fixed, backgroundColor: themeColor("blue") },
            { label: "Everyday expenses", data: everyday, backgroundColor: themeColor("orange") }
        ] },
        options: {
            ...chartOptions, interaction: { mode: "index", intersect: false },
            plugins: {
                legend: { labels: { color: ticks.color, boxWidth: 12 } },
                tooltip: { callbacks: { label: item => `${item.dataset.label}: ${money(item.parsed.y * 100)}` } }
            },
            scales: {
                x: { stacked: true, ticks: { ...ticks, maxRotation: 0 }, grid: { display: false } },
                y: { stacked: true, beginAtZero: true, ticks: { ...ticks, callback: value => money(value * 100) },
                    grid: { color: themeColor("border-color") } }
            }
        }
    };
}

export function mountExpenseCharts(page, category) {
    const development = page.querySelector("[data-development]");
    const distribution = page.querySelector("[data-distribution]");
    const period = development.querySelector("select");
    applyChartPeriod(period);
    const filter = distribution.querySelector("select");
    const legend = distribution.querySelector(".expense-legend");
    const center = distribution.querySelector(".expense-doughnut-total");
    const bar = chartPanel(development, barConfig);
    const doughnut = chartPanel(distribution, rows => rows.length ? {
        type: "doughnut",
        data: {
            labels: rows.map(([id]) => categoryName(category(id))),
            datasets: [{ data: rows.map(([, cents]) => cents), borderWidth: 2, borderColor: themeColor("bg-card"),
                backgroundColor: rows.map(([id]) => themeColor(`expense-${categoryColor(category(id))}`, page)) }]
        },
        options: { ...chartOptions, cutout: "72%", plugins: {
            legend: { display: false }, tooltip: { callbacks: { label: item => `${item.label}: ${money(item.raw)}` } }
        } }
    } : null);
    let history;
    let month;
    let historyMessage = "Loading expense history…";
    let monthMessage = "Loading monthly expenses…";

    function renderBar() {
        bar.render({ history, period: period.value }, historyMessage);
    }
    function renderCategory() {
        const rows = categoryTotals(month, filter.value);
        const total = rows.reduce((sum, [, cents]) => sum + cents, 0);
        center.textContent = money(total);
        legend.innerHTML = rows.map(([id, cents]) => {
            const item = category(id);
            return `<li><span class="expense-dot expense-${categoryColor(item)}"></span>
                <span>${escape(categoryName(item))}</span><strong>${money(cents)}</strong>
                <small>${(cents / total * 100).toFixed(1)}%</small></li>`;
        }).join("");
        doughnut.render(rows, monthMessage);
    }
    period.addEventListener("change", renderBar);
    filter.addEventListener("change", renderCategory);
    return {
        setHistory(value, message = "No expenses in this period.") {
            history = value;
            historyMessage = message;
            renderBar();
        },
        setMonth(value, message = "No expenses for this selection.") {
            month = value;
            monthMessage = message;
            renderCategory();
        },
        render() { renderBar(); renderCategory(); },
        destroy() { bar.destroy(); doughnut.destroy(); }
    };
}
