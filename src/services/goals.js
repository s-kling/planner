const { TaskPlanner } = require('./taskplanner');
const { PriorityRanker } = require('./priority');
const { daysBetween, weekStart, addDays, monthEnd, isDate, today } = require('../dates');
const TYPES = ['quantitative', 'checkmark', 'recurring'];

class PriorityIndex {
    /** priority (10 = highest) divided by days left; overdue/today goals use 1 day so the index stays finite. */
    static compute(priority, deadline, now) {
        return priority / Math.max(daysBetween(now, deadline), 1);
    }
}

class GoalService {
    constructor(db) {
        this.db = db;
    }

    validate(g, selfId = null) {
        if (!g.name || !String(g.name).trim()) throw new Error('Name is required');
        if (!TYPES.includes(g.type))
            throw new Error('Type must be quantitative, checkmark or recurring');
        const priority = Number(g.priority);
        if (!(priority >= 1 && priority <= 10))
            throw new Error('Priority must be between 1 and 10 (10 = highest)');
        if (!isDate(g.deadline)) throw new Error('Deadline must be a date');
        if (g.start && !isDate(g.start)) throw new Error('Start must be a date');
        if (g.start && g.start > g.deadline)
            throw new Error('Start must be on or before the deadline');
        if (g.type !== 'checkmark' && !(Number(g.target) > 0))
            throw new Error('Target must be greater than 0');
    }

    add(g, now = today()) {
        this.validate(g);
        const r = this.db.run(
            'INSERT INTO goals(name,type,priority,deadline,target,notes,created,start) VALUES(?,?,?,?,?,?,?,?)',
            g.name.trim(),
            g.type,
            Number(g.priority),
            g.deadline,
            g.type === 'checkmark' ? null : Number(g.target),
            g.notes || null,
            now,
            g.start || null,
        );
        return this.get(r.lastInsertRowid, now);
    }

    /** Any field can be changed; plans are recomputed on read, so nothing else needs updating. */
    update(id, g, now = today()) {
        const cur = this.db.get('SELECT * FROM goals WHERE id=?', id);
        if (!cur) throw new Error('Unknown goal');
        const m = { ...cur, ...g };
        this.validate(m, id);
        this.db.run(
            'UPDATE goals SET name=?,type=?,priority=?,deadline=?,target=?,notes=?,done=?,start=? WHERE id=?',
            m.name.trim(),
            m.type,
            Number(m.priority),
            m.deadline,
            m.type === 'checkmark' ? null : Number(m.target),
            m.notes || null,
            m.done ? 1 : 0,
            m.start || null,
            id,
        );
        return this.get(id, now);
    }
    progressEntries(id) {
        return this.db.all(
            'SELECT * FROM goal_progress WHERE goal_id=? ORDER BY date DESC, id DESC',
            id,
        );
    }
    updateProgress(id, { amount, date }) {
        if (!(Number(amount) > 0) || !isDate(date))
            throw new Error('Amount above 0 and a date are required');
        this.db.run(
            'UPDATE goal_progress SET amount=?, date=? WHERE id=?',
            Number(amount),
            date,
            id,
        );
    }
    removeProgress(id) {
        this.db.run('DELETE FROM goal_progress WHERE id=?', id);
    }

    open(now = today()) {
        return this.list(now).filter((g) => !g.done);
    }

    /** Next comparison question for relative priority setting, or the final placement (see PriorityRanker). */
    priorityStep({ goal, answers = [] } = {}, now = today()) {
        this.validate({ ...goal, priority: Number(goal.priority) });
        return PriorityRanker.step(this.open(now), Number(goal.priority), answers);
    }

    /** Adds a goal whose priority comes from the comparisons; other goals' priorities are updated in the same transaction. */
    addRanked(g, answers, now = today()) {
        const r = PriorityRanker.step(this.open(now), Number(g.priority), answers);
        if (!r.done)
            throw new Error(
                'Priorities changed in the meantime. Please start the comparison again.',
            );
        return this.db.tx(() => {
            r.shifts.forEach((s) =>
                this.db.run('UPDATE goals SET priority=? WHERE id=?', s.to, s.id),
            );
            return this.add({ ...g, priority: r.priority }, now);
        });
    }

    log(id, amount, date = today()) {
        if (!(Number(amount) > 0)) throw new Error('Amount must be greater than 0');
        this.db.run(
            'INSERT INTO goal_progress(goal_id,date,amount) VALUES(?,?,?)',
            id,
            date,
            Number(amount),
        );
        return this.get(id, date);
    }
    complete(id) {
        this.db.run('UPDATE goals SET done=1 WHERE id=?', id);
        return this.get(id);
    }
    remove(id) {
        this.db.run('DELETE FROM goal_progress WHERE goal_id=?', id);
        this.db.run('DELETE FROM catchups WHERE goal_id=?', id);
        this.db.run('DELETE FROM goals WHERE id=?', id);
    }

    /** Pins `amount` of what the goal is behind on to a period (today, rest of the week, next week, month ...).
     *  That work is planned inside the period and no longer spread evenly over the rest of the plan. */
    catchUp(id, { scope, amount, start, end } = {}, now = today()) {
        const g = this.get(id, now);
        if (g.type !== 'quantitative') throw new Error('Only goals with a total can be caught up');
        const amt = Math.round(Number(amount));
        if (!(amt > 0)) throw new Error('Amount must be at least 1');
        if (amt > g.uncovered)
            throw new Error(
                g.uncovered
                    ? `You are only ${g.uncovered} behind that is not yet assigned`
                    : 'You are not behind, or it is already all assigned',
            );
        const ws = weekStart(now),
            nextMonth = addDays(monthEnd(now), 1);
        const w = {
            today: [now, now],
            week: [now, addDays(ws, 6)],
            nextweek: [addDays(ws, 7), addDays(ws, 13)],
            month: [now, monthEnd(now)],
            nextmonth: [nextMonth, monthEnd(nextMonth)],
            year: [now, `${now.slice(0, 4)}-12-31`],
            custom: [start, end],
        }[scope];
        if (!w || !isDate(w[0]) || !isDate(w[1])) throw new Error('Choose a period');
        const s = [w[0], now, g.begin].sort().pop(),
            e = w[1] < g.deadline ? w[1] : g.deadline;
        if (s > e)
            throw new Error(
                'That period is not available for this goal (it is over, or after the deadline)',
            );
        this.db.run(
            'INSERT INTO catchups(goal_id,start,end,amount,base,created) VALUES(?,?,?,?,?,?)',
            id,
            s,
            e,
            amt,
            g.progress,
            now,
        );
        return this.get(id, now);
    }
    removeCatchup(id) {
        this.db.run('DELETE FROM catchups WHERE id=?', id);
    }

    get(id, now = today()) {
        return this.enrich(this.db.get('SELECT * FROM goals WHERE id=?', id), now);
    }

    /** A goal is "upcoming" until its start date: no index, no targets, then planned from start to deadline. */
    enrich(g, now) {
        const since = g.type === 'recurring' ? weekStart(now) : '0000-00-00';
        const progress = this.db.get(
            'SELECT COALESCE(SUM(amount),0) v FROM goal_progress WHERE goal_id=? AND date>=?',
            g.id,
            since,
        ).v;
        const weekProgress = this.db.get(
            'SELECT COALESCE(SUM(amount),0) v FROM goal_progress WHERE goal_id=? AND date>=?',
            g.id,
            weekStart(now),
        ).v;
        const begin = g.start || g.created,
            started = begin <= now;
        const FAR = '9999-12-31',
            next = addDays(now, 1);
        const sum = (a, b) =>
            this.db.get(
                'SELECT COALESCE(SUM(amount),0) v FROM goal_progress WHERE goal_id=? AND date>=? AND date<?',
                g.id,
                a,
                b,
            ).v;
        const daysLeft = daysBetween(now, g.deadline);
        const done =
            g.type === 'checkmark'
                ? !!g.done
                : g.type === 'quantitative'
                  ? progress >= g.target
                  : !!g.done;
        const out = {
            ...g,
            begin,
            started,
            upcoming: !done && !started,
            startsIn: started ? 0 : daysBetween(now, begin),
            progress,
            daysLeft,
            done,
            overdue: !done && daysLeft < 0,
            index: done || !started ? null : PriorityIndex.compute(g.priority, g.deadline, now),
        };
        if (g.type === 'checkmark') {
            out.atRisk = !done && started && daysLeft <= 14;
        } else {
            const catchups = this.db.all(
                'SELECT * FROM catchups WHERE goal_id=? ORDER BY id',
                g.id,
            );
            const base = { ...g, begin, progress, weekProgress, catchups };
            const { weeks, perWeek } = TaskPlanner.plan(base, now);
            // internal (not serialised): today's plan from progress before today, plus what the future replan needs
            Object.defineProperty(out, 'planToday', {
                value: TaskPlanner.plan(
                    {
                        ...base,
                        progress: sum('0000-01-01', now),
                        weekProgress: sum(weekStart(now), now),
                    },
                    now,
                ).weeks,
            });
            Object.defineProperty(out, 'planCtx', {
                value: {
                    begin,
                    progress,
                    loggedToday: sum(now, FAR),
                    weekNext: sum(weekStart(next), FAR),
                },
            });
            out.perWeek = perWeek;
            if (g.type === 'quantitative') {
                const total = Math.max(1, daysBetween(begin, g.deadline));
                const expected = Math.floor(
                    g.target * Math.min(1, Math.max(0, daysBetween(begin, now)) / total),
                );
                const states = TaskPlanner.pinStates(base);
                const covered = states.reduce((s, p) => s + (p.end >= now ? p.left : 0), 0);
                const behindBy = progress >= expected ? 0 : Math.ceil(expected - progress),
                    uncovered = Math.max(0, behindBy - covered);
                Object.assign(out, {
                    weeksLeft: weeks.length,
                    expected,
                    behindBy,
                    covered,
                    uncovered,
                    catchups: states,
                    status:
                        progress >= expected ? 'ahead' : uncovered > 0 ? 'behind' : 'catching up',
                });
            }
        }
        return out;
    }

    /** Active goals by urgency (highest index first), then upcoming goals by start date, then finished ones. */
    list(now = today()) {
        const rank = (g) => (g.done ? 2 : g.started ? 0 : 1);
        return this.db
            .all('SELECT * FROM goals')
            .map((g) => this.enrich(g, now))
            .sort(
                (a, b) =>
                    rank(a) - rank(b) ||
                    (rank(a) === 1
                        ? a.begin.localeCompare(b.begin)
                        : (b.index || 0) - (a.index || 0)),
            );
    }
}

class EventService {
    constructor(db) {
        this.db = db;
    }
    add(e) {
        if (!e.title || !isDate(e.date)) throw new Error('Title and date are required');
        const r = this.db.run(
            'INSERT INTO events(title,date,cost,notes) VALUES(?,?,?,?)',
            e.title,
            e.date,
            Number(e.cost) || 0,
            e.notes || null,
        );
        return this.db.get('SELECT * FROM events WHERE id=?', r.lastInsertRowid);
    }
    update(id, e) {
        if (!e.title || !isDate(e.date)) throw new Error('Title and date are required');
        this.db.run(
            'UPDATE events SET title=?,date=?,cost=?,notes=? WHERE id=?',
            e.title,
            e.date,
            Number(e.cost) || 0,
            e.notes || null,
            id,
        );
        return this.db.get('SELECT * FROM events WHERE id=?', id);
    }
    between(from, to) {
        return this.db.all(
            'SELECT * FROM events WHERE date BETWEEN ? AND ? ORDER BY date',
            from,
            to,
        );
    }
    remove(id) {
        this.db.run('DELETE FROM events WHERE id=?', id);
    }
}

/** Builds year / month / week views. Targets are re-derived from actual progress on every call (= replanning). */
class CalendarService {
    constructor(goals, events, planningHours = () => Array(7).fill(1)) {
        this.goals = goals;
        this.events = events;
        this.planningHours = planningHours;
    }

    window(level, date, now, open) {
        if (level === 'day') return { start: date, end: date };
        if (level === 'plan') {
            // the n-year plan: today until the last open deadline
            const last = open.reduce((m, g) => (g.deadline > m ? g.deadline : m), now);
            return { start: now, end: last > now ? last : addDays(now, 365) };
        }
        if (level === 'year')
            return { start: `${date.slice(0, 4)}-01-01`, end: `${date.slice(0, 4)}-12-31` };
        if (level === 'month') {
            const start = `${date.slice(0, 7)}-01`;
            return { start, end: monthEnd(start) };
        }
        const start = weekStart(date);
        return { start, end: addDays(start, 6) };
    }

    /** n = years from today to the last open deadline. */
    horizonYears(open) {
        return Math.max(1, Math.ceil(Math.max(0, ...open.map((g) => g.daysLeft)) / 365));
    }
    logged(id, a, b) {
        return this.goals.db.get(
            'SELECT COALESCE(SUM(amount),0) v FROM goal_progress WHERE goal_id=? AND date BETWEEN ? AND ?',
            id,
            a,
            b,
        ).v;
    }

    /** The plan of days before today: what the week plan assigned to them when the week began (or the goal was created).
     *  Rebuilt from the logs, so no history needs to be stored. */
    past(from, to) {
        const out = {};
        if (from > to) return out;
        const db = this.goals.db,
            rows = db.all("SELECT * FROM goals WHERE type != 'checkmark'"),
            pins = db.all('SELECT * FROM catchups');
        const logs = new Map(
            rows.map((g) => [
                g.id,
                db.all('SELECT date, amount FROM goal_progress WHERE goal_id=?', g.id),
            ]),
        );
        const sum = (id, a, b) =>
            logs.get(id).reduce((s, l) => (l.date >= a && l.date < b ? s + l.amount : s), 0);
        for (let ws = weekStart(from); ws <= to; ws = addDays(ws, 7)) {
            const byRef = {};
            for (const g of rows) {
                const r = g.created > ws ? g.created : ws; // the day this goal's plan for the week was made
                if (r > addDays(ws, 6)) continue;
                const base = {
                    ...g,
                    begin: g.start || g.created,
                    progress: sum(g.id, '0000-01-01', r),
                    weekProgress: sum(g.id, ws, r),
                    catchups: pins.filter((p) => p.goal_id === g.id && p.created <= r),
                };
                (byRef[r] ??= []).push({ ...base, planToday: TaskPlanner.plan(base, r).weeks });
            }
            for (const [r, goals] of Object.entries(byRef)) {
                for (const [d, list] of Object.entries(
                    TaskPlanner.dailyPlan(goals, r, r, {
                        week: true,
                        hours: this.planningHours(),
                    }),
                ))
                    if (d >= from && d <= to) out[d] = [...(out[d] || []), ...list];
            }
        }
        return out;
    }

    /** date -> planned tasks for every day from `now` on (used by the calendar feed). */
    daily(now, until) {
        const planable = this.goals
            .list(now)
            .filter((g) => g.type !== 'checkmark' && (g.type === 'quantitative' || !g.done));
        return TaskPlanner.dailyPlan(planable, now, until, { hours: this.planningHours() });
    }

    /** Day, week, month, year or whole-plan view. Targets are re-derived from actual progress on every call (= replanning). */
    view(level, date, now = today()) {
        if (!['day', 'week', 'month', 'year', 'plan'].includes(level))
            throw new Error('Level must be day, week, month, year or plan');
        const all = this.goals.list(now),
            open = all.filter((g) => !g.done);
        const { start, end } = this.window(level, date, now, open);
        // dailyPlan freezes today (planned from progress logged before today) and replans only later days.
        // Quantitative goals finished today stay in; they plan nothing for later days.
        const planable = all.filter(
            (g) => g.type !== 'checkmark' && (g.type === 'quantitative' || !g.done),
        );
        const daily = TaskPlanner.dailyPlan(planable, now, end, { hours: this.planningHours() });
        const byId = Object.fromEntries(all.map((g) => [g.id, g])),
            sums = {},
            checkpoints = [];
        // Days before today carry the plan they had. Otherwise a week/month/year would compare everything logged in the period
        // with only the part of the plan that is still ahead (for example "161 of 20").
        const upTo = end < now ? end : now;
        Object.assign(daily, this.past(start, end < now ? end : addDays(now, -1)));
        for (const l of this.goals.db.all(
            'SELECT goal_id, date, SUM(amount) v FROM goal_progress WHERE date BETWEEN ? AND ? GROUP BY goal_id, date',
            start,
            upTo,
        )) {
            if (!byId[l.goal_id]) continue;
            const day = (daily[l.date] ??= []),
                e = day.find((x) => x.goal_id === l.goal_id);
            if (e) e.logged = l.v;
            else
                day.push({
                    goal_id: l.goal_id,
                    name: byId[l.goal_id].name,
                    amount: 0,
                    logged: l.v,
                    priority: byId[l.goal_id].priority,
                });
        }
        for (const d of Object.keys(daily))
            if (d <= now)
                daily[d].forEach((x) => {
                    x.logged ??= 0;
                });
        const dates = Object.keys(daily)
            .filter((d) => d >= start && d <= end)
            .sort();
        const left = {}; // work still to do in the window: today's remainder plus every later day
        for (const d of dates)
            for (const t of daily[d]) {
                sums[t.goal_id] = (sums[t.goal_id] || 0) + t.amount;
                if (d > now) left[t.goal_id] = (left[t.goal_id] || 0) + t.amount;
                else if (d === now)
                    left[t.goal_id] =
                        (left[t.goal_id] || 0) + Math.max(0, t.amount - (t.logged || 0));
            }
        for (const g of open) {
            if (g.type === 'checkmark') {
                if (g.deadline >= start && g.deadline <= end) checkpoints.push(g);
            } else if (
                !(g.id in sums) &&
                (level === 'plan' ? g.type === 'quantitative' : this.logged(g.id, start, end) > 0)
            )
                sums[g.id] = 0;
        }
        // What was missed on earlier days is planned again on later days (carried over). Adding both would count that work twice, so for a
        // window that reaches today the plan is capped at what is done plus what is still to do. Windows fully in the past keep their plan.
        const targets = Object.entries(sums)
            .map(([id, amount]) => {
                const g = byId[id],
                    logged = this.logged(g.id, start, end),
                    todo = left[id] || 0;
                // The whole plan shows each goal's overall progress (done of the full target), not the remaining plan.
                if (level === 'plan' && g.type === 'quantitative')
                    return {
                        goal_id: g.id,
                        name: g.name,
                        type: g.type,
                        amount: g.target,
                        logged: g.progress,
                        left: Math.max(0, g.target - g.progress),
                        status: g.status,
                    };
                return {
                    goal_id: g.id,
                    name: g.name,
                    type: g.type,
                    amount: end >= now ? Math.min(amount, logged + todo) : amount,
                    logged,
                    left: todo,
                    status: g.status,
                };
            })
            .sort((a, b) => byId[b.goal_id].priority - byId[a.goal_id].priority);
        const starts = open.filter((g) => g.start && g.start >= start && g.start <= end);
        return {
            level,
            start,
            end,
            n: this.horizonYears(open),
            targets,
            checkpoints,
            starts,
            events: this.events.between(start, end),
            daily: level === 'plan' ? {} : Object.fromEntries(dates.map((d) => [d, daily[d]])),
        };
    }
}
module.exports = { PriorityIndex, GoalService, EventService, CalendarService };
