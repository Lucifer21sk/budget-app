import { mountChart } from "../shared/chart.js";
import { money } from "../shared/finance.js";
import { dateLabel } from "../shared/format.js";
import { valuationSeries } from "../investments/valuation-series.js";

import { mountDevelopmentChart } from "./development-chart.js";

const iso = timestamp => new Date(timestamp).toISOString().slice(0, 10);
const color = key => getComputedStyle(document.documentElement).getPropertyValue(`--${key}`).trim();

export function mountDashboardCharts(page) {
    const development = mountDevelopmentChart(page.querySelector("[data-development-chart]"));
    const portfolioChart = mountChart(page.querySelector("[data-portfolio-chart]"), "No imported portfolio valuations.");
    let overview;
    function drawPortfolio(series) {
        if (!series.some(point => point.y != null)) {
            portfolioChart.draw(null);
            return;
        }
        const accent = color("blue");
        portfolioChart.draw({
            type: "line",
            data: { datasets: [{
                label: "Portfolio value", data: series, borderColor: accent, borderWidth: 2,
                backgroundColor: ({ chart: instance }) => {
                    if (!instance.chartArea) return "transparent";
                    const { top, bottom } = instance.chartArea;
                    const gradient = instance.ctx.createLinearGradient(0, top, 0, bottom);
                    gradient.addColorStop(0, "#4285d430");
                    gradient.addColorStop(1, "#16a36a00");
                    return gradient;
                },
                fill: "start",
                pointRadius: ({ dataIndex: i }) => series[i - 1]?.y == null && series[i + 1]?.y == null ? 3 : 0,
                pointHitRadius: 12, pointHoverRadius: 4, spanGaps: false
            }] },
            options: {
                animation: false, parsing: false, responsive: true, maintainAspectRatio: false,
                interaction: { intersect: false, mode: "nearest", axis: "x" },
                scales: { x: { type: "linear", display: false }, y: { display: false } },
                plugins: { legend: { display: false }, tooltip: { callbacks: {
                    title: items => dateLabel(iso(items[0].parsed.x)),
                    label: item => money(item.parsed.y * 100)
                } } }
            }
        });
    }

    return {
        load(data) {
            overview = data;
            drawPortfolio(valuationSeries(overview.assets.portfolio_history, ""));
        },
        render() {
            development.render();
            if (overview) drawPortfolio(valuationSeries(overview.assets.portfolio_history, ""));
        },
        destroy() {
            development.destroy();
            portfolioChart.destroy();
        }
    };
}