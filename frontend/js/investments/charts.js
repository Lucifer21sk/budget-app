import { monthLabel, shiftMonth } from "../month-navigation.js";
import { dateLabel } from "../shared/format.js";
import { euro } from "./views.js";
import { firstPortfolioDate, valuationSeries, valuationTicks } from "./valuation-series.js";

const color = key => getComputedStyle(document.documentElement).getPropertyValue(`--${key}`).trim();
const chartOptions = { responsive: true, maintainAspectRatio: false, animation: false };
const currencyTooltip = item => `${item.dataset.label}: ${euro(item.raw === null ? null : item.raw * 100)}`;

function plot(panel) {
    const canvas = panel.querySelector("canvas");
    const host = canvas.parentElement;
    const status = panel.querySelector("[role=status]");
    let chart;
    return {
        destroy() { chart?.destroy(); chart = null; },
        draw(config) {
            this.destroy();
            const ready = Boolean(window.Chart && config);
            host.hidden = !ready;
            status.hidden = ready;
            if (!ready) {
                status.textContent = config ? "Chart.js could not load." : "No imported data for this period.";
                return;
            }
            chart = new window.Chart(canvas, config);
        }
    };
}

function axes() {
    const ticks = { color: color("text-secondary") };
    return { x: { ticks: { ...ticks, maxRotation: 0 }, grid: { display: false } },
        y: { ticks: { ...ticks, callback: value => euro(value * 100) }, grid: { color: color("border-color") } } };
}

function formatData(type, labels, datasets) {
    return { type, data: { labels, datasets }, options: {
        ...chartOptions, scales: axes(), interaction: { intersect: false, mode: "index" },
        plugins: { legend: { labels: { color: color("text-secondary"), boxWidth: 12 } },
            tooltip: { callbacks: { label: currencyTooltip } } }
    } };
}

function nextDate(date) {
    return new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
}

function covered(ranges, from, to) {
    if (from > to) return true;
    for (const range of ranges) {
        if (range.warnings || range.to_date < from) continue;
        if (range.from_date > from) return false;
        if (range.to_date >= to) return true;
        from = nextDate(range.to_date);
    }
    return false;
}

function firstMonth(period, overview) {
    if (period === "all") return "";
    if (period === "ytd") return overview?.ytd?.start.slice(0, 7) ?? "";
    return shiftMonth(overview.valuation_date.slice(0, 7), 1 - Number(period));
}

const euros = value => value == null ? null : value / 100;

export function mountInvestmentCharts(page) {
    const portfolioPanel = page.querySelector("[data-portfolio-chart]");
    const dividendPanel = page.querySelector("[data-dividend-chart]");
    const portfolio = plot(portfolioPanel);
    const dividend = plot(dividendPanel);
    let data;
    let overview;
    let coverage = [];

    function renderPortfolio() {
        const first = firstPortfolioDate(portfolioPanel.querySelector("select").value, overview);
        const series = valuationSeries(data?.history ?? [], first);
        if (!series.some(point => point.y != null)) { portfolio.draw(null); return; }
        const config = formatData("line", [], [{
            label: "Portfolio value", data: series, borderColor: color("blue"),
            pointRadius: ({ dataIndex: i }) => series[i - 1]?.y == null && series[i + 1]?.y == null ? 3 : 0,
            pointHoverRadius: 4, spanGaps: false, fill: true,
            backgroundColor: ({ chart }) => {
                if (!chart.chartArea) return "transparent";
                const gradient = chart.ctx.createLinearGradient(0, chart.chartArea.top, 0, chart.chartArea.bottom);
                gradient.addColorStop(0, "rgba(66,133,212,0.22)");
                gradient.addColorStop(1, "rgba(66,133,212,0)");
                return gradient;
            }
        }]);
        const iso = timestamp => new Date(timestamp).toISOString().slice(0, 10);
        const short = series.at(-1).x - series[0].x < 45 * 86_400_000;
        const tickFormat = new Intl.DateTimeFormat("en", {
            month: "short", timeZone: "UTC", ...(short ? { day: "numeric" } :
                iso(series[0].x).slice(0, 4) !== iso(series.at(-1).x).slice(0, 4) ? { year: "2-digit" } : {})
        });
        Object.assign(config.options.scales.x, {
            type: "linear", bounds: "data", min: series[0].x, max: series.at(-1).x,
            afterBuildTicks(scale) {
                const limit = Math.max(3, Math.min(12, Math.floor(scale.width / 60)));
                scale.ticks = valuationTicks(scale.min, scale.max, limit).map(value => ({ value }));
            }
        });
        config.options.scales.x.ticks.callback = value => tickFormat.format(value);
        config.options.plugins.tooltip.callbacks = {
            title: ([item]) => item ? dateLabel(iso(item.raw.x)) : "",
            label: item => `Portfolio value: ${euro(item.raw.y * 100)}`
        };
        portfolio.draw(config);
    }

    function renderDividends() {
        const end = overview.valuation_date;
        const byMonth = new Map();
        for (const item of data?.activity ?? []) {
            if (!["dividend", "tax"].includes(item.type)) continue;
            if (!byMonth.has(item.month)) byMonth.set(item.month, {});
            byMonth.get(item.month)[item.type] = item.missing ? null : item.cents;
        }
        const first = firstMonth(dividendPanel.querySelector("select").value, overview) ||
            [coverage[0]?.from_date?.slice(0, 7), [...byMonth.keys()][0], end.slice(0, 7)].filter(Boolean).sort()[0];
        const entries = [];
        for (let month = first; month <= end.slice(0, 7); month = shiftMonth(month, 1)) {
            const monthEnd = new Date(Date.parse(shiftMonth(month, 1) + "-01") - 86_400_000).toISOString().slice(0, 10);
            const complete = covered(coverage, month + "-01", monthEnd < end ? monthEnd : end);
            const row = byMonth.get(month) ?? {};
            const value = key => Object.hasOwn(row, key) ? euros(row[key]) : complete ? 0 : null;
            entries.push([monthLabel(month, true), value("dividend"), value("tax")]);
        }
        dividend.draw(entries.some(([, a, b]) => a != null || b != null) ? formatData("bar", entries.map(([label]) => label), [
            { label:"Gross dividends", data:entries.map(([, gross]) => gross), backgroundColor:color("accent"), maxBarThickness:32 },
            { label:"Imported withholding", data:entries.map(([, , tax]) => tax), backgroundColor:color("danger"), maxBarThickness:32 }
        ]) : null);
    }

    const portfolioSelect = portfolioPanel.querySelector("select");
    const dividendSelect = dividendPanel.querySelector("select");
    portfolioSelect.addEventListener("change", renderPortfolio);
    dividendSelect.addEventListener("change", renderDividends);
    return {
        set(next, details, ranges) { overview = next; data = details; coverage = ranges ?? []; this.render(); },
        render() { if (overview) { renderPortfolio(); renderDividends(); } },
        destroy() {
            portfolioSelect.removeEventListener("change", renderPortfolio);
            dividendSelect.removeEventListener("change", renderDividends);
            portfolio.destroy();
            dividend.destroy();
        }
    };
}

export function holdingChart(panel, records) {
    const chart = plot(panel);
    chart.draw(records.filter(item => item.cents != null).length > 1 ? formatData("line",
        records.map(item => dateLabel(item.date)), [{ label:"Holdings value", data:records.map(item => euros(item.cents)),
            borderColor:color("blue"), spanGaps:false }]) : null);
    return chart;
}
