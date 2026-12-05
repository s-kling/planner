const { today, addDays, isDate } = require('../dates');
const { Schedule, PERIODS } = require('./schedule');

const ACCOUNT_TYPES = ['checking', 'savings', 'cash', 'investment', 'credit'];
const KINDS = ['income', 'expense', 'transfer'];
const id = (v) => (v === '' || v == null || Number(v) === 0 ? null : Number(v));

const INTERVALS = ['monthly', 'quarterly', 'semiannual', 'yearly', 'maturity'];

/** Bank / savings / cash accounts. `balance` is a snapshot as of `as_of`; interest and later movements are added on top.
 *  Interest accrues daily and is paid once per interval (monthly, quarterly, twice a year, yearly) or only at maturity (fixed deposit).
 *  A savings account can have an end date: then everything is paid to the default account and the account is closed. */
class AccountService {
    constructor(db) {
        this.db = db;
    }
    check(a, selfId = null) {
        if (!a.name || !String(a.name).trim()) throw new Error('Account name is required');
        if (!ACCOUNT_TYPES.includes(a.type))
            throw new Error(`Type must be one of ${ACCOUNT_TYPES.join(', ')}`);
        if (a.balance === '' || !Number.isFinite(Number(a.balance)))
            throw new Error('Balance must be a number');
        if (
            a.interest_rate !== '' &&
            a.interest_rate != null &&
            !Number.isFinite(Number(a.interest_rate))
        )
            throw new Error('Interest must be a number');
        if (a.interest_interval && !INTERVALS.includes(a.interest_interval))
            throw new Error(`Interest is paid ${INTERVALS.join(', ')}`);
        if (a.interest_interval === 'maturity' && !a.ends)
            throw new Error('Interest paid at maturity (a fixed deposit) needs an end date');
        if (a.ends) {
            if (!isDate(a.ends)) throw new Error('Termination date must be a date');
            if (a.type !== 'savings')
                throw new Error('Only savings accounts can have a termination date');
            if (!this.db.get('SELECT 1 x FROM accounts WHERE closed=0 AND id IS NOT ?', selfId))
                throw new Error(
                    'Add another account first: the money is paid to your default account when a savings account ends',
                );
        }
    }
    list() {
        return this.db.all('SELECT * FROM accounts WHERE closed=0 ORDER BY id');
    }
    all() {
        return this.db.all('SELECT * FROM accounts ORDER BY id');
    }
    /** `at` is the moment the balance was set: entries made later on the same day count on top of it. */
    anchor(accountId, date, balance, at = Date.now()) {
        this.db.run(
            'INSERT INTO balance_history(account_id,date,balance,at) VALUES(?,?,?,?) ON CONFLICT(account_id,date) DO UPDATE SET balance=excluded.balance, at=excluded.at',
            accountId,
            date,
            Number(balance),
            at,
        );
    }
    add(a) {
        this.check(a);
        const asOf = isDate(a.as_of) ? a.as_of : today(),
            at = Date.now();
        const r = this.db.run(
            'INSERT INTO accounts(name,type,balance,as_of,interest_rate,ends,interest_interval,as_of_at) VALUES(?,?,?,?,?,?,?,?)',
            a.name.trim(),
            a.type,
            Number(a.balance),
            asOf,
            Number(a.interest_rate) || 0,
            a.ends || null,
            a.interest_interval || 'monthly',
            at,
        );
        this.anchor(r.lastInsertRowid, asOf, a.balance, at);
        return this.db.get('SELECT * FROM accounts WHERE id=?', r.lastInsertRowid);
    }
    update(accountId, a) {
        const cur = this.db.get('SELECT * FROM accounts WHERE id=?', accountId);
        if (!cur) throw new Error('Unknown account');
        if (cur.closed) throw new Error('This account has been closed');
        const m = {
            ...cur,
            ...a,
            balance: a.balance === undefined ? cur.balance : a.balance,
            ends: a.ends === undefined ? cur.ends : a.ends || null,
            interest_interval: a.interest_interval || cur.interest_interval,
        };
        this.check(m, accountId);
        const setting = a.balance !== undefined,
            asOf = setting ? (isDate(a.as_of) ? a.as_of : today()) : cur.as_of,
            at = setting ? Date.now() : cur.as_of_at;
        this.db.run(
            'UPDATE accounts SET name=?,type=?,balance=?,as_of=?,interest_rate=?,ends=?,interest_interval=?,as_of_at=? WHERE id=?',
            m.name.trim(),
            m.type,
            Number(m.balance),
            asOf,
            Number(m.interest_rate) || 0,
            m.ends,
            m.interest_interval,
            at,
            accountId,
        );
        if (setting) this.anchor(accountId, asOf, m.balance, at);
        return this.db.get('SELECT * FROM accounts WHERE id=?', accountId);
    }
    remove(accountId) {
        const used = this.db.get(
            'SELECT (SELECT COUNT(*) FROM flows WHERE account_id=? OR to_account_id=?) + (SELECT COUNT(*) FROM transactions WHERE account_id=? OR to_account_id=?) + (SELECT COUNT(*) FROM receipts WHERE account_id=?) n',
            accountId,
            accountId,
            accountId,
            accountId,
            accountId,
        ).n;
        if (used)
            throw new Error(
                'This account is used by planned items, transactions or receipts. Delete or move them first.',
            );
        this.db.run('DELETE FROM balance_history WHERE account_id=?', accountId);
        this.db.run('DELETE FROM accounts WHERE id=?', accountId);
    }
}

/** A target amount by a date, e.g. a car for 15,000 EUR. Optionally tied to one account (otherwise it is measured on net worth). */
class SavingsGoalService {
    constructor(db) {
        this.db = db;
    }
    clean(g) {
        if (!g.name || !String(g.name).trim()) throw new Error('Name is required');
        if (!(Number(g.amount) > 0)) throw new Error('Amount must be greater than 0');
        if (!isDate(g.deadline)) throw new Error('Deadline must be a date');
        if (g.deadline > addDays(today(), 365 * 20))
            throw new Error('Deadline can be at most 20 years ahead');
        const account = id(g.account_id);
        if (account && !this.db.get('SELECT 1 x FROM accounts WHERE id=? AND closed=0', account))
            throw new Error('Unknown account');
        return {
            name: String(g.name).trim(),
            amount: Number(g.amount),
            deadline: g.deadline,
            account,
        };
    }
    list() {
        return this.db.all('SELECT * FROM saving_goals ORDER BY deadline, id');
    }
    add(g) {
        const c = this.clean(g);
        const r = this.db.run(
            'INSERT INTO saving_goals(name,amount,deadline,account_id,created) VALUES(?,?,?,?,?)',
            c.name,
            c.amount,
            c.deadline,
            c.account,
            today(),
        );
        return this.db.get('SELECT * FROM saving_goals WHERE id=?', r.lastInsertRowid);
    }
    update(goalId, g) {
        const c = this.clean(g);
        this.db.run(
            'UPDATE saving_goals SET name=?,amount=?,deadline=?,account_id=? WHERE id=?',
            c.name,
            c.amount,
            c.deadline,
            c.account,
            goalId,
        );
    }
    remove(goalId) {
        this.db.run('DELETE FROM saving_goals WHERE id=?', goalId);
    }
}

class MoneyItems {
    constructor(db, table) {
        this.db = db;
        this.table = table;
    }
    clean(x, dateField) {
        if (!KINDS.includes(x.kind)) throw new Error('Type must be income, expense or transfer');
        if (!(Number(x.amount) > 0)) throw new Error('Amount must be greater than 0');
        if (!isDate(x[dateField])) throw new Error('A valid date is required');
        const out = {
            ...x,
            amount: Number(x.amount),
            account_id: id(x.account_id),
            to_account_id: id(x.to_account_id),
            category: (x.category || '').trim() || null,
        };
        if (x.kind === 'transfer') {
            if (!out.account_id || !out.to_account_id)
                throw new Error('Transfers need a from and a to account');
            if (out.account_id === out.to_account_id)
                throw new Error('Choose two different accounts');
        } else out.to_account_id = null;
        return out;
    }
    remove(itemId) {
        this.db.run(`DELETE FROM ${this.table} WHERE id=?`, itemId);
    }
}

/** Planned income, expenses and transfers: one-off or repeating (rent, salary, yearly magazine, monthly saving ...). */
class FlowService extends MoneyItems {
    constructor(db) {
        super(db, 'flows');
    }
    clean(f) {
        if (!f.name || !String(f.name).trim()) throw new Error('Name is required');
        if (!PERIODS.includes(f.period))
            throw new Error(`Repeats must be one of ${PERIODS.join(', ')}`);
        const out = super.clean(f, 'start');
        if (f.end && (!isDate(f.end) || f.end < f.start))
            throw new Error('End must be a date on or after the start');
        return { ...out, name: f.name.trim(), end: f.end || null };
    }
    rows() {
        return this.db.all('SELECT * FROM flows ORDER BY name');
    }
    list(now = today()) {
        return this.rows().map((f) => ({
            ...f,
            monthly: Schedule.monthly(f),
            next: Schedule.occurrences(f, now, addDays(now, 400))[0] || null,
        }));
    }
    add(f) {
        const c = this.clean(f);
        const r = this.db.run(
            'INSERT INTO flows(name,kind,amount,period,start,end,account_id,to_account_id,category) VALUES(?,?,?,?,?,?,?,?,?)',
            c.name,
            c.kind,
            c.amount,
            c.period,
            c.start,
            c.end,
            c.account_id,
            c.to_account_id,
            c.category,
        );
        return this.db.get('SELECT * FROM flows WHERE id=?', r.lastInsertRowid);
    }
    update(flowId, f) {
        const c = this.clean(f);
        this.db.run(
            'UPDATE flows SET name=?,kind=?,amount=?,period=?,start=?,end=?,account_id=?,to_account_id=?,category=? WHERE id=?',
            c.name,
            c.kind,
            c.amount,
            c.period,
            c.start,
            c.end,
            c.account_id,
            c.to_account_id,
            c.category,
            flowId,
        );
    }
}

/** Actual one-off money movements you log (a gift, a repair, a refund ...). */
class TransactionService extends MoneyItems {
    constructor(db) {
        super(db, 'transactions');
    }
    list(limit = 200) {
        return this.db.all('SELECT * FROM transactions ORDER BY date DESC, id DESC LIMIT ?', limit);
    }
    add(t) {
        const c = this.clean(t, 'date');
        const r = this.db.run(
            'INSERT INTO transactions(date,kind,amount,account_id,to_account_id,category,note,created) VALUES(?,?,?,?,?,?,?,?)',
            c.date,
            c.kind,
            c.amount,
            c.account_id,
            c.to_account_id,
            c.category,
            t.note || null,
            Date.now(),
        );
        return this.db.get('SELECT * FROM transactions WHERE id=?', r.lastInsertRowid);
    }
    update(txId, t) {
        const c = this.clean(t, 'date');
        this.db.run(
            'UPDATE transactions SET date=?,kind=?,amount=?,account_id=?,to_account_id=?,category=?,note=? WHERE id=?',
            c.date,
            c.kind,
            c.amount,
            c.account_id,
            c.to_account_id,
            c.category,
            t.note || null,
            txId,
        );
    }
}
module.exports = {
    INTERVALS,
    SavingsGoalService,
    AccountService,
    FlowService,
    TransactionService,
    ACCOUNT_TYPES,
};
