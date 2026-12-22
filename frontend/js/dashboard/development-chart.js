import { getDashboardDevelopment } from "../api.js";
import { monthLabel, shiftMonth } from "../month-navigation.js";
import { mountChart } from "../shared/chart.js";
import { money } from "../shared/finance.js";
import { applyChartPeriod } from "../settings/preferences.js";

const color = key => getComputedStyle(document.documentElement).getPropertyValue(`--${key}`).trim();
const metrics = [
    ["Confirmed income", "income_cents", "accent"],
    ["Total expenses", "expenses_cents", "danger"],
    ["Available budget", "available_cents", "blue"]
];

function periodMonths(data, period) {
    if (period === "all" || !data.months.length) return data.months;
    const rows = new Map(data.months.map(row => [row.month, row]));
    const count = Number(period);
    return Array.from({ length: count }, (_, index) => {
        const month = shiftMonth(data.end, index - count + 1);
        return rows.get(month) ?? { month, income_cents: 0, expenses_cents: 0, available_cents: 0 };
    });
}

export function mountDevelopmentChart(panel) {
    const plot = mountChart(panel, "No monthly financial activity yet.");
    const select = panel.querySelector("select");
    applyChartPeriod(select);
    const status = panel.querySelector("[role=status]");
    const retry = panel.querySelector("[data-development-retry]");
    const note = panel.querySelector("[data-development-note]");
    let data;
    let destroyed = false;

    function render() {
        if (!data) return;
        const months = periodMonths(data, select.value);
        note.textContent = months.some(row => metrics.some(([, key]) => row[key] == null))
            ? "Missing bars indicate unavailable amounts." : "";
        plot.draw(months.length ? {
            type: "bar",
            data: {
                labels: months.map(row => monthLabel(row.month, true)),
                datasets: metrics.map(([label, key, theme]) => ({
                    label, backgroundColor: color(theme), maxBarThickness: 26,
                    data: months.map(row => row[key] == null ? null : row[key] / 100)
                }))
            },
            options: {
                responsive: true, maintainAspectRatio: false, animation: false,
                interaction: { intersect: false, mode: "index" },
                scales: {
                    x: { ticks: { color: color("text-secondary"), maxRotation: 0 }, grid: { display: false } },
                    y: { beginAtZero: true, ticks: {
                        color: color("text-secondary"), maxTicksLimit: 5, callback: value => money(value * 100)
                    }, grid: { color: color("border-color") } }
                },
                plugins: {
                    legend: { labels: { color: color("text-secondary"), boxWidth: 10 } },
                    tooltip: { callbacks: { label: item => `${item.dataset.label}: ${money(item.parsed.y * 100)}` } }
                }
            }
        } : null);
    }

    async function load() {
        status.textContent = "Loading chart…";
        status.hidden = false;
        retry.hidden = true;
        try {
            const result = await getDashboardDevelopment();
            if (destroyed) return;
            data = result;
            render();
        } catch {
            if (destroyed) return;
            status.textContent = "Could not load monthly financial development.";
            status.hidden = false;
            retry.hidden = false;
        }
    }

    select.addEventListener("change", render);
    retry.addEventListener("click", load);
    load();
    return {
        render,
        destroy() {
            destroyed = true;
            plot.destroy();
            select.removeEventListener("change", render);
            retry.removeEventListener("click", load);
        }
    };
}
