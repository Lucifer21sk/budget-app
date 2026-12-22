import { monthLabel } from "../month-navigation.js";
import { incomeSeries, money } from "./model.js";
import { applyChartPeriod } from "../settings/preferences.js";

export function mountIncomeChart(container) {
    const canvas = container.querySelector("canvas");
    const status = container.querySelector("[role=status]");
    const period = container.querySelector("select");
    applyChartPeriod(period);
    let history = null;
    let chart = null;

    function destroy() {
        chart?.destroy();
        chart = null;
    }

    function render() {
        destroy();
        const points = history ? incomeSeries(history, period.value) : [];
        const available = Boolean(window.Chart && points.length);
        canvas.parentElement.hidden = !available;
        status.hidden = available;
        period.disabled = !history?.length;
        if (!available) {
            status.textContent = !history ? "Income history is not available yet."
                : !points.length ? "No received income for this period."
                    : "The income chart could not load.";
            return;
        }

        const theme = getComputedStyle(document.documentElement);
        const color = key => theme.getPropertyValue(key).trim();
        const ticks = { color: color("--text-secondary") };
        chart = new window.Chart(canvas, {
            type: "bar",
            data: {
                labels: points.map(point => monthLabel(point.month, true)),
                datasets: [
                    { label: "Confirmed recurring income", data: points.map(point => point.recurring / 100),
                        backgroundColor: color("--accent") },
                    { label: "Additional income", data: points.map(point => point.additional / 100),
                        backgroundColor: color("--blue") }
                ]
            },
            options: {
                responsive: true, maintainAspectRatio: false, animation: false,
                interaction: { intersect: false, mode: "index" },
                plugins: {
                    legend: { labels: { color: ticks.color, boxWidth: 12 } },
                    tooltip: { callbacks: { label: item => `${item.dataset.label}: ${money(item.parsed.y * 100)}` } }
                },
                scales: {
                    x: { stacked: true, ticks: { ...ticks, maxRotation: 0 }, grid: { display: false } },
                    y: { stacked: true, beginAtZero: true, grid: { color: color("--border-color") },
                        ticks: { ...ticks, callback: value => money(value * 100) } }
                }
            }
        });
    }

    period.addEventListener("change", render);
    return {
        render, destroy,
        setHistory(transactions) {
            history = transactions;
            render();
        }
    };
}
