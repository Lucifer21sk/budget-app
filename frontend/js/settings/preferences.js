import { settingsRequest } from "../api.js";
import { setDateFormat } from "../shared/format.js";

const defaults = { theme: "system", date_format: "DD.MM.YYYY", chart_period: "6" };
const media = window.matchMedia("(prefers-color-scheme: dark)");
const cacheKey = "budget-app-theme";
let state = { ...defaults, theme: localStorage.getItem(cacheKey) || "system" };
let accountEpoch = 0;
let writeVersion = 0;
const listeners = new Set();

export function appearance() {
    return state.theme === "system" ? (media.matches ? "dark" : "light") : state.theme;
}

function apply(values) {
    state = values;
    setDateFormat(state.date_format);
    if (["light","dark","system"].includes(state.theme)) localStorage.setItem(cacheKey, state.theme);
    for (const listener of listeners) listener(state);
}

export function observePreferences(listener) {
    listeners.add(listener);
    listener(state);
    return () => listeners.delete(listener);
}

media.addEventListener("change", () => {
    if (state.theme === "system") for (const listener of listeners) listener(state);
});

export async function loadPreferences() {
    const epoch = accountEpoch;
    const version = writeVersion;
    const payload = await settingsRequest();
    if (epoch === accountEpoch && version === writeVersion) apply(payload.preferences);
    return payload;
}

export function clearPreferences() {
    accountEpoch++;
    apply({ ...defaults, theme: state.theme });
}

export async function updatePreferences(changes) {
    const epoch = accountEpoch;
    const values = await settingsRequest("", "PATCH", changes);
    if (epoch === accountEpoch) {
        writeVersion++;
        apply({ ...state, ...Object.fromEntries(Object.keys(changes).map(key => [key, values[key]])) });
    }
    return state;
}

export function applyChartPeriod(select) {
    if ([...select.options].some(option => option.value === state.chart_period)) select.value = state.chart_period;
}
