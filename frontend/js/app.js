import { destroySettings, renderSettings } from "./settings.js";
import { appearance, clearPreferences, loadPreferences, observePreferences, updatePreferences } from "./settings/preferences.js";
import { dateLabel } from "./shared/format.js";
import { localDateKey } from "./month-navigation.js";
import { renderDashboard, destroyDashboard, refreshDashboardTheme } from "./dashboard.js";
import { initializeAuth } from "./auth.js";
import { renderSavingsPage } from "./savings.js";
import { destroySavingsDevelopmentChart, renderSavingsDevelopmentChart } from "./savings-chart.js";
import { destroyIncomePage, refreshIncomeTheme, renderIncomePage } from "./income.js";
import { destroyExpensesPage, refreshExpensesTheme, renderExpensesPage } from "./expenses.js";
import { destroyInvestmentsPage, refreshInvestmentsTheme, renderInvestmentsPage } from "./investments.js";
/* ========================================
   1. THEME MANAGEMENT
======================================== */

const themeToggle = document.getElementById("theme-toggle");
const themeIcon = document.getElementById("theme-icon");
const themeLabel = document.getElementById("theme-label");

themeToggle.addEventListener("click", async () => {
    const status = document.getElementById("theme-status");
    themeToggle.disabled = true;
    status.textContent = "";
    try {
        await updatePreferences({ theme: appearance() === "dark" ? "light" : "dark" });
    } catch {
        status.textContent = "Could not save theme.";
    } finally {
        themeToggle.disabled = false;
    }
});
/* ========================================
   2. ICON MANAGEMENT
======================================== */

function refreshIcons() {
    if (window.lucide) {
        window.lucide.createIcons();
    }
}


/* ========================================
   3. CURRENT DATE
======================================== */

const currentDate = document.getElementById("current-date");

observePreferences(() => {
    const theme = appearance();
    const previous = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = theme;
    themeIcon.setAttribute("data-lucide", theme === "dark" ? "sun" : "moon");
    themeLabel.textContent = theme === "dark" ? "Light mode" : "Dark mode";
    currentDate.textContent = dateLabel(localDateKey());
    refreshIcons();
    if (theme === previous) return;
    const savings = document.querySelector("#dashboard-content .savings-page");
    if (savings) renderSavingsDevelopmentChart(savings);
    refreshIncomeTheme();
    refreshExpensesTheme();
    refreshInvestmentsTheme();
    refreshDashboardTheme();
});
/* ========================================
   4. PAGE NAVIGATION
======================================== */

const navigationItems = document.querySelectorAll(".nav-item[data-page]");
const pageTitle = document.getElementById("current-page-title");

let currentPage;
let signedIn = false;

function navigateToPage(page) {
    if (page === currentPage) return;
    navigationItems.forEach(item => {
        item.classList.toggle(
            "active",
            item.dataset.page === page
        );
    });

    const activeItem = [...navigationItems].find(item => item.dataset.page === page);

    if (!activeItem) {
        return;
    }

    const title = activeItem.querySelector("span").textContent;

    pageTitle.textContent = title;

    const container = document.getElementById("dashboard-content");

    if (!container) return;

    currentPage = page;
    destroySettings();
    destroyDashboard();
    destroyIncomePage();
    destroyExpensesPage();
    destroyInvestmentsPage();
    destroySavingsDevelopmentChart();

    if (page === "dashboard") {
        renderDashboard(container);
    }
    else if (page === "savings") {
        renderSavingsPage(container);
    }
    else if (page === "income") {
        renderIncomePage(container);
    }
    else if (page === "expenses") {
        renderExpensesPage(container);
    }
    else if (page === "settings") {
        renderSettings(container);
    }
    else if (page === "investments") {
        renderInvestmentsPage(container);
    }
    else {
        container.textContent = "";
    }
}

window.addEventListener("hashchange", initializeApp);


/* ========================================
   5. MOBILE SIDEBAR
======================================== */

const mobileMenuButton = document.getElementById("mobile-menu-button");
const sidebar = document.querySelector(".sidebar");

mobileMenuButton.addEventListener("click", () => {
    sidebar.classList.toggle("open");
});

navigationItems.forEach(item => {
    item.addEventListener("click", () => {
        sidebar.classList.remove("open");
    });
});


/* ========================================
   6. INITIALIZE APPLICATION
======================================== */

function initializeApp() {
    if (!signedIn) return;
    const initialPage = window.location.hash.replace("#", "");

    if (initialPage) {
        navigateToPage(initialPage);
    } else {
        navigateToPage("dashboard");
    }

    refreshIcons();
}

let authGeneration = 0;
initializeAuth(async authenticated => {
    const generation = ++authGeneration;
    if (authenticated) {
        await loadPreferences().catch(() => {});
        if (generation !== authGeneration) return;
        signedIn = true;
        initializeApp();
    } else {
        signedIn = false;
        currentPage = undefined;
        clearPreferences();
        destroySettings();
        destroyDashboard();
        destroyIncomePage();
        destroyExpensesPage();
        destroyInvestmentsPage();
        destroySavingsDevelopmentChart();
        document.getElementById("dashboard-content").replaceChildren();
    }
});