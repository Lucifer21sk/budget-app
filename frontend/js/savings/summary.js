import { progressPercent, savingsMoney } from "./utils.js";

export function updateSavingsSummary(goals, container) {

    const activeGoals = goals.filter(goal => Number(goal.is_active) === 1);

    const totalSaved = activeGoals.reduce(
        (sum, goal) => sum + Number(goal.current_balance_cents || 0),
        0
    );

    const totalTarget = activeGoals.reduce(
        (sum, goal) => sum + Number(goal.target_amount_cents || 0),
        0
    );

    const progress = progressPercent(totalSaved, totalTarget);

    container.querySelector("#total-saved").textContent =
        savingsMoney(totalSaved);

    container.querySelector("#total-target").textContent =
        savingsMoney(totalTarget);

    container.querySelector("#active-goals").textContent =
        activeGoals.length;

    container.querySelector("#overall-progress").textContent =
        `${progress.toFixed(1)}%`;
}
