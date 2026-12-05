const { addDays, daysBetween, monthEnd } = require('../dates');
const PERIODS = ['once', 'weekly', 'biweekly', 'monthly', 'bimonthly', 'quarterly', 'yearly'];
const DAYS = { weekly: 7, biweekly: 14 },
    MONTHS = { monthly: 1, bimonthly: 2, quarterly: 3, yearly: 12 };
const PER_MONTH = {
    once: 0,
    weekly: 52 / 12,
    biweekly: 26 / 12,
    monthly: 1,
    bimonthly: 1 / 2,
    quarterly: 1 / 3,
    yearly: 1 / 12,
};
const pad = (n) => String(n).padStart(2, '0');

/** Dates on which a planned item (rent, salary, magazine ...) pays out. */
class Schedule {
    /** Adds n months, keeping the day-of-month where possible (the 31st becomes the 28th/30th in short months). */
    static addMonths(date, n, anchor = Number(date.slice(8))) {
        const [y, m] = date.split('-').map(Number),
            t = y * 12 + (m - 1) + n,
            ny = Math.floor(t / 12),
            nm = (t % 12) + 1;
        const first = `${ny}-${pad(nm)}-01`;
        return `${first.slice(0, 8)}${pad(Math.min(anchor, Number(monthEnd(first).slice(8))))}`;
    }

    /** Payment dates of item f (start, end, period) inside [from, to]. */
    static occurrences(f, from, to) {
        const end = f.end && f.end < to ? f.end : to,
            out = [];
        if (!f.start || f.start > end) return out;
        if (f.period === 'once') {
            if (f.start >= from) out.push(f.start);
            return out;
        }
        if (DAYS[f.period]) {
            const step = DAYS[f.period];
            let d = f.start;
            if (d < from) d = addDays(d, Math.ceil(daysBetween(d, from) / step) * step);
            for (; d <= end; d = addDays(d, step)) out.push(d);
            return out;
        }
        const step = MONTHS[f.period],
            anchor = Number(f.start.slice(8));
        for (let i = 0; ; i++) {
            const d = this.addMonths(f.start, i * step, anchor);
            if (d > end) break;
            if (d >= from) out.push(d);
        }
        return out;
    }
    static monthly(f) {
        return f.amount * (PER_MONTH[f.period] ?? 0);
    }
}
module.exports = { Schedule, PERIODS };
