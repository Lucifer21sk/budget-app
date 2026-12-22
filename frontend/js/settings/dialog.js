import { escapeHTML } from "../shared/format.js";

export function openDialog(title, body) {
    const dialog = document.createElement("dialog");
    dialog.className = "income-dialog settings-dialog";
    dialog.innerHTML = `<header class="settings-card-heading"><h2>${escapeHTML(title)}</h2>
        <button class="icon-button" type="button" data-close aria-label="Close dialog"><i data-lucide="x"></i></button></header>
        <div class="income-dialog-body">${body}</div>`;
    dialog.addEventListener("click", event => {
        if (event.target.closest("[data-close]")) dialog.close();
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    window.lucide?.createIcons();
    dialog.showModal();
    return dialog;
}

export const formActions = (label = "Save") => `<div class="settings-actions">
    <button class="secondary-button" type="button" data-close>Cancel</button>
    <button class="primary-button" type="submit">${label}</button></div><p role="status" class="settings-message"></p>`;

export function handleForm(form, submit) {
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const button = form.querySelector('[type="submit"]');
        const status = form.querySelector('[role="status"]');
        if (button.disabled) return;
        button.disabled = true;
        status.textContent = "";
        try {
            await submit(new FormData(form));
        } catch (error) {
            status.textContent = error.message || "Could not save your changes.";
        } finally {
            button.disabled = false;
        }
    });
}
