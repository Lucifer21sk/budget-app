import { renderDashboard, loadDashboard } from "./dashboard.js";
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

function getPreferredTheme() {
    const savedTheme = localStorage.getItem("budget-app-theme");

    if (savedTheme) {
        return savedTheme;
    }

    return window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
}

function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);

    localStorage.setItem("budget-app-theme", theme);

    if (theme === "dark") {
        themeIcon.setAttribute("data-lucide", "sun");
        themeLabel.textContent = "Light mode";
    } else {
        themeIcon.setAttribute("data-lucide", "moon");
        themeLabel.textContent = "Dark mode";
    }

    refreshIcons();
}

themeToggle.addEventListener("click", () => {
    const currentTheme =
        document.documentElement.getAttribute("data-theme");

    const newTheme = currentTheme === "dark" ? "light" : "dark";

    applyTheme(newTheme);

    const savingsPage = document.querySelector("#dashboard-content .savings-page");
    if (savingsPage) renderSavingsDevelopmentChart(savingsPage);
    refreshIncomeTheme();
    refreshExpensesTheme();
    refreshInvestmentsTheme();
});

applyTheme(getPreferredTheme());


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

function updateDate() {
    const today = new Date();

    currentDate.textContent = today.toLocaleDateString("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric"
    });
}

updateDate();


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

    const pageHeader = document.querySelector(".page-header");

    if (pageHeader) {
        pageHeader.style.display = page === "dashboard" ? "block" : "none";
    }

    const container = document.getElementById("dashboard-content");

    if (!container) return;

    currentPage = page;
    destroyIncomePage();
    destroyExpensesPage();
    destroyInvestmentsPage();
    destroySavingsDevelopmentChart();

    if (page === "dashboard") {
        renderDashboard(container);
        loadDashboard(container);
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

initializeAuth(authenticated => {
    signedIn = authenticated;
    if (signedIn) {
        initializeApp();
    } else {
        currentPage = undefined;
        destroyIncomePage();
        destroyExpensesPage();
        destroyInvestmentsPage();
        destroySavingsDevelopmentChart();
        document.getElementById("dashboard-content").replaceChildren();
    }
});
