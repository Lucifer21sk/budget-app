import { getDashboard } from "./api.js";
import { mountMonthNavigation } from "./month-navigation.js";
import { mountDashboardCharts } from "./dashboard/charts.js";
import { layout, renderMonth, renderOverview } from "./dashboard/views.js";

let active;

export function destroyDashboard() {
    active?.charts.destroy();
    active = null;
}

export function refreshDashboardTheme() {
    active?.charts.render();
}

export function renderDashboard(host) {
    destroyDashboard();
    host.innerHTML = layout();
    const page = host.firstElementChild;
    const status = page.querySelector(".dash-load");
    const retry = page.querySelector(".dash-retry");
    const mounted = { charts: mountDashboardCharts(page) };
    active = mounted;
    let overviewLoaded = false;
    let request = 0;
    let month = mountMonthNavigation(page.querySelector("nav"), next => {
        month = next;
        load();
    });

    async function load() {
        const version = ++request;
        const monthlyOnly = overviewLoaded;
        status.textContent = monthlyOnly ? "Loading selected month…" : "Loading dashboard…";
        retry.hidden = true;
        renderMonth(page, null);
        try {
            const data = await getDashboard(month, monthlyOnly);
            if (active !== mounted || version !== request) return;
            if (!monthlyOnly) {
                renderOverview(page, data);
                mounted.charts.load(data);
                overviewLoaded = true;
            }
            renderMonth(page, data);
            status.textContent = "";
        } catch {
            if (active !== mounted || version !== request) return;
            status.textContent = monthlyOnly ? "Could not load this month." : "Could not load dashboard.";
            retry.hidden = false;
        }
        window.lucide?.createIcons();
    }

    retry.addEventListener("click", load);
    window.lucide?.createIcons();
    load();
}
