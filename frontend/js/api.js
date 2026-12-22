
/* ========================================
   CENTRAL API REQUEST FUNCTION
======================================== */

async function apiRequest(endpoint, options = {}) {

    const config = {
        method: options.method || "GET",

        credentials: "include",

        headers: {
            "Content-Type": "application/json",
            ...options.headers
        }
    };

    if (options.body !== undefined) {
        config.body = JSON.stringify(options.body);
    }

    try {
        const response = await fetch(
            endpoint,
            config
        );

        const data = await response.json().catch(() => null);

        if (!response.ok) {
            throw new Error(
                data?.message ||
                data?.error ||
                `Request failed with status ${response.status}`
            );
        }

        return data;

    } catch (error) {
        console.error("API Error:", error);
        throw error;
    }
}


/* ========================================
   AUTHENTICATION
======================================== */

export async function getSession() {
    return apiRequest("/api/auth/get-session");
}

export function getAppConfig() {
    return apiRequest("/api/config");
}

export async function login(email, password) {
    return apiRequest("/api/auth/sign-in/email", {
        method: "POST",
        body: { email, password }
    });
}

export async function register(name, email, password) {
    return apiRequest("/api/auth/sign-up/email", {
        method: "POST",
        body: { name, email, password }
    });
}

export async function logout() {
    return apiRequest("/api/auth/sign-out", {
        method: "POST",
        body: {}
    });
}

export function settingsRequest(path = "", method = "GET", body) {
    return apiRequest(`/api/settings${path}`, { method, body });
}


/* ========================================
   DASHBOARD
======================================== */

export function getDashboard(month, monthlyOnly = false) {
    const path = monthlyOnly ? "/api/finance/dashboard/month" : "/api/finance/dashboard";
    return apiRequest(month ? `${path}?month=${encodeURIComponent(month)}` : path);
}

export function getDashboardDevelopment() {
    return apiRequest("/api/finance/dashboard/development");
}


/* ========================================
   INCOME
======================================== */

const incomeSourcesPath = "/api/finance/income-sources";
const incomeTransactionsPath = "/api/finance/income-transactions";

export async function getIncomeSources(month) {
    const query = month ? `?month=${encodeURIComponent(month)}` : "";
    return apiRequest(incomeSourcesPath + query);
}

export async function getIncomeTransactions() {
    return apiRequest(incomeTransactionsPath);
}

export function saveIncomeSource(body, id) {
    return saveIncomeRecord(incomeSourcesPath, body, id);
}

export function saveIncomeTransaction(body, id) {
    return saveIncomeRecord(incomeTransactionsPath, body, id);
}

function saveIncomeRecord(path, body, id) {
    return id
        ? apiRequest(`${path}/${id}`, { method: "PATCH", body })
        : apiRequest(path, { method: "POST", body });
}

export function deleteIncomeSource(id) {
    return apiRequest(`${incomeSourcesPath}/${id}`, { method: "DELETE" });
}

export function deleteIncomeTransaction(id) {
    return apiRequest(`${incomeTransactionsPath}/${id}`, { method: "DELETE" });
}


/* ========================================
   EXPENSES
======================================== */

export async function getFixedExpenses() {
    return apiRequest("/api/finance/fixed-expenses");
}

export async function getEverydayExpenses() {
    return apiRequest("/api/finance/everyday-expenses");
}

const expenseRoot = "/api/finance";
const expensePaths = {
    fixed: "fixed-expenses", everyday: "everyday-expenses",
    category: "expenses/categories", payment: "fixed-expenses/payments"
};

export function getExpenseMonth(month) {
    return apiRequest(`${expenseRoot}/expenses?month=${encodeURIComponent(month)}`);
}

export function ibkrRequest(path = "", method = "GET", body) {
    return apiRequest(`/api/finance/ibkr${path}`, { method, body });
}

export function getExpenseSetup() {
    return apiRequest(`${expenseRoot}/expenses/setup`);
}

export function getExpenseDevelopment() {
    return apiRequest(`${expenseRoot}/expenses/development`);
}

export function getFixedExpenseHistory(id) {
    return apiRequest(`${expenseRoot}/fixed-expenses/${id}/payments`);
}

export function saveExpenseRecord(type, body, id) {
    return saveIncomeRecord(`${expenseRoot}/${expensePaths[type]}`, body, id);
}

export function deleteExpenseRecord(type, id) {
    return apiRequest(`${expenseRoot}/${expensePaths[type]}/${id}`, { method: "DELETE" });
}


/* ========================================
   SAVINGS
======================================== */

export async function getSavingsGoals() {
    return apiRequest("/api/finance/savings/goals");
}

export async function createSavingsGoal(name, targetAmountCents, targetDate) {
    return apiRequest("/api/finance/savings/goals", {
        method: "POST",
        body: {
            name,
            targetAmountCents,
            currency: "EUR",
            targetDate: targetDate || null
        }
    });
}

// Update a savings goal
export async function updateSavingsGoal(id, updates) {
    return apiRequest(`/api/finance/savings/goals/${id}`, {
        method: "PATCH",
        body: updates
    });
}

// Delete a savings goal
export async function deleteSavingsGoal(id) {
    return apiRequest(`/api/finance/savings/goals/${id}`, {
        method: "DELETE"
    });
}

// Get transactions for a savings goal
export async function getSavingsTransactions(goalId) {
    return apiRequest(
        `/api/finance/savings/goals/${goalId}/transactions`
    );
}

// Create a deposit or withdrawal
export async function createSavingsTransaction(
    goalId,
    transactionType,
    amountCents,
    transactionDate,
    notes = null
) {
    return apiRequest(
        `/api/finance/savings/goals/${goalId}/transactions`,
        {
            method: "POST",
            body: {
                transactionType,
                amountCents,
                transactionDate,
                notes
            }
        }
    );
}

// Update a savings transaction
export async function updateSavingsTransaction(id, updates) {
    return apiRequest(`/api/finance/savings/transactions/${id}`, {
        method: "PATCH",
        body: updates
    });
}

// Delete a savings transaction
export async function deleteSavingsTransaction(id) {
    return apiRequest(`/api/finance/savings/transactions/${id}`, {
        method: "DELETE"
    });
}

/* ========================================
   INVESTMENTS
======================================== */

export async function getInvestmentAccounts() {
    return apiRequest("/api/finance/investment-accounts");
}

export async function getInvestments() {
    return apiRequest("/api/finance/investments");
}

export async function getInvestmentTransactions() {
    return apiRequest("/api/finance/investment-transactions");
}
