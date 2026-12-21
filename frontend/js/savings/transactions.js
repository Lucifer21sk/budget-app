import { createSavingsTransaction, deleteSavingsTransaction, updateSavingsTransaction } from "../api.js";
import { localDateKey } from "../month-navigation.js";
import { escapeHTML, dateLabel } from "../shared/format.js";
import { savingsMoney } from "./utils.js";

export async function loadTransactionHistory(historyContainer, goal, getHistory) {
    historyContainer.innerHTML = `
        <p class="history-loading">Loading transactions...</p>
    `;

    try {
        const transactions = await getHistory(goal.id);
        if (!historyContainer.isConnected) return;

        if (!transactions.length) {
            historyContainer.innerHTML = `
                <div class="empty-state">
                    <i data-lucide="receipt"></i>
                    <p>No transactions yet.</p>
                    <span>Your deposits and withdrawals will appear here.</span>
                </div>
            `;

            if (window.lucide) window.lucide.createIcons();
            return;
        }

        const money = amount => savingsMoney(Math.abs(Number(amount)), goal.currency || "EUR");

        historyContainer.innerHTML = transactions.map(transaction => {
            const isDeposit = transaction.transaction_type === "deposit";

            const date = dateLabel(transaction.transaction_date);

            return `
                <div class="modal-transaction-item">

                    <div class="transaction-icon ${isDeposit ? "deposit" : "withdrawal"}">
                        <i data-lucide="${isDeposit ? "arrow-down-left" : "arrow-up-right"}"></i>
                    </div>

                    <div class="transaction-details">
                        <strong>${isDeposit ? "Deposit" : "Withdrawal"}</strong>
                        <span>${date}</span>
                        ${transaction.notes ? `<span>${escapeHTML(transaction.notes)}</span>` : ""}
                    </div>

                    <strong class="transaction-amount ${isDeposit ? "deposit" : "withdrawal"}">
                        ${isDeposit ? "+" : "−"}${money(transaction.amount_cents)}
                    </strong>

                    <div class="transaction-actions">
                        <button type="button"
                            class="transaction-edit-button"
                            data-transaction-edit="${transaction.id}"
                            aria-label="Edit transaction">
                            <i data-lucide="pencil"></i>
                        </button>

                        <button type="button"
                            class="transaction-delete-button"
                            data-transaction-delete="${transaction.id}"
                            aria-label="Delete transaction">
                            <i data-lucide="trash-2"></i>
                        </button>
                    </div>

                </div>
            `;
        }).join("");

        if (window.lucide) window.lucide.createIcons();

    } catch (error) {
        if (!historyContainer.isConnected) return;
        console.error("Could not load savings transactions:", error);

        historyContainer.innerHTML = `
            <p class="form-error">Could not load transaction history.</p>
        `;
    }
}

function showEditForm(content, transaction) {
    const transactionId = Number(transaction.id);
    content.querySelector(".modal-transaction-edit-form")?.remove();

    const editForm = `
        <form class="modal-transaction-edit-form" data-transaction-id="${transactionId}">
            <h3>Edit transaction</h3>

            <label for="edit-transaction-type">Type</label>
            <select id="edit-transaction-type" required>
                <option value="deposit"
                    ${transaction.transaction_type === "deposit" ? "selected" : ""}>
                    Deposit
                </option>
                <option value="withdrawal"
                    ${transaction.transaction_type === "withdrawal" ? "selected" : ""}>
                    Withdrawal
                </option>
            </select>

            <label for="edit-transaction-amount">Amount (€)</label>
            <input type="number" id="edit-transaction-amount"
                min="0.01" step="0.01"
                value="${(Number(transaction.amount_cents) / 100).toFixed(2)}"
                required>

            <label for="edit-transaction-date">Date</label>
            <input type="date" id="edit-transaction-date"
                value="${transaction.transaction_date}" required>

            <label for="edit-transaction-notes">Notes</label>
            <input type="text" id="edit-transaction-notes"
                maxlength="500"
                value="${escapeHTML(transaction.notes || "")}">

            <p class="modal-form-error" style="display: none;"></p>

            <div class="modal-form-actions">
                <button type="button" class="secondary-button"
                    data-cancel-transaction-edit>
                    Cancel
                </button>

                <button type="submit" class="deposit-action">
                    Save changes
                </button>
            </div>
        </form>
    `;

    content.querySelector(".modal-transaction-history")
        .insertAdjacentHTML("beforebegin", editForm);
}

function showAmountForm(content, action) {
    content.querySelector(".modal-amount-form")?.remove();

    const isDeposit = action === "deposit";

    const formHTML = `
        <form class="modal-amount-form" data-transaction-type="${action}">
            <h3>${isDeposit ? "Deposit money" : "Withdraw money"}</h3>
            <p>${isDeposit
                ? "Add money to your savings goal."
                : "Take money out of your savings goal."}</p>

            <label for="modal-amount">Amount (€)</label>

            <input type="number" id="modal-amount" name="amount"
                min="0.01" step="0.01" placeholder="0.00" required>

            <p class="modal-form-error" style="display: none;"></p>

            <div class="modal-form-actions">
                <button type="button" class="secondary-button" data-cancel-amount>
                    Cancel
                </button>

                <button type="submit"
                    class="${isDeposit ? "deposit-action" : "withdraw-action"}">
                    Confirm ${isDeposit ? "Deposit" : "Withdrawal"}
                </button>
            </div>
        </form>
    `;

    content.querySelector(".modal-action-grid")
        .insertAdjacentHTML("afterend", formHTML);

    content.querySelector("#modal-amount").focus();
}

export function mountTransactionActions({ modal, content, findGoal, refresh, getHistory, open, captureView }) {
    const confirmation = modal.querySelector("#transaction-delete-confirmation");

    async function refreshGoal(goalId, isCurrent) {
        await refresh();
        const goal = findGoal(goalId);
        if (goal && isCurrent()) open(goal);
    }

    async function editTransaction(button) {
        const transactionId = Number(button.dataset.transactionEdit);
        const isCurrent = captureView();
        try {
            const transactions = await getHistory(Number(content.dataset.goalId));
            if (!isCurrent()) return;
            const transaction = transactions.find(item => Number(item.id) === transactionId);
            if (!transaction) throw new Error("Transaction not found.");
            showEditForm(content, transaction);
        } catch (error) {
            if (!isCurrent()) return;
            console.error("Could not load transaction:", error);
            alert(error.message || "Could not load transaction.");
        }
    }

    async function removeTransaction(button) {
        const id = Number(confirmation.dataset.transactionId);
        const goalId = Number(content.dataset.goalId);
        const isCurrent = captureView();
        button.disabled = true;
        try {
            await deleteSavingsTransaction(id);
            if (isCurrent()) confirmation.style.display = "none";
            await refreshGoal(goalId, isCurrent);
        } catch (error) {
            if (!isCurrent()) return;
            console.error("Could not delete transaction:", error);
            alert(error.message || "Could not delete transaction.");
            button.disabled = false;
        }
    }

    async function saveTransaction(form) {
        const transactionId = Number(form.dataset.transactionId);
        const goalId = Number(content.dataset.goalId);
        const isCurrent = captureView();
        const amount = Number(
            form.querySelector("#edit-transaction-amount").value
        );

        const errorElement = form.querySelector(".modal-form-error");
        const saveButton = form.querySelector('button[type="submit"]');

        if (saveButton.disabled) return;

        if (!Number.isFinite(amount) || amount <= 0) {
            errorElement.textContent = "Please enter a valid amount.";
            errorElement.style.display = "block";
            return;
        }

        const updates = {
            transactionType: form.querySelector("#edit-transaction-type").value,
            amountCents: Math.round(amount * 100),
            transactionDate: form.querySelector("#edit-transaction-date").value,
            notes: form.querySelector("#edit-transaction-notes").value.trim() || null
        };

        saveButton.disabled = true;

        try {
            await updateSavingsTransaction(transactionId, updates);
            await refreshGoal(goalId, isCurrent);
        } catch (error) {
            console.error("Could not update transaction:", error);

            errorElement.textContent =
                error.message || "Could not update transaction.";

            errorElement.style.display = "block";
            saveButton.disabled = false;
        }
    }

    async function saveAmount(form) {
        const goalId = Number(content.dataset.goalId);
        const isCurrent = captureView();
        const action = form.dataset.transactionType;
        const amountInput = form.querySelector("#modal-amount");
        const errorElement = form.querySelector(".modal-form-error");
        const submitButton = form.querySelector('button[type="submit"]');

        const amount = Number(amountInput.value);

        if (submitButton.disabled) return;

        if (!Number.isFinite(amount) || amount <= 0) {
            errorElement.textContent = "Please enter a valid amount.";
            errorElement.style.display = "block";
            return;
        }

        const amountCents = Math.round(amount * 100);

        try {
            submitButton.disabled = true;
            submitButton.textContent = "Processing...";

            await createSavingsTransaction(
                goalId,
                action === "deposit" ? "deposit" : "withdrawal",
                amountCents,
                localDateKey()
            );
            await refreshGoal(goalId, isCurrent);
        } catch (error) {
            errorElement.textContent =
                error.message || "Could not save the transaction.";
            errorElement.style.display = "block";

            submitButton.disabled = false;
            submitButton.textContent =
                action === "deposit" ? "Confirm Deposit" : "Confirm Withdrawal";
        }
    }

    return {
        click(button) {
            if (button.matches("[data-transaction-edit]")) editTransaction(button);
            else if (button.matches("[data-cancel-transaction-edit]")) {
                content.querySelector(".modal-transaction-edit-form")?.remove();
            } else if (button.matches("[data-transaction-delete-cancel]")) confirmation.style.display = "none";
            else if (button.matches("[data-transaction-delete-confirm]")) removeTransaction(button);
            else if (button.matches("[data-transaction-delete]")) {
                confirmation.dataset.transactionId = button.dataset.transactionDelete;
                confirmation.style.display = "block";
                window.lucide?.createIcons();
            } else if (button.matches("[data-cancel-amount]")) {
                content.querySelector(".modal-amount-form")?.remove();
            } else if (["deposit", "withdraw"].includes(button.dataset.modalAction)) {
                showAmountForm(content, button.dataset.modalAction);
            }
        },
        submit(form) {
            if (form.matches(".modal-transaction-edit-form")) saveTransaction(form);
            else if (form.matches(".modal-amount-form")) saveAmount(form);
        }
    };
}
