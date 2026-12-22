import { mountChart } from "../shared/chart.js";
import { money } from "../shared/finance.js";
import { dateLabel } from "../shared/format.js";
import { firstPortfolioDate, valuationSeries, valuationTicks } from "../investments/valuation-series.js";

const iso = timestamp => new Date(timestamp).toISOString().slice(0, 10);
const color = key => getComputedStyle(document.documentElement).getPropertyValue(`--${key}`).trim();

export function mountDashboardCharts(page) {
    const panel = page.querySelector("[data-assets-chart]");
    const assetsChart = mountChart(panel, "No reliable asset values for this period.");
    const portfolioChart = mountChart(page.querySelector("[data-portfolio-chart]"), "No imported portfolio valuations.");
    const period = panel.querySelector("select");
    let overview;

    function draw(chart, series, label, compact = false, savingsOnly = false) {
        if (!series.some(point => point.y != null)) {
            chart.draw(null);
            return;
        }
        const accent = color(compact ? "blue" : "accent");
        const format = new Intl.DateTimeFormat("en", {
            month: "short", timeZone: "UTC", ...(series.at(-1).x - series[0].x < 45 * 86_400_000
                ? { day: "numeric" } : { year: "2-digit" })
        });
        chart.draw({
            type: "line",
            data: { datasets: [{
                label, data: series, borderColor: accent, borderWidth: 2,
                backgroundColor: ({ chart: instance }) => {
                    if (!instance.chartArea) return "transparent";
                    const { top, bottom } = instance.chartArea;
                    const gradient = instance.ctx.createLinearGradient(0, top, 0, bottom);
                    gradient.addColorStop(0, compact ? "#4285d430" : "#16a36a38");
                    gradient.addColorStop(1, "#16a36a00");
                    return gradient;
                },
                fill: "start", stepped: savingsOnly ? "before" : false,
                pointRadius: ({ dataIndex: i }) => series[i - 1]?.y == null && series[i + 1]?.y == null ? 3 : 0,
                pointHitRadius: 12, pointHoverRadius: 4, spanGaps: false
            }] },
            options: {
                animation: false, parsing: false, responsive: true, maintainAspectRatio: false,
                interaction: { intersect: false, mode: "nearest", axis: "x" },
                scales: {
                    x: {
                        type: "linear", display: !compact, grid: { display: false },
                        afterBuildTicks: axis => {
                            axis.ticks = valuationTicks(series[0].x, series.at(-1).x, axis.width < 340 ? 4 : 7)
                                .map(value => ({ value }));
                        },
                        ticks: { color: color("text-secondary"), maxRotation: 0, callback: date => format.format(date) }
                    },
                    y: {
                        display: !compact, grid: { color: color("border-color") },
                        ticks: { color: color("text-secondary"), maxTicksLimit: 5, callback: value => money(value * 100) }
                    }
                },
                plugins: { legend: { display: false }, tooltip: { callbacks: {
                    title: items => dateLabel(iso(items[0].parsed.x)),
                    label: item => money(item.parsed.y * 100)
                } } }
            }
        });
    }

    function renderAssets() {
        if (!overview) return;
        const { assets, today } = overview;
        const first = firstPortfolioDate(period.value, { valuation_date: today, ytd: { start: `${today.slice(0, 4)}-01-01` } });
        const savingsOnly = !assets.tracks_brokerage;
        let series = valuationSeries(assets.history, first, !savingsOnly);
        if (savingsOnly && first) {
            const previous = assets.history.findLast(point => point.date < first);
            if (previous && !assets.history.some(point => point.date === first)) series = valuationSeries([{ ...previous, date: first },
                ...assets.history.filter(point => point.date > first)], first, false);
        }
        const week = 7 * 86_400_000;
        const hasGap = assets.tracks_brokerage && (!series.length ||
            Date.parse(today) - series.at(-1).x > week || (first && series[0].x - Date.parse(first) > week));
        panel.querySelector("[data-coverage]").textContent = hasGap || series.some(point => point.y == null)
            ? "Incomplete history; missing values are not estimated."
            : savingsOnly ? "Savings only" : "Savings and portfolio on valuation dates";
        draw(assetsChart, series, "Tracked assets", false, savingsOnly);
    }

    function render() {
        if (!overview) return;
        renderAssets();
        draw(portfolioChart, valuationSeries(overview.assets.portfolio_history, ""), "Portfolio value", true);
    }

    period.addEventListener("change", renderAssets);
    return {
        load(data) { overview = data; render(); },
        render,
        destroy() {
            period.removeEventListener("change", renderAssets);
            assetsChart.destroy();
            portfolioChart.destroy();
        }
    };
}
