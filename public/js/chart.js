const NS = 'http://www.w3.org/2000/svg';
const PALETTE = [
    '#0f6b63',
    '#b4691f',
    '#a63a32',
    '#3b5ba5',
    '#7a4f9a',
    '#5b6b68',
    '#8a8f1f',
    '#c0587a',
];
const day = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 864e5;
};
const esc = (s) =>
    String(s).replace(
        /[&<>"]/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
    );
export const colour = (i) => PALETTE[i % PALETTE.length];

/** Multi-series line chart on a real date axis. series: [{name,color,points:[{date,value}]}] */
export function lineChart(series, { yLabel = '', fmt = (v) => v.toFixed(2) } = {}) {
    const W = 720,
        H = 300,
        L = 62,
        R = 16,
        T = 22,
        B = 32;
    const pts = series.flatMap((s) => s.points);
    const xs = pts.map((p) => day(p.date)),
        ys = pts.map((p) => p.value);
    let x0 = Math.min(...xs),
        x1 = Math.max(...xs);
    if (x0 === x1) {
        x0 -= 15;
        x1 += 15;
    }
    let y0 = Math.min(...ys),
        y1 = Math.max(...ys);
    const pad = (y1 - y0 || y1 || 1) * 0.15;
    y0 = ys.some((v) => v < 0) ? y0 - pad : Math.max(0, y0 - pad);
    y1 += pad;
    const X = (t) => L + ((t - x0) / (x1 - x0)) * (W - L - R),
        Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    let g = '';
    for (let i = 0; i <= 4; i++) {
        const v = y0 + ((y1 - y0) * i) / 4;
        g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="#c9d1cb"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="11" fill="#5b6b68">${fmt(v)}</text>`;
        const t = x0 + ((x1 - x0) * i) / 4,
            anchor = i === 0 ? 'start' : i === 4 ? 'end' : 'middle';
        g += `<text x="${X(t)}" y="${H - 8}" text-anchor="${anchor}" font-size="11" fill="#5b6b68">${new Date(t * 864e5).toISOString().slice(0, 10)}</text>`;
    }
    for (const s of series) {
        g += `<polyline points="${s.points.map((p) => `${X(day(p.date))},${Y(p.value)}`).join(' ')}" fill="none" stroke="${s.color}" stroke-width="2"/>`;
        for (const p of s.points)
            g += `<circle cx="${X(day(p.date))}" cy="${Y(p.value)}" r="4" fill="${s.color}"><title>${esc(s.name)}, ${p.date}: ${fmt(p.value)}</title></circle>`;
    }
    g += `<text x="4" y="12" font-size="11" fill="#5b6b68">${esc(yLabel)}</text>`;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', yLabel);
    svg.style.width = '100%';
    svg.innerHTML = g;
    return svg;
}
