function monthDate(month) {
    return new Date(`${month}-01T00:00:00Z`);
}

export function localDateKey(date = new Date()) {
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${String(date.getFullYear()).padStart(4, "0")}-${month}-${day}`;
}

export function shiftMonth(month, offset) {
    const date = monthDate(month);
    date.setUTCMonth(date.getUTCMonth() + offset);
    const year = date.getUTCFullYear();
    return year < 1 || year > 9999 ? month : date.toISOString().slice(0, 7);
}

export function monthLabel(month, short = false) {
    return monthDate(month).toLocaleDateString("en-GB", {
        month: short ? "short" : "long", year: "numeric", timeZone: "UTC"
    });
}

export function mountMonthNavigation(container, onChange) {
    let month = localDateKey().slice(0, 7);
    container.innerHTML = `
        <button type="button" class="secondary-button" data-month="previous" aria-label="Previous month">
            <i data-lucide="chevron-left"></i>
        </button>
        <strong aria-live="polite"></strong>
        <button type="button" class="secondary-button" data-month="next" aria-label="Next month">
            <i data-lucide="chevron-right"></i>
        </button>
        <button type="button" class="secondary-button" data-month="today">Today</button>
    `;
    const label = container.querySelector("strong");
    label.textContent = monthLabel(month);
    container.addEventListener("click", event => {
        const action = event.target.closest("[data-month]")?.dataset.month;
        if (!action) return;
        const next = action === "today" ? localDateKey().slice(0, 7)
            : shiftMonth(month, action === "previous" ? -1 : 1);
        if (next === month) return;
        month = next;
        label.textContent = monthLabel(month);
        onChange(month);
    });
    return month;
}
