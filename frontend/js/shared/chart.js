export function mountChart(panel, emptyMessage = "No imported data for this period.") {
    const canvas = panel.querySelector("canvas");
    const host = canvas.parentElement;
    const status = panel.querySelector("[role=status]");
    let chart;
    return {
        destroy() { chart?.destroy(); chart = null; },
        draw(config) {
            this.destroy();
            const ready = Boolean(window.Chart && config);
            host.hidden = !ready;
            status.hidden = ready;
            if (!ready) {
                status.textContent = config ? "Chart.js could not load." : emptyMessage;
                return;
            }
            chart = new window.Chart(canvas, config);
        }
    };
}

