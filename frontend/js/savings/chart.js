import { localDateKey } from "../month-navigation.js";
import { applyChartPeriod } from "../settings/preferences.js";

export function mountSavingsChart(container, refresh) {
    applyChartPeriod(container.querySelector("#savings-chart-period"));
    container.querySelector("#savings-chart-status button").addEventListener("click", refresh);
    container.querySelector("#savings-chart-period").addEventListener("change", () => {
        renderSavingsDevelopmentChart(container);
    });
}

let history = null;
let savingsDevelopmentChart = null;

export function destroySavingsDevelopmentChart() {
    savingsDevelopmentChart?.destroy();
    savingsDevelopmentChart = null;
    history = null;
}

export function setSavingsChartState(container, message, { retry = false } = {}) {
    destroySavingsDevelopmentChart();
    container.querySelector("#savings-chart-period").disabled = true;
    const status = container.querySelector("#savings-chart-status");
    status.querySelector("p").textContent = message;
    status.querySelector("button").hidden = !retry;
    status.hidden = false;
    container.querySelector("#savings-chart").hidden = true;
}

export function showSavingsChartHistory(container, transactions) {
    history = transactions;
    renderSavingsDevelopmentChart(container);
    container.querySelector("#savings-chart-period").disabled = container.querySelector("#savings-chart").hidden;
}

export { localDateKey };

export function calculateSavingsDevelopment(history, period = "12", today = new Date()) {
    const todayKey = localDateKey(today);

    const transactions = history
        .filter(transaction =>
            transaction.transaction_date &&
            transaction.transaction_date <= todayKey &&
            ["deposit", "withdrawal"].includes(
                transaction.transaction_type
            )
        )
        .sort((a, b) =>
            a.transaction_date.localeCompare(b.transaction_date)
        );

    if (transactions.length === 0) return { labels: [], balances: [] };

    const currentMonth = new Date(
        today.getFullYear(),
        today.getMonth(),
        1
    );

    let startMonth;

    if (period === "all") {

        const [year, month] =
            transactions[0].transaction_date.split("-").map(Number);

        startMonth = new Date(currentMonth);
        startMonth.setFullYear(year, month - 1, 1);

    } else {

        const months = period === "6" ? 6 : 12;

        startMonth = new Date(
            today.getFullYear(),
            today.getMonth() - months + 1,
            1
        );
    }

    const labels = [];
    const balances = [];

    let balance = 0;
    let transactionIndex = 0;

    const month = new Date(startMonth);

    while (month <= currentMonth) {

        const monthKey = localDateKey(month).slice(0, 7);

        while (
            transactionIndex < transactions.length &&
            transactions[transactionIndex]
                .transaction_date.slice(0, 7) <= monthKey
        ) {

            const transaction = transactions[transactionIndex];

            const amount = Number(transaction.amount_cents);

            if (transaction.transaction_type === "deposit") {
                balance += amount;
            } else {
                balance -= amount;
            }

            transactionIndex++;
        }

        labels.push(
            month.toLocaleDateString("en-GB", {
                month: "short",
                year: "numeric"
            })
        );

        balances.push(balance / 100);

        month.setMonth(month.getMonth() + 1);
    }

    return {
        labels,
        balances
    };
}

/* =========================================
   RENDER SAVINGS DEVELOPMENT CHART
========================================= */

export function renderSavingsDevelopmentChart(container) {
    if (!history) return;

    const canvas = container.querySelector(
        "#savings-development-chart"
    );

    const period = container.querySelector(
        "#savings-chart-period"
    )?.value || "12";

    if (!canvas) return;

    const { labels, balances } = calculateSavingsDevelopment(history, period);
    if (!window.Chart) {
        setSavingsChartState(container, "The savings chart is unavailable. Reload the page to try again.");
        return;
    }
    if (!labels.length) {
        setSavingsChartState(container, "No savings transactions through today.");
        return;
    }

    savingsDevelopmentChart?.destroy();
    savingsDevelopmentChart = null;
    container.querySelector("#savings-chart-status").hidden = true;
    canvas.parentElement.hidden = false;

    // Get current theme colors
    const styles = getComputedStyle(document.documentElement);

    const accentColor =
        styles.getPropertyValue("--accent").trim();

    const textColor =
        styles.getPropertyValue("--text-secondary").trim();

    const borderColor =
        styles.getPropertyValue("--border-color").trim();

    const formatCurrency = value =>
        new Intl.NumberFormat("de-DE", {
            style: "currency",
            currency: "EUR"
        }).format(value);

    // Create chart
    savingsDevelopmentChart = new window.Chart(canvas, {

        type: "line",

        data: {
            labels,

            datasets: [{
                label: "Total savings",
                data: balances,

                borderColor: accentColor,
                backgroundColor: "rgba(22, 163, 106, 0.08)",

                borderWidth: 2,
                fill: true,
                tension: 0.25,

                pointRadius: 3,
                pointHoverRadius: 5,

                pointBackgroundColor: accentColor,
                pointBorderColor: accentColor
            }]
        },

        options: {

            responsive: true,
            maintainAspectRatio: false,
            animation: false,

            interaction: {
                mode: "index",
                intersect: false
            },

            plugins: {

                legend: {
                    display: false
                },

                tooltip: {
                    callbacks: {
                        label: context =>
                            formatCurrency(context.parsed.y)
                    }
                }
            },

            scales: {

                x: {
                    grid: {
                        display: false
                    },

                    ticks: {
                        color: textColor,
                        maxRotation: 0,
                        autoSkip: true
                    }
                },

                y: {
                    beginAtZero: true,

                    grid: {
                        color: borderColor
                    },

                    ticks: {
                        color: textColor,
                        callback: value => formatCurrency(value)
                    }
                }
            }
        }
    });
}
