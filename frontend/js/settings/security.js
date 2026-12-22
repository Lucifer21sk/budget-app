import { settingsRequest } from "../api.js";
import { dateLabel, timestampDateKey, escapeHTML } from "../shared/format.js";
import { formActions, handleForm, openDialog } from "./dialog.js";

export function changePassword(onChanged) {
    const passwordInput = (name, label, autocomplete) => `<label>${label}<span class="settings-password">
        <input name="${name}" type="password" maxlength="128" autocomplete="${autocomplete}" required>
        <button class="secondary-button" type="button" data-show="${name}" aria-label="Show ${label.toLowerCase()}" aria-pressed="false">Show</button>
    </span></label>`;
    const dialog = openDialog("Change password", `<form class="income-form">
        ${passwordInput("currentPassword", "Current password", "current-password")}
        ${passwordInput("newPassword", "New password", "new-password")}
        ${passwordInput("confirmPassword", "Confirm new password", "new-password")}
        <p class="settings-muted">Use 8 to 128 characters.</p>
        <label class="settings-check"><input name="revoke" type="checkbox" checked> Sign out other devices</label>
        ${formActions("Change password")}
    </form>`);
    const form = dialog.querySelector("form");
    form.addEventListener("click", event => {
        const button = event.target.closest("[data-show]");
        if (!button) return;
        const input = form.elements.namedItem(button.dataset.show);
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        button.textContent = show ? "Hide" : "Show";
        button.setAttribute("aria-label", `${show ? "Hide" : "Show"} ${input.labels[0].firstChild.textContent.trim().toLowerCase()}`);
        button.setAttribute("aria-pressed", String(show));
    });
    handleForm(form, async fields => {
        const newPassword = fields.get("newPassword");
        if (newPassword.length < 8) throw new Error("Use at least 8 characters.");
        if (newPassword !== fields.get("confirmPassword")) throw new Error("The new passwords do not match.");
        await settingsRequest("/password", "POST", {
            currentPassword: fields.get("currentPassword"), newPassword, revokeOtherSessions: fields.has("revoke")
        });
        form.reset();
        if (dialog.open) dialog.close();
        onChanged();
    });
    dialog.addEventListener("close", () => form.reset(), { once: true });
    return dialog;
}

export function mountSessions(panel) {
    const host = panel.querySelector("[data-sessions]");
    const others = panel.querySelector("[data-other-sessions]");
    const status = panel.querySelector("[data-session-status]");
    let disposed = false;
    let confirmation;
    let generation = 0;

    async function load() {
        const request = ++generation;
        others.disabled = true;
        status.textContent = "Loading sessions…";
        try {
            const sessions = await settingsRequest("/sessions");
            if (disposed || generation !== request) return;
            others.disabled = !sessions.some(session => !session.current);
            status.textContent = sessions.length ? "" : "No active sessions found.";
            host.innerHTML = sessions.map(session => `<li><div>
                <strong>${escapeHTML(session.browser)}${session.os ? ` · ${escapeHTML(session.os)}` : ""}</strong>
                ${session.current ? '<span class="settings-muted"> · Current session</span>' : ""}
                <small class="settings-muted">Created ${dateLabel(timestampDateKey(session.createdAt))} · Expires ${dateLabel(timestampDateKey(session.expiresAt))}</small>
            </div>${session.current ? "" : `<button class="secondary-button" type="button" data-revoke="${escapeHTML(session.id)}">Sign out</button>`}</li>`).join("");
        } catch {
            if (disposed || generation !== request) return;
            host.replaceChildren();
            status.textContent = "Could not load active sessions. Try signing in again.";
        }
    }

    function confirm(id) {
        confirmation = openDialog(id ? "Sign out this device?" : "Sign out other devices?",
            `<form class="income-form"><p>Your current session will remain signed in.</p>${formActions("Sign out")}</form>`);
        const dialog = confirmation;
        handleForm(dialog.querySelector("form"), async () => {
            await (id ? settingsRequest(`/sessions/${encodeURIComponent(id)}`, "DELETE")
                : settingsRequest("/sessions/revoke-others", "POST"));
            if (dialog.open) dialog.close();
            if (!disposed) await load();
        });
    }

    host.addEventListener("click", event => {
        const id = event.target.closest("[data-revoke]")?.dataset.revoke;
        if (id) confirm(id);
    });
    others.addEventListener("click", () => confirm());
    load();
    return { load, destroy() { disposed = true; if (confirmation?.open) confirmation.close(); } };
}
