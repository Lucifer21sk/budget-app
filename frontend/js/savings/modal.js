import { mountGoalActions } from "./goals.js";
import { loadTransactionHistory, mountTransactionActions } from "./transactions.js";
import { progressPercent, savingsMoney } from "./utils.js";

export const savingsModalMarkup = `
        <!-- Savings goal details modal -->
        <div class="savings-modal-overlay" id="savings-modal" style="display: none;">

            <div class="savings-modal" role="dialog" aria-modal="true" aria-labelledby="modal-goal-name">

                <div class="savings-modal-header">
                    <div>
                        <h2 id="modal-goal-name">Savings goal</h2>
                        <p>Goal details and transaction history</p>
                    </div>

                    <button type="button" class="modal-close-button" id="close-savings-modal" aria-label="Close">
                        <i data-lucide="x"></i>
                    </button>
                </div>

                <div id="savings-modal-content"></div>

                <!-- DELETE CONFIRMATION -->
                <div class="delete-confirmation" id="delete-confirmation" style="display: none;">
                    <div class="delete-confirmation-icon">
                        <i data-lucide="alert-triangle"></i>
                    </div>

                    <h3>Delete savings goal?</h3>

                    <p>
                        Are you sure you want to delete this goal?
                        All associated transactions will also be permanently deleted.
                    </p>

                    <div class="delete-confirmation-actions">
                        <button type="button" class="secondary-button" data-delete-cancel>
                            Cancel
                        </button>

                        <button type="button" class="delete-confirm-button" data-delete-confirm>
                            <i data-lucide="trash-2"></i>
                            Delete goal
                        </button>
                    </div>
                </div>

                <!-- TRANSACTION DELETE CONFIRMATION -->
                <div class="delete-confirmation"
                    id="transaction-delete-confirmation"
                    style="display: none;">

                    <div class="delete-confirmation-icon">
                        <i data-lucide="alert-triangle"></i>
                    </div>

                    <h3>Delete transaction?</h3>

                    <p>
                        Are you sure you want to delete this transaction?
                        This action cannot be undone.
                    </p>

                    <div class="delete-confirmation-actions">
                        <button type="button" class="secondary-button"
                            data-transaction-delete-cancel>
                            Cancel
                        </button>

                        <button type="button" class="delete-confirm-button"
                            data-transaction-delete-confirm>
                            <i data-lucide="trash-2"></i>
                            Delete transaction
                        </button>
                    </div>
                </div>

            </div>

        </div>
`;

export function mountSavingsModal(container, { findGoal, refresh, getHistory }) {
    const modal = container.querySelector("#savings-modal");
    const content = modal.querySelector("#savings-modal-content");
    let view = null;

    function close() {
        view = null;
        modal.style.display = "none";
    }

    function open(goal) {
        view = {};
        for (const confirmation of modal.querySelectorAll(".delete-confirmation")) {
            confirmation.style.display = "none";
            confirmation.querySelector(".delete-confirm-button").disabled = false;
        }
        renderSavingsModal(goal, modal, content);
        loadTransactionHistory(content.querySelector("#modal-transaction-history"), goal, getHistory);
    }

    function captureView() {
        const current = view;
        return () => view === current && container.isConnected;
    }

    const context = { modal, content, findGoal, refresh, getHistory, open, close, captureView };
    const goals = mountGoalActions(context);
    const transactions = mountTransactionActions(context);

    modal.querySelector("#close-savings-modal").addEventListener("click", close);
    modal.addEventListener("click", event => {
        if (event.target === modal) {
            close();
            return;
        }
        const button = event.target.closest("button");
        if (!button || button.disabled) return;
        if (!goals.click(button)) transactions.click(button);
    });
    modal.addEventListener("submit", event => {
        event.preventDefault();
        if (!goals.submit(event.target)) transactions.submit(event.target);
    });

    return { open };
}

function renderSavingsModal(goal, modal, content) {
    content.dataset.goalId = goal.id;

    const current = Number(goal.current_balance_cents || 0);
    const target = Number(goal.target_amount_cents || 0);
    const progress = progressPercent(current, target);
    const money = amount => savingsMoney(amount, goal.currency || "EUR");

    modal.querySelector("#modal-goal-name").textContent = goal.name;

    content.innerHTML = `
        <div class="modal-balance-section">
            <span class="modal-label">Current balance</span>
            <h1>${money(current)}</h1>
            <p>Target: ${money(target)}</p>
            <div class="savings-progress modal-progress">
                <div class="savings-progress-fill" style="width: ${progress}%"></div>
            </div>
            <div class="modal-progress-info">
                <span>${progress.toFixed(1)}% completed</span>
                <span>${money(Math.max(target - current, 0))} remaining</span>
            </div>
        </div>

        <div class="modal-action-grid">
            <button type="button" class="modal-action deposit-action" data-modal-action="deposit">
                <i data-lucide="plus-circle"></i>
                <strong>Deposit</strong>
                <span>Add money to this goal</span>
            </button>
            <button type="button" class="modal-action withdraw-action" data-modal-action="withdraw">
                <i data-lucide="minus-circle"></i>
                <strong>Withdraw</strong>
                <span>Take money out</span>
            </button>
        </div>

        <div class="modal-history-section">
            <div class="modal-section-header">
                <h3>Transaction history</h3>
                <span>Recent activity</span>
            </div>
            <div id="modal-transaction-history" class="modal-transaction-history"></div>
        </div>

        <div class="modal-goal-settings">
            <div>
                <span>Target date</span>
                <strong>${goal.target_date || "Not set"}</strong>
            </div>
            <div>
                <span>Status</span>
                <strong>${Number(goal.is_active) === 1 ? "Active" : "Inactive"}</strong>
            </div>
        </div>

        <div class="modal-footer-actions">
            <button type="button" class="secondary-button" data-modal-action="edit">
                <i data-lucide="pencil"></i>
                Edit goal
            </button>
            <button type="button" class="delete-button" data-modal-action="delete">
                <i data-lucide="trash-2"></i>
                Delete goal
            </button>
        </div>
    `;

    modal.style.display = "flex";

    window.lucide?.createIcons();
}
