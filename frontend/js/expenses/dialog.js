import { escapeHTML as escape } from "../shared/format.js";

export const dialogMarkup = `<dialog class="income-dialog" aria-labelledby="expense-dialog-title">
    <header class="income-section-heading">
        <h2 id="expense-dialog-title" tabindex="-1"></h2>
        <button type="button" class="modal-close-button" data-close aria-label="Close"><i data-lucide="x"></i></button>
    </header>
    <div class="income-dialog-body"></div>
</dialog>`;

export function mountExpenseDialog(dialog, refresh) {
    const body = dialog.querySelector(".income-dialog-body");
    const title = dialog.querySelector("h2");
    const close = dialog.querySelector("[data-close]");
    let pending = false;
    let revision = 0;
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", event => {
        if (pending) event.preventDefault();
    });

    function show(heading, markup) {
        const view = ++revision;
        title.textContent = heading;
        body.innerHTML = markup;
        if (!dialog.open) dialog.showModal();
        title.focus();
        window.lucide?.createIcons();
        return { body, current: () => dialog.open && dialog.isConnected && revision === view };
    }

    function form(heading, fields, label, save, { danger = false, before = "", afterSave } = {}) {
        const view = show(heading, `${before}<form class="income-form">${fields}
            <p class="form-error" role="alert"></p>
            <div class="income-actions">
                <button class="secondary-button" type="button" data-cancel>Cancel</button>
                <button class="${danger ? "delete-confirm-button" : "primary-button"}" type="submit">${escape(label)}</button>
            </div>
        </form>`);
        const element = body.querySelector("form");
        element.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
        element.addEventListener("submit", async event => {
            event.preventDefault();
            if (pending) return;
            const data = new FormData(element);
            const controls = [...dialog.querySelectorAll("button:not(:disabled)")];
            const status = element.querySelector("[role=alert]");
            pending = true;
            controls.forEach(button => { button.disabled = true; });
            status.textContent = "";
            try {
                await save(data);
                if (!view.current()) return;
                if (!afterSave) dialog.close();
                await refresh();
                if (afterSave && view.current()) afterSave();
            } catch (error) {
                if (view.current()) status.textContent = error.message || "Could not save your changes.";
            } finally {
                pending = false;
                controls.forEach(button => { button.disabled = false; });
            }
        });
        return { ...view, element };
    }

    function confirm(heading, message, label, save, options = {}) {
        return form(heading, `<p>${escape(message)}</p>`, label, save, { danger: true, ...options });
    }

    return { show, form, confirm };
}
