import { localDateKey, shiftMonth } from "../month-navigation.js";
import { dateLabel, escapeHTML as escape } from "../shared/format.js";
import { euro, pct } from "./views.js";

const palette = ["#4285d4","#9164d8","#16a36a","#d98a35","#db4590","#0891b2","#64748b","#e05252"];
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

function between(date, period) {
    if (period === "all") return true;
    return date.slice(0, 7) >= shiftMonth(localDateKey().slice(0, 7), period === "6" ? -5 : -11);
}

const euros = value => value == null ? null : value / 100;

export function mountInvestmentCharts(page) {
    const portfolioPanel = page.querySelector("[data-portfolio-chart]");
    const dividendPanel = page.querySelector("[data-dividend-chart]");
    const allocationPanel = page.querySelector("[data-allocation-chart]");
    const portfolio = plot(portfolioPanel);
    const dividend = plot(dividendPanel);
    const allocation = plot(allocationPanel);
    let data;
    let overview;

    function renderPortfolio() {
        const period = portfolioPanel.querySelector("select").value;
        const points = data?.history.filter(point => between(point.date, period)) ?? [];
        portfolio.draw(points.some(item => item.nav_cents != null || item.contributions_cents != null)
            ? formatData("line", points.map(point => dateLabel(point.date)), [
                { label:"Portfolio value", data:points.map(point => euros(point.nav_cents)), borderColor:color("blue"), spanGaps:false },
                { label:"Imported net contributions", data:points.map(point => euros(point.contributions_cents)),
                    borderColor:color("purple"), spanGaps:false }
            ]) : null);
    }

    function renderDividends() {
        const period = dividendPanel.querySelector("select").value;
        const byMonth = new Map();
        for (const item of data?.activity ?? []) {
            if (!between(item.month, period) || !["dividend","tax"].includes(item.type)) continue;
            if (!byMonth.has(item.month)) byMonth.set(item.month, {});
            byMonth.get(item.month)[item.type] = item.missing ? null : item.cents;
        }
        const entries = [...byMonth];
        dividend.draw(entries.length ? formatData("bar", entries.map(([month]) => month), [
            { label:"Gross dividends", data:entries.map(([, item]) => euros(item.dividend)), backgroundColor:color("accent") },
            { label:"Imported withholding", data:entries.map(([, item]) => euros(item.tax)), backgroundColor:color("danger") }
        ]) : null);
    }

    function renderAllocation() {
        const items = (overview?.holdings ?? []).filter(item => item.eur_cents > 0)
            .map(item => ({ label: `${item.symbol} · ${item.name}`, value: item.eur_cents }));
        if (overview?.cash_cents > 0) items.push({ label:"Brokerage cash", value:overview.cash_cents });
        const total = items.reduce((sum,item) => sum+item.value,0);
        allocationPanel.querySelector("ul").innerHTML = items.map((item,index) => `<li>
            <span class="investment-swatch" style="background:${palette[index % palette.length]}"></span>
            <span>${escape(item.label)}</span><strong>${euro(item.value)} · ${pct(item.value / total * 100)}</strong></li>`).join("");
        allocation.draw(items.length ? { type:"doughnut", data: {
            labels:items.map(item => item.label), datasets:[{ data:items.map(item => item.value),
                backgroundColor:items.map((_,index) => palette[index % palette.length]), borderColor:color("bg-card") }]
        }, options: { ...chartOptions, plugins:{ legend:{ display:false },
            tooltip:{ callbacks:{ label:item => `${item.label}: ${euro(item.raw)}` } } } } } : null);
    }
    portfolioPanel.querySelector("select").addEventListener("change", renderPortfolio);
    dividendPanel.querySelector("select").addEventListener("change", renderDividends);
    return {
        set(next, details) { overview = next; data = details; this.render(); },
        render() { renderPortfolio(); renderDividends(); renderAllocation(); },
        destroy() { portfolio.destroy(); dividend.destroy(); allocation.destroy(); }
    };
}

export function holdingChart(panel, records) {
    const chart = plot(panel);
    chart.draw(records.filter(item => item.cents != null).length > 1 ? formatData("line",
        records.map(item => dateLabel(item.date)), [{ label:"Holdings value", data:records.map(item => euros(item.cents)),
            borderColor:color("blue"), spanGaps:false }]) : null);
    return chart;
}
