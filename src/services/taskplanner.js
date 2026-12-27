const { daysBetween, addDays, weekStart } = require('../dates');
const range = (a, b) =>
    Array.from({ length: Math.max(0, daysBetween(a, b) + 1) }, (_, i) => addDays(a, i));

/** Plans work in whole numbers: first per calendar week, then onto the days of each week. */
class TaskPlanner {
    /** Largest-remainder split of `total` into whole numbers proportional to weights; ties favour earlier slots. */
    static apportion(total, weights) {
        const sum = weights.reduce((a, b) => a + b, 0);
        if (!weights.length || !sum) return weights.map(() => 0);
        const raw = weights.map((w) => (total * w) / sum),
            out = raw.map(Math.floor);
        const left = total - out.reduce((a, b) => a + b, 0);
        raw.map((r, i) => [r - out[i], i])
            .sort((a, b) => b[0] - a[0] || a[1] - b[1])
            .slice(0, left)
            .forEach(([, i]) => {
                out[i] += 1;
            });
        return out;
    }

    /** Calendar weeks (Mon-Sun) a goal is active in. act = active days, rem = active days still ahead, days = plannable dates. */
    static weeks(g, now) {
        const last = g.deadline < now ? now : g.deadline,
            first = g.begin > now ? g.begin : now,
            out = [];
        if (first > last) return out;
        for (let ws = weekStart(first); ws <= last; ws = addDays(ws, 7)) {
            const we = addDays(ws, 6),
                lo = ws > g.begin ? ws : g.begin,
                hi = we < last ? we : last,
                from = lo > now ? lo : now;
            out.push({
                start: ws,
                act: daysBetween(lo, hi) + 1,
                rem: daysBetween(from, hi) + 1,
                amount: 0,
                get days() {
                    return (this._days ??= range(from, hi));
                },
            });
        }
        return out;
    }

    /** Whole-number weekly plan for one goal. Stable within a week (logged work counts towards the same week target);
     *  missed work of earlier days is carried into later weeks rather than piled onto the last days. */
    static plan(g, now) {
        if (g.type === 'recurring' && g.deadline < now)
            return { weeks: [], perWeek: Math.ceil(g.target) };
        const weeks = this.weeks(g, now);
        const L = weeks.length && weeks[0].start <= now ? g.weekProgress : 0;
        if (g.type === 'recurring') {
            const a = Math.ceil(g.target);
            weeks.forEach((w, i) => {
                const full = Math.ceil((a * w.act) / 7);
                w.amount = i === 0 ? Math.max(0, Math.ceil(full - L)) : full;
            });
            return { weeks, perWeek: a };
        }
        if (!weeks.length) return { weeks, perWeek: 0 };
        const R = Math.max(0, Math.ceil(g.target - g.progress)),
            states = this.pinStates(g);
        // Catch-ups: work pinned to a period (today, next week ...). It is taken out of the evenly spread pool and planned inside its window.
        let pinned = 0;
        for (const p of states) {
            if (p.left <= 0) continue;
            const parts = weeks.map((w) => w.days.filter((d) => d >= p.start && d <= p.end));
            if (!parts.some((x) => x.length)) continue; // window is over: the work goes back into the pool
            const left = Math.max(0, Math.min(p.left, R - pinned));
            this.apportion(
                left,
                parts.map((x) => x.length),
            ).forEach((amt, i) => {
                if (amt > 0) (weeks[i].pins ??= []).push({ amount: amt, days: parts[i] });
            });
            pinned += left;
        }
        const weekPaid = states
            .filter((p) => p.created >= weekStart(now))
            .reduce((s, p) => s + p.paid, 0);
        const Rf = R - pinned,
            Lf = Math.max(0, L - weekPaid),
            total = Math.ceil(Rf + Lf);
        const share = this.apportion(
            total,
            weeks.map((w) => w.act),
        );
        const cap = Math.ceil((share[0] * weeks[0].rem) / weeks[0].act);
        weeks[0].amount =
            weeks.length === 1 ? Rf : Math.max(0, Math.min(Rf, Math.ceil(share[0] - Lf), cap));
        this.apportion(
            Rf - weeks[0].amount,
            weeks.slice(1).map((w) => w.act),
        ).forEach((a, i) => {
            weeks[i + 1].amount = a;
        });
        return {
            weeks,
            perWeek: Math.ceil((7 * Math.ceil(R + L)) / weeks.reduce((s, w) => s + w.act, 0)),
        };
    }

    /** Catch-ups with how much of each is already paid. Work logged after a catch-up was set pays the oldest ones first. */
    static pinStates(g) {
        let cursor = 0;
        return (g.catchups || []).map((p) => {
            const paid = Math.min(p.amount, Math.max(0, g.progress - Math.max(p.base, cursor)));
            cursor = Math.max(cursor, p.base) + paid;
            return { ...p, paid, left: Math.max(0, Math.ceil(p.amount - paid - 1e-9)) };
        });
    }

    /** Puts each goal's weekly amount onto days in proportion to available hours; rounding ties balance task counts. */
    static distribute(entries, avail, hours = Array(7).fill(1)) {
        const load = Object.fromEntries(avail.map((d) => [d, 0])),
            out = Object.fromEntries(avail.map((d) => [d, {}]));
        const dist = (d, cursor) =>
            (((avail.indexOf(d) - cursor) % avail.length) + avail.length) % avail.length;
        const weight = (d) => hours[(new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7] || 0;
        let cursor = 0;
        const order = entries
            .filter((e) => e.amount > 0 && e.days.length)
            .sort(
                (a, b) =>
                    b.priority - a.priority || a.deadline.localeCompare(b.deadline) || a.id - b.id,
            );
        for (const e of order) {
            const days = e.days.filter((d) => d in load && weight(d) > 0),
                weights = days.map(weight),
                sum = weights.reduce((a, b) => a + b, 0);
            if (!sum) continue;
            const raw = weights.map((w) => (e.amount * w) / sum),
                amounts = raw.map(Math.floor),
                left = e.amount - amounts.reduce((a, b) => a + b, 0),
                chosen = raw
                    .map((r, i) => [r - amounts[i], i])
                    .sort(
                        (a, b) =>
                            b[0] - a[0] ||
                            load[days[a[1]]] - load[days[b[1]]] ||
                            dist(days[a[1]], cursor) - dist(days[b[1]], cursor),
                    )
                    .slice(0, left);
            chosen.forEach(([, i]) => {
                amounts[i] += 1;
            });
            days.forEach((d, i) => {
                const units = amounts[i];
                if (units) {
                    if (!out[d][e.id]) load[d] += 1;
                    out[d][e.id] = (out[d][e.id] || 0) + units;
                }
            });
            if (chosen.length) {
                const furthest = chosen.reduce(
                    (m, [, i]) => (dist(days[i], cursor) > dist(days[m], cursor) ? i : m),
                    chosen[0][1],
                );
                cursor = (avail.indexOf(days[furthest]) + 1) % avail.length;
            }
        }
        return out;
    }

    /** date -> [{goal_id, name, amount, priority}] for every plannable day up to `until`.
     *  Today is planned as it stood at the start of the day (progress logged today is ignored), so logging never changes it.
     *  Days after today are planned from the actual progress, assuming today's planned work gets done: extra work done
     *  today lowers the future, a shortfall waits for tomorrow's replan. */
    static dailyPlan(goals, now, until, { week = false, hours = Array(7).fill(1) } = {}) {
        // week: only the plan of now's week, all its days
        const out = {},
            next = addDays(now, 1),
            sameWeek = weekStart(next) === weekStart(now);
        const pass = (weeksOf, from, onlyDay) => {
            const byWeek = {};
            for (const g of goals)
                for (const w of weeksOf(g)) {
                    if (w.start > until || !w.days.length) continue;
                    if (onlyDay && w.start !== weekStart(now)) continue;
                    const who = {
                        id: g.id,
                        name: g.name,
                        priority: g.priority,
                        deadline: g.deadline,
                    };
                    if (w.amount > 0)
                        (byWeek[w.start] ??= []).push({ ...who, amount: w.amount, days: w.days });
                    for (const p of w.pins || [])
                        (byWeek[w.start] ??= []).push({ ...who, amount: p.amount, days: p.days });
                }
            for (const [ws, entries] of Object.entries(byWeek)) {
                const avail = range(ws, addDays(ws, 6)).filter((d) => d >= from),
                    plan = this.distribute(entries, avail, hours);
                const seen = new Set(),
                    people = entries
                        .sort((a, b) => b.priority - a.priority)
                        .filter((e) => !seen.has(e.id) && seen.add(e.id));
                for (const d of avail) {
                    if (onlyDay && !week && d !== onlyDay) continue;
                    for (const e of people)
                        if (plan[d][e.id])
                            (out[d] ??= []).push({
                                goal_id: e.id,
                                name: e.name,
                                amount: plan[d][e.id],
                                priority: e.priority,
                            });
                }
            }
        };
        pass((g) => g.planToday || [], now, now);
        if (week) return out;
        const today = Object.fromEntries((out[now] || []).map((t) => [t.goal_id, t.amount]));
        pass((g) => {
            if (!g.planCtx || g.deadline < next) return [];
            const c = g.planCtx,
                adj = Math.max(0, (today[g.id] || 0) - c.loggedToday);
            return this.plan(
                {
                    ...g,
                    begin: c.begin,
                    progress: c.progress + adj,
                    weekProgress: c.weekNext + (sameWeek ? adj : 0),
                },
                next,
            ).weeks;
        }, next);
        return out;
    }
}
module.exports = { TaskPlanner };
