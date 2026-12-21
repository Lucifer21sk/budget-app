import { createSavingsGoal, deleteSavingsGoal, updateSavingsGoal } from "../api.js";
import { escapeHTML } from "../shared/format.js";
import { progressPercent, savingsMoney } from "./utils.js";

function renderSavingsGoals(goals, container) {

    if (goals.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <i data-lucide="piggy-bank"></i>
                <h3>No savings goals yet</h3>
                <p>Create your first goal to start tracking your savings.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = goals.map(goal => {

        const current = Number(goal.current_balance_cents || 0);
        const target = Number(goal.target_amount_cents || 0);

        const progress = progressPercent(current, target);
        const money = amount => savingsMoney(amount, goal.currency || "EUR");

        const active = Number(goal.is_active) === 1;
        const completed = current >= target;

        return `
            <div
                class="savings-goal-card"
                data-goal-id="${goal.id}"
                role="button"
                tabindex="0"
                aria-label="View ${escapeHTML(goal.name)} details"
            >

                <div class="savings-goal-card-header">
                    <div>
                        <h4>${escapeHTML(goal.name)}</h4>
                        <span class="savings-goal-status ${active ? "active" : "inactive"}">
                            ${active ? "Active" : "Inactive"}
                        </span>
                    </div>

                    <i data-lucide="arrow-up-right" class="goal-expand-icon"></i>
                </div>

                <div class="savings-goal-balance">
                    <strong>${money(current)}</strong>
                    <span>of ${money(target)}</span>
                </div>

                <div class="savings-progress">
                    <div
                        class="savings-progress-fill"
                        style="width: ${progress}%"
                    ></div>
                </div>

                <div class="savings-goal-progress-info">
                    <span>${progress.toFixed(1)}% completed</span>
                    <span>
                        ${completed
                            ? "Target reached"
                            : money(Math.max(target - current, 0)) + " remaining"}
                    </span>
                </div>

            </div>
        `;

    }).join("");
    window.lucide?.createIcons();
}

function goalMatchesFilter(goal, filter) {
    if (filter === "active") return Number(goal.is_active) === 1;
    if (filter === "completed") return Number(goal.current_balance_cents) >= Number(goal.target_amount_cents);
    return true;
}

export function mountSavingsGoals(container, { findGoal, readGoals, open, refresh }) {
    const filter = container.querySelector("#savings-filter");
    const list = container.querySelector("#savings-goals-list");
    const render = () => renderSavingsGoals(readGoals().filter(goal => goalMatchesFilter(goal, filter.value)), list);
    filter.addEventListener("change", render);

    function openCard(event) {
        const card = event.target.closest(".savings-goal-card");
        if (!card) return;
        event.preventDefault();
        const goal = findGoal(card.dataset.goalId);
        if (goal) open(goal);
    }
    list.addEventListener("click", openCard);
    list.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") openCard(event);
    });

    const addButton = container.querySelector("#add-savings-goal");
    const formPanel = container.querySelector("#savings-form-panel");
    const cancelButton = container.querySelector("#cancel-new-goal");
    const newGoalForm = container.querySelector("#new-savings-form");

    addButton.addEventListener("click", () => {
        formPanel.style.display = "block";
        container.querySelector("#new-goal-name").focus();
    });

    cancelButton.addEventListener("click", () => {
        formPanel.style.display = "none";
        newGoalForm.reset();
        container.querySelector("#new-goal-error").textContent = "";
    });

    newGoalForm.addEventListener("submit", async (event) => {
        event.preventDefault();

        const name = container.querySelector("#new-goal-name").value.trim();
        const target = Number(container.querySelector("#new-goal-target").value);
        const targetDate = container.querySelector("#new-goal-date").value;

        const errorElement = container.querySelector("#new-goal-error");
        const submitButton = newGoalForm.querySelector('button[type="submit"]');

        if (submitButton.disabled) return;
        errorElement.textContent = "";

        if (!name || !Number.isFinite(target) || target <= 0) {
            errorElement.textContent = "Please enter a valid name and target amount.";
            return;
        }

        submitButton.disabled = true;
        submitButton.textContent = "Creating...";

        try {
            await createSavingsGoal(
                name,
                Math.round(target * 100),
                targetDate
            );

            newGoalForm.reset();
            formPanel.style.display = "none";

            await refresh();

        } catch (error) {
            errorElement.textContent =
                error.message || "Could not create savings goal.";
        } finally {
            submitButton.disabled = false;
            submitButton.textContent = "Create goal";
        }
    });

    return { render, list };
}

function showEditForm(content, goal) {
    content.querySelector(".modal-edit-form")?.remove();
    const editForm = `
        <form class="modal-edit-form">
            <h3>Edit savings goal</h3>

            <label for="edit-goal-name">Goal name</label>
            <input type="text" id="edit-goal-name"
                value="${escapeHTML(goal.name)}" maxlength="100" required>

            <label for="edit-goal-target">Target amount (€)</label>
            <input type="number" id="edit-goal-target"
                min="0.01" step="0.01"
                value="${(Number(goal.target_amount_cents) / 100).toFixed(2)}"
                required>

            <label for="edit-goal-date">Target date</label>
            <input type="date" id="edit-goal-date"
                value="${goal.target_date || ""}">

            <label class="modal-checkbox-label">
                <input type="checkbox" id="edit-goal-active"
                    ${Number(goal.is_active) === 1 ? "checked" : ""}>
                Active goal
            </label>

            <p class="modal-form-error" style="display: none;"></p>

            <div class="modal-form-actions">
                <button type="button" class="secondary-button" data-cancel-edit>
                    Cancel
                </button>
                <button type="submit" class="deposit-action">
                    Save changes
                </button>
            </div>
        </form>
    `;

    content.querySelector(".modal-footer-actions")
        .insertAdjacentHTML("beforebegin", editForm);
}

export function mountGoalActions({ modal, content, findGoal, refresh, open, close, captureView }) {
    const confirmation = modal.querySelector("#delete-confirmation");
    const selectedFilter = modal.closest(".savings-page").querySelector("#savings-filter");

    async function removeGoal(button) {
        const id = Number(content.dataset.goalId);
        const isCurrent = captureView();
        button.disabled = true;
        try {
            await deleteSavingsGoal(id);
            if (isCurrent()) close();
            await refresh();
        } catch (error) {
            console.error("Could not delete savings goal:", error);
            if (isCurrent()) {
                alert(error.message || "Could not delete savings goal.");
                button.disabled = false;
            }
        }
    }

    async function saveGoal(form) {
        const goalId = Number(content.dataset.goalId);
        const isCurrent = captureView();
        const name = form.querySelector("#edit-goal-name").value.trim();
        const targetAmount = Number(
            form.querySelector("#edit-goal-target").value
        );
        const targetDate =
            form.querySelector("#edit-goal-date").value || null;
        const isActive =
            form.querySelector("#edit-goal-active").checked;

        const errorElement = form.querySelector(".modal-form-error");
        const submitButton = form.querySelector('button[type="submit"]');

        if (submitButton.disabled) return;

        if (!name || !Number.isFinite(targetAmount) || targetAmount <= 0) {
            errorElement.textContent = "Please enter a valid name and target amount.";
            errorElement.style.display = "block";
            return;
        }

        try {
            submitButton.disabled = true;
            submitButton.textContent = "Saving...";

            await updateSavingsGoal(goalId, {
                name,
                targetAmountCents: Math.round(targetAmount * 100),
                targetDate,
                isActive: isActive
            });

            await refresh();
            if (!isCurrent()) return;

            const updatedGoal = findGoal(goalId);
            if (updatedGoal && goalMatchesFilter(updatedGoal, selectedFilter.value)) open(updatedGoal);
            else close();
        } catch (error) {
            errorElement.textContent =
                error.message || "Could not update the savings goal.";
            errorElement.style.display = "block";
            submitButton.disabled = false;
            submitButton.textContent = "Save changes";
        }
    }

    return {
        click(button) {
            if (button.matches("[data-delete-confirm]")) removeGoal(button);
            else if (button.matches("[data-delete-cancel]")) confirmation.style.display = "none";
            else if (button.matches("[data-cancel-edit]")) content.querySelector(".modal-edit-form")?.remove();
            else if (button.dataset.modalAction === "delete") {
                confirmation.style.display = "block";
                window.lucide?.createIcons();
            } else if (button.dataset.modalAction === "edit") {
                const goal = findGoal(content.dataset.goalId);
                if (goal) showEditForm(content, goal);
            } else return false;
            return true;
        },
        submit(form) {
            if (!form.matches(".modal-edit-form")) return false;
            saveGoal(form);
            return true;
        }
    };
}
