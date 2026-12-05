const TOP = 10,
    BOTTOM = 1;
const round2 = (x) => Math.round(x * 100) / 100;

/** Relative priority setting. A new goal is compared with existing goals, starting near the rough priority the user gave,
 *  walking up or down one level at a time, until the user says "equal" or the goal is bracketed between two levels.
 *  Making room shifts other goals' priorities as little as possible; if that is impossible all priorities are re-spread. */
class PriorityRanker {
    static levels(goals) {
        return [...new Set(goals.map((g) => g.priority))].sort((a, b) => a - b);
    }
    static nearest(levels, p) {
        return levels.reduce((best, l) =>
            Math.abs(l - p) < Math.abs(best - p) ||
            (Math.abs(l - p) === Math.abs(best - p) && l > best)
                ? l
                : best,
        );
    }

    /** Replays the answers (so they cannot be forged or stale) and returns the next question or the final placement. */
    static step(goals, p0, answers = []) {
        const levels = this.levels(goals);
        if (!levels.length) return { done: true, reason: 'first', priority: p0, shifts: [] };
        answers.forEach((a, i) => {
            const q = this.next(goals, p0, answers.slice(0, i)).question;
            if (!['more', 'less', 'equal'].includes(a.answer) || !q || q.level !== a.level)
                throw new Error(
                    'Priorities changed in the meantime. Please start the comparison again.',
                );
        });
        return this.next(goals, p0, answers);
    }

    static next(goals, p0, answers) {
        const levels = this.levels(goals);
        let lo = null,
            hi = null; // new goal is MORE important than lo, LESS important than hi
        for (const a of answers) {
            if (a.answer === 'equal') return { done: true, priority: a.level, shifts: [] };
            if (a.answer === 'more') lo = lo == null ? a.level : Math.max(lo, a.level);
            else hi = hi == null ? a.level : Math.min(hi, a.level);
        }
        let level;
        if (lo == null && hi == null) level = this.nearest(levels, p0);
        else if (hi == null) level = levels.find((l) => l > lo);
        else if (lo == null) level = [...levels].reverse().find((l) => l < hi);
        if (level != null)
            return {
                question: {
                    level,
                    goals: goals
                        .filter((g) => g.priority === level)
                        .sort((a, b) => a.deadline.localeCompare(b.deadline)),
                },
            };
        return { done: true, ...this.place(goals, lo, hi) };
    }

    /** Priority for a goal that must sit above level A and below level B (either may be null = no limit). */
    static place(goals, A, B) {
        const levels = this.levels(goals),
            set = new Set(levels),
            take = (priority) => ({ priority, shifts: [] });
        if (A != null && B != null && B - A >= 2) return take(Math.round((A + B) / 2));
        if (A == null && B - 1 >= BOTTOM) return take(B - 1);
        if (B == null && A + 1 <= TOP) return take(A + 1);
        if (levels.every(Number.isInteger)) {
            if (B != null) {
                // squeeze: new goal takes B's slot, the chain from B moves up
                let e = B;
                while (set.has(e + 1)) e += 1;
                if (e + 1 <= TOP) return { priority: B, shifts: this.shift(goals, B, e, 1) };
            }
            if (A != null) {
                // or takes A's slot, the chain from A moves down
                let s = A;
                while (set.has(s - 1)) s -= 1;
                if (s - 1 >= BOTTOM) return { priority: A, shifts: this.shift(goals, s, A, -1) };
            }
        }
        return this.spread(goals, A);
    }
    static shift(goals, lo, hi, delta) {
        return goals
            .filter((g) => g.priority >= lo && g.priority <= hi)
            .map((g) => ({ id: g.id, name: g.name, from: g.priority, to: g.priority + delta }));
    }
    /** Last resort: spread all distinct levels (plus the new one) evenly over 1..10. Order is kept. */
    static spread(goals, A) {
        const levels = this.levels(goals),
            at = A == null ? 0 : levels.indexOf(A) + 1,
            n = levels.length + 1;
        const value = (i) => round2(BOTTOM + ((TOP - BOTTOM) * i) / (n - 1));
        const to = new Map(levels.map((l, i) => [l, value(i >= at ? i + 1 : i)]));
        return {
            priority: value(at),
            shifts: goals
                .filter((g) => to.get(g.priority) !== g.priority)
                .map((g) => ({ id: g.id, name: g.name, from: g.priority, to: to.get(g.priority) })),
        };
    }
}
module.exports = { PriorityRanker };
