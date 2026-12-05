const { today, addDays, daysBetween, monthEnd } = require('../dates');
const { Schedule } = require('./schedule');
const { ReceiptCalc } = require('./receipt');
const HISTORY_MONTHS = 6,
    YEAR_DAYS = 365;
const MONTHS_PER_PAYMENT = { monthly: 1, quarterly: 3, semiannual: 6, yearly: 12 }; // interest is paid at the end of these calendar months

/** Cash-flow view over accounts, planned items, transactions, grocery purchases and event costs.
 *  Informational only: it never feeds the goal planner. It derives the weekly shopping budget, projects balances and keeps their history.
 *
 *  One interest model is used everywhere (current balance, forecast, history, ledger, termination payout): interest accrues every day on the
 *  balance (annual rate / 365) and is paid ONCE per interval: monthly, quarterly, twice a year, yearly, or only at maturity (the end date).
 *  Paid interest becomes part of the balance and earns interest from then on; interest not yet paid is shown separately as accrued. */
class FinanceService {
    constructor(db, settings, { accounts, flows, transactions, goals }) {
        Object.assign(this, { db, settings, accounts, flows, transactions, goals });
    }

    /** The account that receives groceries / event costs / payouts. `except` skips an account that is being closed. */
    defaultAccountId(except = null) {
        const list = this.accounts.list().filter((a) => a.id !== except),
            want = this.settings.get().default_account_id;
        return (list.find((a) => a.id === want) || list[0] || {}).id ?? null;
    }
    /** account id -> last day the account exists (planned termination or actual closing). */
    endDates() {
        return Object.fromEntries(
            this.accounts
                .all()
                .filter((a) => (a.closed ? a.closed_on : a.ends))
                .map((a) => [a.id, a.closed ? a.closed_on : a.ends]),
        );
    }

    /** Every money movement in [from, to]: planned items, logged transactions, receipts, event costs. amount is signed for the account.
     *  Items without an account use the default account; items of an account that has ended move to the default account,
     *  and transfers to or from it stop. `created` (ms) tells entries made after a balance was set from the balance itself. */
    movements(from, to, flows = this.flows.rows()) {
        const out = [],
            def = this.defaultAccountId(),
            end = this.endDates();
        const gone = (id, date) => id != null && end[id] != null && date > end[id];
        const own = (id, date) => (gone(id, date) ? null : id);
        const add = (date, account, amount, kind, category, name, extra = {}) =>
            out.push({
                date,
                account_id: account ?? def,
                amount,
                kind,
                category: category || 'Other',
                name,
                created: 0,
                ...extra,
            });
        const book = (date, item, name, extra) => {
            if (item.kind === 'transfer') {
                if (gone(item.account_id, date) || gone(item.to_account_id, date)) return;
                add(date, item.account_id, -item.amount, 'transfer', 'Transfer', name, {
                    ...extra,
                    other: item.to_account_id,
                });
                add(date, item.to_account_id, item.amount, 'transfer', 'Transfer', name, {
                    ...extra,
                    other: item.account_id,
                });
            } else
                add(
                    date,
                    own(item.account_id, date),
                    item.kind === 'income' ? item.amount : -item.amount,
                    item.kind,
                    item.category,
                    name,
                    extra,
                );
        };
        for (const f of flows)
            for (const d of Schedule.occurrences(f, from, to))
                book(d, f, f.name, { source: 'flow', ref: f.id });
        for (const t of this.db.all(
            'SELECT * FROM transactions WHERE date BETWEEN ? AND ?',
            from,
            to,
        ))
            book(t.date, t, t.note || t.category || t.kind, {
                source: 'transaction',
                ref: t.id,
                created: t.created || 0,
            });
        for (const p of this.db.all(
            `SELECT p.date, p.total_price, p.one_time, p.receipt_id, r.account_id, r.store, r.created FROM purchases p
      LEFT JOIN receipts r ON r.id=p.receipt_id WHERE p.date BETWEEN ? AND ?`,
            from,
            to,
        )) {
            add(
                p.date,
                own(p.account_id, p.date),
                -p.total_price,
                'expense',
                p.one_time ? 'One-time purchases' : 'Groceries',
                p.store || 'Groceries',
                { source: 'receipt', ref: p.receipt_id, created: p.created || 0 },
            );
        }
        for (const d of this.receiptDiscounts(from, to))
            add(
                d.date,
                own(d.account_id, d.date),
                d.amount,
                'expense',
                d.once ? 'One-time purchases' : 'Groceries',
                d.store,
                { source: 'receipt', ref: d.id, created: d.created },
            );
        for (const e of this.db.all(
            'SELECT id,date,title,cost FROM events WHERE cost>0 AND date BETWEEN ? AND ?',
            from,
            to,
        ))
            add(e.date, null, -e.cost, 'expense', 'Events', e.title, {
                source: 'event',
                ref: e.id,
            });
        return out;
    }

    /** Discounts on whole receipts (they lower what was paid, not the item prices). */
    receiptDiscounts(from, to) {
        return this.db
            .all(
                `SELECT r.id, r.date, r.store, r.account_id, r.created, r.disc_type, r.disc_value, COALESCE(SUM(p.total_price),0) sub, MIN(p.one_time) once
      FROM receipts r LEFT JOIN purchases p ON p.receipt_id=r.id WHERE r.disc_value > 0 AND r.date BETWEEN ? AND ? GROUP BY r.id`,
                from,
                to,
            )
            .map((r) => ({
                id: r.id,
                date: r.date,
                store: r.store,
                account_id: r.account_id,
                created: r.created || 0,
                once: !!r.once,
                amount: ReceiptCalc.discount(r.sub, r.disc_type, r.disc_value),
            }))
            .filter((d) => d.amount > 0);
    }

    /** Days on which interest of this account is paid, within (from, to]. */
    paymentDates(a, from, to) {
        const out = new Set();
        if (a.interest_interval !== 'maturity') {
            const step = MONTHS_PER_PAYMENT[a.interest_interval] || 1;
            for (let d = monthEnd(addDays(from, 1)); d <= to; d = monthEnd(addDays(d, 1)))
                if (Number(d.slice(5, 7)) % step === 0) out.add(d);
        }
        if (a.ends && a.ends > from && a.ends <= to) out.add(a.ends); // maturity, or closing the account: what has accrued is paid out
        return [...out].sort();
    }

    /** Rolls one account from (fromDate, balance) to toDate and returns { balance, accrued, interest, payments }.
     *  Interest accrues every day on the balance and is added to it only on payment days, so it is paid once per interval.
     *  `accrued` is interest earned but not yet paid; `accrued` in the options carries it over from an earlier roll.
     *  Entries dated on fromDate count only when made after the balance was set (fromAt). */
    roll(a, balance, fromDate, toDate, moves, { accrued = 0, fromAt = null } = {}) {
        let bal = balance,
            acc = accrued,
            cursor = fromDate,
            paid = 0;
        const byDate = new Map(),
            payments = [],
            pay = this.paymentDates(a, fromDate, toDate),
            rate = a.interest_rate / 100 / YEAR_DAYS;
        for (const m of moves) byDate.set(m.date, (byDate.get(m.date) || 0) + m.amount);
        if (fromAt != null)
            bal += moves.reduce(
                (sum, m) => (m.date === fromDate && m.created > fromAt ? sum + m.amount : sum),
                0,
            );
        const stops = new Set([...byDate.keys()].filter((d) => d > fromDate && d <= toDate));
        pay.forEach((d) => stops.add(d));
        if (toDate > fromDate) stops.add(toDate);
        for (const b of [...stops].sort()) {
            acc += bal * rate * daysBetween(cursor, b);
            bal += byDate.get(b) || 0;
            if (pay.includes(b)) {
                bal += acc;
                paid += acc;
                payments.push({ date: b, amount: acc });
                acc = 0;
            }
            cursor = b;
        }
        return { balance: bal, accrued: acc, interest: paid, payments };
    }
    accountMoves(a, from, to, flows) {
        return from > to
            ? []
            : this.movements(from, to, flows).filter((m) => m.account_id === a.id);
    }

    /** Savings accounts whose end date has come: everything, interest included, is paid to the default account and the account is closed. */
    settleDue(now = today()) {
        for (const a of this.accounts.list().filter((x) => x.ends && x.ends <= now)) {
            const to = this.defaultAccountId(a.id);
            if (to == null) continue;
            const date = a.ends > a.as_of ? a.ends : addDays(a.as_of, 1);
            const total =
                a.as_of < a.ends
                    ? this.roll(
                          a,
                          a.balance,
                          a.as_of,
                          a.ends,
                          this.accountMoves(a, a.as_of, a.ends),
                          { fromAt: a.as_of_at },
                      ).balance
                    : a.balance;
            this.db.tx(() => {
                if (total > 0.005)
                    this.db.run(
                        'INSERT INTO transactions(date,kind,amount,account_id,to_account_id,category,note,created) VALUES(?,?,?,?,?,?,?,?)',
                        date,
                        'transfer',
                        total,
                        a.id,
                        to,
                        'Savings payout',
                        `${a.name} ended`,
                        Date.now(),
                    );
                this.db.run('UPDATE accounts SET closed=1, closed_on=? WHERE id=?', date, a.id);
            });
        }
    }

    /** Current balances: the snapshot plus everything entered or planned since, plus interest already paid. `accrued` is interest not yet paid. */
    accountBalances(now = today()) {
        this.settleDue(now);
        const flows = this.flows.rows();
        return this.accounts.list().map((a) => {
            const r = this.roll(
                a,
                a.balance,
                a.as_of,
                now,
                this.accountMoves(a, a.as_of, now, flows),
                { fromAt: a.as_of_at },
            );
            return {
                ...a,
                current: r.balance,
                accrued: r.accrued,
                next_interest: this.paymentDates(a, now, addDays(now, 400))[0] || null,
            };
        });
    }

    monthTotals(month) {
        const from = `${month}-01`,
            t = { month, income: 0, expenses: 0, shopping: 0, events: 0, categories: {} };
        for (const m of this.movements(from, monthEnd(from))) {
            if (m.kind === 'income') t.income += m.amount;
            if (m.kind !== 'expense') continue;
            t.expenses -= m.amount;
            t.categories[m.category] = (t.categories[m.category] || 0) - m.amount;
            if (m.category === 'Groceries') t.shopping -= m.amount;
            if (m.category === 'Events') t.events -= m.amount;
        }
        return t;
    }

    /** The monthly surplus to aim for: the one you entered, otherwise what your savings goals need. */
    summary(now = today()) {
        const s = this.settings.get(),
            month = now.slice(0, 7),
            t = this.monthTotals(month),
            accounts = this.accountBalances(now);
        const weeksLeft = Math.max(
            1,
            Math.ceil((Number(monthEnd(now).slice(8)) - Number(now.slice(8)) + 1) / 7),
        );
        const goals = this.savingsGoals(now, accounts),
            required = goals.reduce((sum, g) => sum + g.required_monthly, 0);
        const manual = this.settings.isSet('target_surplus'),
            target = manual ? s.target_surplus : required;
        const source = manual ? 'manual' : goals.length ? 'goals' : 'none';
        const projectedSurplus = t.income - t.expenses;
        // Groceries are not starved by an automatic target: the budget never drops below your usual spending.
        const floor = source === 'goals' ? this.monthlyShopping(now) / 4.345 : 0;
        return {
            month,
            income: t.income,
            expenses: t.expenses,
            spent: t.shopping,
            events: t.events,
            projectedSurplus,
            categories: Object.entries(t.categories)
                .map(([category, amount]) => ({ category, amount }))
                .sort((a, b) => b.amount - a.amount),
            target_surplus: target,
            target_source: source,
            goals_required: required,
            onTrack: projectedSurplus >= target,
            weeksLeft,
            weeklyBudget: Math.max(floor, (projectedSurplus - target) / weeksLeft),
            netWorth: accounts.reduce((sum, a) => sum + a.current, 0),
            accounts,
            history: Array.from({ length: HISTORY_MONTHS }, (_, i) =>
                this.monthTotals(
                    Schedule.addMonths(`${month}-01`, i - HISTORY_MONTHS + 1, 1).slice(0, 7),
                ),
            ).map((h) => ({
                month: h.month,
                income: h.income,
                expenses: h.expenses,
                net: h.income - h.expenses,
            })),
        };
    }

    /** Average monthly spending on groceries over the last 90 days (one-time purchases are not part of it). */
    monthlyShopping(now = today()) {
        const from = addDays(now, -89),
            bought = this.db.get(
                'SELECT COALESCE(SUM(total_price),0) v FROM purchases WHERE one_time=0 AND date BETWEEN ? AND ?',
                from,
                now,
            ).v;
        return (
            (bought -
                this.receiptDiscounts(from, now)
                    .filter((d) => !d.once)
                    .reduce((sum, d) => sum + d.amount, 0)) /
            3
        );
    }

    /** Month-by-month forecast per account, including termination payouts (the money moves to the default account on that day).
     *  Balances are what the bank would show: interest appears on its payment day only; `accrued` holds interest earned but not yet paid. */
    projection(months = 12, now = today()) {
        months = Math.min(240, Math.max(1, Math.round(months) || 12));
        const flows = this.flows.rows(),
            accounts = this.accountBalances(now),
            shop = this.monthlyShopping(now),
            first = `${now.slice(0, 7)}-01`;
        const st = Object.fromEntries(
                accounts.map((a) => [a.id, { bal: a.current, acc: a.accrued }]),
            ),
            alive = new Set(accounts.map((a) => a.id));
        const rows = [],
            warnings = [],
            payouts = [],
            warned = new Set();
        for (let i = 0; i < months; i++) {
            const ms = Schedule.addMonths(first, i, 1),
                me = monthEnd(ms),
                from = i === 0 ? now : addDays(ms, -1),
                def = this.defaultAccountId();
            const moves = from < me ? this.movements(addDays(from, 1), me, flows) : [];
            const frac =
                Math.max(0, daysBetween(addDays(from, 1), me) + 1) / (daysBetween(ms, me) + 1);
            if (shop && frac && def != null)
                moves.push({
                    date: me,
                    account_id: def,
                    amount: -shop * frac,
                    kind: 'expense',
                    created: 0,
                });
            let income = 0,
                expenses = 0,
                interest = 0;
            // accounts ending this month pay out first, so the receiving account's month already contains that money
            for (const a of accounts.filter(
                (x) => alive.has(x.id) && x.ends && x.ends > from && x.ends <= me,
            )) {
                const r = this.roll(
                    a,
                    st[a.id].bal,
                    from,
                    a.ends,
                    moves.filter((m) => m.account_id === a.id),
                    { accrued: st[a.id].acc },
                );
                const to = this.defaultAccountId(a.id);
                if (to != null)
                    moves.push({
                        date: a.ends,
                        account_id: to,
                        amount: r.balance,
                        kind: 'transfer',
                        created: 0,
                    });
                payouts.push({
                    account: a.name,
                    date: a.ends,
                    amount: r.balance,
                    to: (accounts.find((x) => x.id === to) || {}).name || null,
                });
                interest += r.interest;
                st[a.id] = { bal: 0, acc: 0 };
                alive.delete(a.id);
            }
            for (const a of accounts.filter((x) => alive.has(x.id))) {
                const r = this.roll(
                    a,
                    st[a.id].bal,
                    from,
                    me,
                    moves.filter((m) => m.account_id === a.id),
                    { accrued: st[a.id].acc },
                );
                st[a.id] = { bal: r.balance, acc: r.accrued };
                interest += r.interest;
                if (r.balance < 0 && a.type !== 'credit' && !warned.has(a.id)) {
                    warned.add(a.id);
                    warnings.push({ account: a.name, month: ms.slice(0, 7), balance: r.balance });
                }
            }
            const end = Object.fromEntries(accounts.map((a) => [a.id, st[a.id].bal])),
                accrued = Object.fromEntries(accounts.map((a) => [a.id, st[a.id].acc]));
            moves.forEach((m) => {
                if (m.kind === 'income') income += m.amount;
                else if (m.kind === 'expense') expenses -= m.amount;
            });
            rows.push({
                month: ms.slice(0, 7),
                date: me,
                accounts: end,
                accrued,
                total: Object.values(end).reduce((sum, v) => sum + v, 0),
                income,
                expenses,
                interest,
                net: income - expenses + interest,
            });
        }
        return {
            today: now,
            start: accounts.reduce((sum, a) => sum + a.current, 0),
            months: rows,
            warnings,
            payouts,
            shopping: shop,
        };
    }

    /** Savings goals with progress, the forecast value at the deadline, and the extra monthly saving needed
     *  (the gap spread over the months left, allowing for the account's interest). */
    savingsGoals(now = today(), accounts = this.accountBalances(now)) {
        const goals = this.goals.list();
        if (!goals.length) return [];
        const need = Math.max(
                ...goals.map((g) => Math.ceil(daysBetween(now, g.deadline) / 30) + 1),
                1,
            ),
            proj = this.projection(need, now);
        const net = accounts.reduce((s, a) => s + a.current, 0);
        return goals.map((g) => {
            const acct = g.account_id ? accounts.find((a) => a.id === g.account_id) : null;
            const upto = proj.months.filter((m) => m.date <= g.deadline),
                n = Math.max(1, upto.length);
            const saved = g.account_id ? (acct ? acct.current : 0) : net;
            const projected = upto.length
                ? g.account_id
                    ? (upto.at(-1).accounts[g.account_id] ?? 0)
                    : upto.at(-1).total
                : saved;
            const i = acct ? acct.interest_rate / 1200 : 0,
                factor = i ? (Math.pow(1 + i, n) - 1) / i : n,
                gap = Math.max(0, g.amount - projected);
            return {
                ...g,
                saved,
                projected,
                months_left: n,
                gap,
                required_monthly: gap / factor,
                on_track: gap <= 0.005,
                progress: Math.min(100, Math.round((saved / g.amount) * 100)),
                warning:
                    acct && acct.ends && acct.ends < g.deadline
                        ? `${acct.name} ends on ${acct.ends}, before this goal's deadline`
                        : g.account_id && !acct
                          ? 'The account of this goal was closed'
                          : null,
            };
        });
    }

    /** Balance of every account (and the total) over time. Each balance is rolled forward from the latest recorded snapshot
     *  (when the account was added or its balance was set), so interest and all later movements are included. */
    history(now = today(), { from = null, step = 'auto' } = {}) {
        this.settleDue(now);
        const accounts = this.accounts.all(),
            anchors = this.db.all('SELECT * FROM balance_history ORDER BY date');
        if (!anchors.length) return { dates: [], accounts: [], total: [], first: null };
        const first = anchors[0].date,
            begin = from && from > first ? from : first,
            by = step === 'auto' ? (daysBetween(begin, now) <= 120 ? 'week' : 'month') : step;
        const set = new Set([begin, now]);
        if (by === 'week') for (let d = addDays(begin, 7); d < now; d = addDays(d, 7)) set.add(d);
        else for (let d = monthEnd(begin); d < now; d = monthEnd(addDays(d, 1))) set.add(d);
        accounts
            .filter((a) => a.closed && a.closed_on > begin && a.closed_on <= now)
            .forEach((a) => set.add(a.closed_on));
        const dates = [...set].filter((d) => d >= begin && d <= now).sort(),
            flows = this.flows.rows();
        const series = accounts.map((a) => {
            const mine = anchors.filter((x) => x.account_id === a.id),
                last = a.closed ? a.closed_on : now;
            const meta = {
                id: a.id,
                name: a.name,
                type: a.type,
                closed: !!a.closed,
                closed_on: a.closed_on,
            };
            if (!mine.length) return { ...meta, points: dates.map(() => null) };
            const moves = this.accountMoves(a, mine[0].date, now, flows);
            return {
                ...meta,
                points: dates.map((d) => {
                    if (d < mine[0].date || d > last) return null;
                    const anchor = [...mine].reverse().find((x) => x.date <= d);
                    return this.roll(a, anchor.balance, anchor.date, d, moves, {
                        fromAt: anchor.at,
                    }).balance;
                }),
            };
        });
        return {
            dates,
            accounts: series,
            first,
            total: dates.map((_, i) => series.reduce((s, a) => s + (a.points[i] ?? 0), 0)),
        };
    }

    /** Everything that happened on one account, newest first, with the balance after each entry: planned items, logged transactions,
     *  transfers, receipts (one line per receipt), event costs, interest payments and balance corrections.
     *  `days` limits how far back it goes (0 = all). The balances are exactly the ones used everywhere else. */
    ledger(accountId, now = today(), { days = 120 } = {}) {
        this.settleDue(now);
        const all = this.accounts.all(),
            a = all.find((x) => x.id === Number(accountId));
        if (!a) throw new Error('Unknown account');
        const names = Object.fromEntries(all.map((x) => [x.id, x.name]));
        const anchors = this.db.all(
            'SELECT * FROM balance_history WHERE account_id=? ORDER BY date, id',
            a.id,
        );
        const account = {
            id: a.id,
            name: a.name,
            type: a.type,
            closed: !!a.closed,
            closed_on: a.closed_on,
            interest_rate: a.interest_rate,
            interest_interval: a.interest_interval,
        };
        if (!anchors.length) return { account, entries: [], opening: null, accrued: 0 };
        const last = a.closed ? a.closed_on : now,
            moves = this.accountMoves(a, anchors[0].date, last, this.flows.rows());
        const label = (m) =>
            m.kind === 'transfer'
                ? `Transfer ${m.amount < 0 ? 'to' : 'from'} ${names[m.other] || 'another account'}${m.name && m.name !== 'transfer' ? ` (${m.name})` : ''}`
                : m.name;
        const entries = [];
        let before = null,
            tail = null;
        anchors.forEach((anc, i) => {
            const next = anchors[i + 1],
                end = next ? next.date : last;
            const stretch = moves.filter(
                (m) => !(next && m.date === end && next.at != null && m.created > next.at),
            ); // entered after the next balance was set: counted there
            const r = this.roll(a, anc.balance, anc.date, end, stretch, { fromAt: anc.at });
            const diff = before == null ? 0 : anc.balance - before,
                fixed = before != null && Math.abs(diff) > 0.005;
            const rows = [
                {
                    date: anc.date,
                    order: 0,
                    source: 'balance',
                    label: fixed ? 'Balance corrected' : 'Balance set',
                    amount: fixed ? diff : 0,
                    set: anc.balance,
                },
            ];
            const receipts = new Map();
            for (const m of stretch.filter(
                (x) =>
                    (x.date > anc.date && x.date <= end) ||
                    (x.date === anc.date && anc.at != null && x.created > anc.at),
            )) {
                if (m.source === 'receipt') {
                    const key = m.ref ?? `none-${m.date}`,
                        g = receipts.get(key) || {
                            date: m.date,
                            order: 1,
                            source: 'receipt',
                            ref: m.ref,
                            label: m.name,
                            amount: 0,
                        };
                    g.amount += m.amount;
                    receipts.set(key, g);
                } else
                    rows.push({
                        date: m.date,
                        order: 1,
                        source: m.source === 'flow' ? 'planned' : m.source,
                        ref: m.ref,
                        category: m.category,
                        label: label(m),
                        amount: m.amount,
                    });
            }
            rows.push(
                ...receipts.values(),
                ...r.payments.map((p) => ({
                    date: p.date,
                    order: 2,
                    source: 'interest',
                    label: 'Interest paid',
                    amount: p.amount,
                })),
            );
            rows.sort((x, y) => x.date.localeCompare(y.date) || x.order - y.order);
            let run = anc.balance;
            for (const row of rows) {
                if (row.set != null) run = row.set;
                else run += row.amount;
                row.balance = run;
            }
            entries.push(...rows);
            before = r.balance;
            tail = r;
        });
        for (const e of entries.filter((x) => x.source === 'receipt' && x.ref != null)) {
            const lines = this.db.all(
                'SELECT COALESCE(i.name, p.name) name, p.total_price net, p.one_time once FROM purchases p LEFT JOIN items i ON i.id=p.item_id WHERE p.receipt_id=? ORDER BY p.id',
                e.ref,
            );
            e.detail = lines.map((l) => ({ name: l.name, net: l.net }));
            if (lines.length && lines.every((l) => l.once)) e.label += ' (one-time purchase)';
        }
        const cutoff = days > 0 ? addDays(now, -days) : '0000-01-01',
            before_cut = entries.filter((e) => e.date < cutoff).at(-1);
        return {
            account,
            entries: entries.filter((e) => e.date >= cutoff).reverse(),
            opening: before_cut ? before_cut.balance : null,
            accrued: a.closed ? 0 : tail.accrued,
        };
    }
}
module.exports = { FinanceService };
