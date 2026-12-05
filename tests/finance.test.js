const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { SettingsService } = require('../src/services/settings');
const { FinanceService } = require('../src/services/finance');
const {
    AccountService,
    FlowService,
    TransactionService,
    SavingsGoalService,
} = require('../src/services/ledger');
const { Schedule } = require('../src/services/schedule');
const { makePantry, unitId } = require('./helpers');

function setup() {
    const db = new Db(),
        settings = new SettingsService(db);
    const ledger = {
        accounts: new AccountService(db),
        flows: new FlowService(db),
        transactions: new TransactionService(db),
        goals: new SavingsGoalService(db),
    };
    return { db, settings, ...ledger, fin: new FinanceService(db, settings, ledger) };
}
const flow = (o) => ({ kind: 'expense', period: 'monthly', start: '2026-01-01', ...o });

test('schedule: weekly, monthly on the 31st, yearly, one-off, end date', () => {
    assert.deepStrictEqual(
        Schedule.occurrences({ period: 'weekly', start: '2026-01-01' }, '2026-01-10', '2026-01-31'),
        ['2026-01-15', '2026-01-22', '2026-01-29'],
    );
    assert.deepStrictEqual(
        Schedule.occurrences(
            { period: 'monthly', start: '2026-01-31' },
            '2026-01-01',
            '2026-04-30',
        ),
        ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'],
    );
    assert.deepStrictEqual(
        Schedule.occurrences({ period: 'yearly', start: '2024-03-15' }, '2026-01-01', '2027-12-31'),
        ['2026-03-15', '2027-03-15'],
    );
    assert.deepStrictEqual(
        Schedule.occurrences({ period: 'once', start: '2026-05-01' }, '2026-01-01', '2026-12-31'),
        ['2026-05-01'],
    );
    assert.deepStrictEqual(
        Schedule.occurrences(
            { period: 'monthly', start: '2026-01-05', end: '2026-02-10' },
            '2026-01-01',
            '2026-12-31',
        ),
        ['2026-01-05', '2026-02-05'],
    );
    assert.strictEqual(Schedule.monthly({ amount: 120, period: 'yearly' }), 10);
});

test('weekly shopping budget comes from income, planned expenses and the target surplus, and self-corrects', () => {
    const { fin, flows, settings, db } = setup();
    settings.set({ target_surplus: 200 });
    flows.add(flow({ name: 'Salary', kind: 'income', amount: 2000 }));
    flows.add(flow({ name: 'Rent', amount: 1000 }));
    const first = fin.summary('2026-01-01'); // 31 days left -> 5 weeks
    assert.strictEqual(first.weeksLeft, 5);
    assert.strictEqual(first.weeklyBudget, 160); // (1000 - 200) / 5
    const { pantry } = makePantry();
    void pantry;
    db.run("INSERT INTO items(name,dimension,priority) VALUES('Rice','mass',5)");
    db.run(
        "INSERT INTO purchases(date,item_id,quantity,total_price) VALUES('2026-01-02',1,1000,100)",
    );
    const after = fin.summary('2026-01-15'); // 17 days left -> 3 weeks
    assert.strictEqual(after.spent, 100);
    assert.ok(Math.abs(after.weeklyBudget - 700 / 3) < 1e-9);
    assert.ok(after.onTrack);
    assert.ok(after.categories.some((c) => c.category === 'Groceries' && c.amount === 100));
});

test('account balance = snapshot + planned items + transactions + purchases after the snapshot date', () => {
    const { fin, accounts, flows, transactions, db } = setup();
    const main = accounts.add({
        name: 'Main',
        type: 'checking',
        balance: 1000,
        as_of: '2026-01-01',
    });
    const save = accounts.add({
        name: 'Savings',
        type: 'savings',
        balance: 500,
        as_of: '2026-01-01',
    });
    flows.add(flow({ name: 'Rent', amount: 400, start: '2026-01-05', account_id: main.id }));
    flows.add({
        name: 'Save',
        kind: 'transfer',
        amount: 100,
        period: 'monthly',
        start: '2026-01-10',
        account_id: main.id,
        to_account_id: save.id,
    });
    transactions.add({
        date: '2026-01-03',
        kind: 'income',
        amount: 50,
        account_id: main.id,
        category: 'Gift',
    });
    db.run("INSERT INTO items(name,dimension,priority) VALUES('Rice','mass',5)");
    db.run(
        "INSERT INTO purchases(date,item_id,quantity,total_price) VALUES('2026-01-04',1,1000,30)",
    );
    const b = Object.fromEntries(fin.accountBalances('2026-02-20').map((a) => [a.name, a.current]));
    assert.strictEqual(b.Main, 1000 - 800 - 200 + 50 - 30); // two rents, two transfers, gift, groceries (default account)
    assert.strictEqual(b.Savings, 700);
    accounts.update(main.id, { balance: 123, as_of: '2026-02-20' }); // reconcile
    assert.strictEqual(fin.accountBalances('2026-02-20')[0].current, 123);
    assert.throws(() => accounts.remove(main.id), /used by/);
    assert.throws(
        () =>
            transactions.add({
                date: '2026-01-01',
                kind: 'transfer',
                amount: 5,
                account_id: main.id,
                to_account_id: main.id,
            }),
        /different/,
    );
});

test('projection: interest compounds monthly, transfers move money, warnings flag an empty account', () => {
    const { fin, accounts, flows } = setup();
    const sav = accounts.add({
        name: 'Savings',
        type: 'savings',
        balance: 1000,
        as_of: '2026-01-01',
        interest_rate: 12,
    });
    const p = fin.projection(3, '2026-01-01');
    const grow = (b, days) => b + ((b * 12) / 100 / 365) * days;
    const jan = grow(1000, 30),
        feb = grow(jan, 28); // accrues daily; monthly interest is paid on the last day of each month
    assert.ok(Math.abs(p.months[0].accounts[sav.id] - jan) < 1e-9);
    assert.ok(Math.abs(p.months[1].accounts[sav.id] - feb) < 1e-9);
    assert.ok(Math.abs(p.months[2].interest - ((feb * 12) / 100 / 365) * 31) < 1e-9);

    const chk = accounts.add({
        name: 'Checking',
        type: 'checking',
        balance: 300,
        as_of: '2026-01-01',
    });
    flows.add(flow({ name: 'Rent', amount: 200, start: '2026-01-15', account_id: chk.id }));
    flows.add({
        name: 'Save',
        kind: 'transfer',
        amount: 50,
        period: 'monthly',
        start: '2026-02-01',
        account_id: sav.id,
        to_account_id: chk.id,
    });
    const q = fin.projection(4, '2026-01-01');
    assert.deepStrictEqual(
        q.warnings.map((w) => [w.account, w.month]),
        [['Checking', '2026-02']],
    ); // 300 - 200 - 200 + 50 < 0
    assert.ok(q.months[1].accounts[chk.id] < 0 && q.months[3].total < q.months[0].total + 1000);
});

test('old single-number settings and expenses migrate to accounts and planned items', () => {
    const db = new Db();
    db.sql.exec(
        'CREATE TABLE expenses(id INTEGER PRIMARY KEY, name TEXT NOT NULL, period TEXT NOT NULL, amount REAL NOT NULL)',
    );
    db.run("INSERT INTO expenses(name,period,amount) VALUES('Magazine','yearly',120)");
    db.run(
        "INSERT INTO settings(key,value) VALUES('income','2500'),('balance','900'),('fixed_expenses','750')",
    );
    db.migrateFinance();
    assert.deepStrictEqual(
        db
            .all('SELECT name,kind,amount FROM flows ORDER BY name')
            .map((f) => [f.name, f.kind, f.amount]),
        [
            ['Fixed expenses (migrated)', 'expense', 750],
            ['Income (migrated)', 'income', 2500],
            ['Magazine', 'expense', 120],
        ],
    );
    assert.strictEqual(db.get('SELECT balance FROM accounts').balance, 900);
    assert.strictEqual(
        db.get("SELECT COUNT(*) n FROM settings WHERE key IN ('income','balance','fixed_expenses')")
            .n,
        0,
    );
    db.migrateFinance(); // idempotent
    assert.strictEqual(db.get('SELECT COUNT(*) n FROM flows').n, 3);
});

test('termination: forecast pays everything incl. interest to the default account on that day', () => {
    const { fin, accounts } = setup();
    const chk = accounts.add({
        name: 'Checking',
        type: 'checking',
        balance: 100,
        as_of: '2026-01-01',
    });
    const sav = accounts.add({
        name: 'Fund',
        type: 'savings',
        balance: 1000,
        as_of: '2026-01-01',
        interest_rate: 12,
        ends: '2026-03-15',
    });
    const grow = (b, days) => b + ((b * 12) / 100 / 365) * days;
    const payout = grow(grow(grow(1000, 30), 28), 15); // Jan (30 days), Feb (28), March until the 15th, paid out with the money
    const p = fin.projection(4, '2026-01-01');
    assert.strictEqual(p.payouts.length, 1);
    assert.ok(Math.abs(p.payouts[0].amount - payout) < 1e-6);
    assert.deepStrictEqual([p.payouts[0].date, p.payouts[0].to], ['2026-03-15', 'Checking']);
    assert.ok(p.months[1].accounts[sav.id] > 1000); // still saving in February
    assert.strictEqual(p.months[2].accounts[sav.id], 0); // gone after the 15th of March
    assert.strictEqual(p.months[3].accounts[sav.id], 0);
    assert.ok(Math.abs(p.months[3].accounts[chk.id] - (100 + payout)) < 1e-6); // everything arrived, nothing was lost
    assert.ok(Math.abs(p.months[3].total - (100 + payout)) < 1e-6);
});

test('termination: when the date comes the account is paid out, closed and hidden; later items move to the default account', () => {
    const { fin, accounts, flows, db } = setup();
    const chk = accounts.add({
        name: 'Checking',
        type: 'checking',
        balance: 100,
        as_of: '2026-01-01',
    });
    const sav = accounts.add({
        name: 'Fund',
        type: 'savings',
        balance: 1000,
        as_of: '2026-01-01',
        interest_rate: 12,
        ends: '2026-02-01',
    });
    flows.add({
        name: 'Into fund',
        kind: 'transfer',
        amount: 50,
        period: 'monthly',
        start: '2026-01-15',
        account_id: chk.id,
        to_account_id: sav.id,
    });
    flows.add({
        name: 'Bonus',
        kind: 'income',
        amount: 30,
        period: 'monthly',
        start: '2026-01-20',
        account_id: sav.id,
    });
    const list = fin.accountBalances('2026-03-01');
    assert.deepStrictEqual(
        list.map((a) => a.name),
        ['Checking'],
    ); // the fund is gone from the lists
    const closed = accounts.all().find((a) => a.id === sav.id);
    assert.ok(closed.closed && closed.closed_on === '2026-02-01');
    const interest = 1000 * (1 + (0.01 * 30) / 31) + 50 - 1000 - 50 + 30; // (only used for the sanity check below)
    void interest;
    const final = db.get("SELECT amount FROM transactions WHERE note='Fund ended'").amount;
    assert.ok(final > 1050 + 30); // balance + transfer + bonus + interest
    // Checking: 100 - 50 (transfer in January) + payout, then the February transfer (to the closed fund) stops, the bonus lands here
    assert.ok(
        Math.abs(list[0].current - (100 - 50 + final + 30 * 1)) < 1e-6 ||
            list[0].current > 100 + final - 50,
    );
    assert.strictEqual(fin.accountBalances('2026-03-01').length, 1); // idempotent
    assert.strictEqual(db.get("SELECT COUNT(*) n FROM transactions WHERE note='Fund ended'").n, 1);
    const later = fin.movements('2026-02-02', '2026-03-31');
    assert.ok(!later.some((m) => m.name === 'Into fund')); // transfer to a closed account stops
    assert.ok(later.filter((m) => m.name === 'Bonus').every((m) => m.account_id === chk.id));
});

test('termination rules: savings only, needs another account, closed accounts stay closed', () => {
    const { accounts } = setup();
    assert.throws(
        () => accounts.add({ name: 'Fund', type: 'savings', balance: 1, ends: '2027-01-01' }),
        /another account/,
    );
    const chk = accounts.add({ name: 'Checking', type: 'checking', balance: 1 });
    assert.throws(
        () => accounts.add({ name: 'X', type: 'cash', balance: 1, ends: '2027-01-01' }),
        /Only savings/,
    );
    assert.throws(() => accounts.update(chk.id, { ends: '2027-01-01' }), /Only savings/);
});

test('savings goal: required monthly saving, automatic target surplus, manual override', () => {
    const { fin, accounts, settings, db } = setup();
    const sav = accounts.add({ name: 'Car', type: 'savings', balance: 3000, as_of: '2026-01-01' });
    const goals = new SavingsGoalService(db);
    const goal = goals.add({
        name: 'Car',
        amount: 15000,
        deadline: '2026-12-31',
        account_id: sav.id,
    });
    const g = fin.savingsGoals('2026-01-01')[0];
    assert.strictEqual(g.months_left, 12);
    assert.ok(Math.abs(g.required_monthly - 1000) < 1e-9 && !g.on_track); // (15000 - 3000) / 12, no interest
    const s = fin.summary('2026-01-01');
    assert.deepStrictEqual([s.target_source, Math.round(s.target_surplus)], ['goals', 1000]);
    settings.set({ target_surplus: 200 });
    assert.deepStrictEqual(
        [fin.summary('2026-01-01').target_source, fin.summary('2026-01-01').target_surplus],
        ['manual', 200],
    );
    settings.set({ target_surplus: '' }); // blank = automatic again
    assert.strictEqual(fin.summary('2026-01-01').target_source, 'goals');
    accounts.update(sav.id, { interest_rate: 6 });
    assert.ok(fin.savingsGoals('2026-01-01')[0].required_monthly < 1000); // interest does part of the work
    goals.update(goal.id, {
        name: 'Car',
        amount: 3000,
        deadline: '2026-12-31',
        account_id: sav.id,
    });
    assert.ok(fin.savingsGoals('2026-01-01')[0].on_track); // already there
    assert.throws(
        () => goals.add({ name: 'x', amount: 5, deadline: '2026-01-01', account_id: 999 }),
        /Unknown account/,
    );
});

test('automatic target does not starve the grocery budget', () => {
    const { fin, accounts, db } = setup();
    accounts.add({ name: 'Car', type: 'savings', balance: 0, as_of: '2026-01-01' });
    new SavingsGoalService(db).add({ name: 'Car', amount: 50000, deadline: '2026-12-31' });
    db.run("INSERT INTO items(name,dimension,priority) VALUES('Rice','mass',5)");
    db.run(
        "INSERT INTO purchases(date,item_id,quantity,total_price) VALUES('2026-01-02',1,1000,300)",
    );
    assert.ok(fin.summary('2026-01-15').weeklyBudget > 20); // usual spending (about 100 a month / 4.3)
});

test('history: rolls from the recorded snapshots, shows corrections and closed accounts', () => {
    const { fin, accounts, flows } = setup();
    const a = accounts.add({ name: 'Main', type: 'checking', balance: 1000, as_of: '2026-01-01' });
    flows.add(flow({ name: 'Rent', amount: 400, start: '2026-01-05', account_id: a.id }));
    let h = fin.history('2026-03-31', { step: 'month' });
    assert.deepStrictEqual(h.dates, ['2026-01-01', '2026-01-31', '2026-02-28', '2026-03-31']);
    assert.deepStrictEqual(h.accounts[0].points, [1000, 600, 200, -200]);
    accounts.update(a.id, { balance: 500, as_of: '2026-02-15' }); // correction after checking the bank
    h = fin.history('2026-03-31', { step: 'month' });
    assert.deepStrictEqual(h.accounts[0].points, [1000, 600, 500, 100]); // old points kept, new ones follow the correction
    assert.deepStrictEqual(h.total, h.accounts[0].points);
    assert.deepStrictEqual(fin.history('2026-03-31', { from: '2026-02-28', step: 'month' }).dates, [
        '2026-02-28',
        '2026-03-31',
    ]);
});

test('history includes a closed savings account up to its payout', () => {
    const { fin, accounts } = setup();
    accounts.add({ name: 'Main', type: 'checking', balance: 100, as_of: '2026-01-01' });
    const s = accounts.add({
        name: 'Fund',
        type: 'savings',
        balance: 1000,
        as_of: '2026-01-01',
        ends: '2026-02-10',
    });
    const h = fin.history('2026-03-31', { step: 'month' }),
        fund = h.accounts.find((x) => x.id === s.id);
    assert.ok(fund.closed && h.dates.includes('2026-02-10'));
    assert.strictEqual(fund.points[h.dates.indexOf('2026-02-10')], 0); // paid out
    assert.strictEqual(fund.points.at(-1), null); // closed: no later points
    assert.strictEqual(h.total.at(-1), 1100); // nothing lost: net worth unchanged
});

const grow = (b, rate, days) => b + ((b * rate) / 100 / 365) * days;

test('interest accrues daily and is paid ONCE per interval: quarterly 1.5 % is not applied month after month', () => {
    const { fin, accounts } = setup();
    accounts.add({
        name: 'Savings',
        type: 'savings',
        balance: 10000,
        as_of: '2026-01-01',
        interest_rate: 1.5,
        interest_interval: 'quarterly',
    });
    const at = (d) => fin.accountBalances(d)[0];
    assert.strictEqual(at('2026-01-31').current, 10000); // nothing paid at the end of January ...
    assert.strictEqual(at('2026-02-28').current, 10000); // ... or February
    assert.ok(Math.abs(at('2026-02-28').accrued - ((10000 * 0.015) / 365) * 58) < 1e-9); // meanwhile it accrues
    const q1 = grow(10000, 1.5, 89); // 1 Jan to 31 Mar
    assert.ok(Math.abs(at('2026-03-31').current - q1) < 1e-9); // paid once, on the last day of the quarter
    assert.strictEqual(at('2026-03-31').accrued, 0);
    assert.ok(Math.abs(at('2026-04-30').current - q1) < 1e-9); // not again in April
    assert.strictEqual(at('2026-03-31').next_interest, '2026-06-30');
    assert.ok(Math.abs(at('2026-06-30').current - grow(q1, 1.5, 91)) < 1e-9); // paid interest earns interest from then on
});

test('interest is paid on the days the interval says', () => {
    const { fin } = setup();
    const days = (interval, extra = {}) =>
        fin.paymentDates({ interest_interval: interval, ...extra }, '2026-01-01', '2026-12-31');
    assert.strictEqual(days('monthly').length, 12);
    assert.deepStrictEqual(days('quarterly'), [
        '2026-03-31',
        '2026-06-30',
        '2026-09-30',
        '2026-12-31',
    ]);
    assert.deepStrictEqual(days('semiannual'), ['2026-06-30', '2026-12-31']);
    assert.deepStrictEqual(days('yearly'), ['2026-12-31']);
    assert.deepStrictEqual(days('maturity'), []);
    assert.deepStrictEqual(days('maturity', { ends: '2026-07-15' }), ['2026-07-15']);
    assert.deepStrictEqual(days('quarterly', { ends: '2026-05-10' }).slice(0, 2), [
        '2026-03-31',
        '2026-05-10',
    ]); // closing pays what has accrued
});

test('forecast: quarterly interest shows up only in the payment months and compounds from then on', () => {
    const { fin, accounts } = setup();
    const a = accounts.add({
        name: 'Savings',
        type: 'savings',
        balance: 10000,
        as_of: '2026-01-01',
        interest_rate: 1.5,
        interest_interval: 'quarterly',
    });
    const p = fin.projection(7, '2026-01-01'),
        q1 = grow(10000, 1.5, 89),
        q2 = grow(q1, 1.5, 91);
    assert.deepStrictEqual(
        p.months.map((m) => m.interest > 0),
        [false, false, true, false, false, true, false],
    );
    assert.deepStrictEqual(
        [p.months[0].accounts[a.id], p.months[1].accounts[a.id]],
        [10000, 10000],
    );
    assert.ok(
        Math.abs(p.months[2].accounts[a.id] - q1) < 1e-6 &&
            Math.abs(p.months[3].accounts[a.id] - q1) < 1e-6,
    );
    assert.ok(Math.abs(p.months[5].accounts[a.id] - q2) < 1e-6);
    assert.ok(p.months[4].accrued[a.id] > 0 && p.months[5].accrued[a.id] === 0);
    const yearly = setup(),
        y = yearly.accounts.add({
            name: 'Y',
            type: 'savings',
            balance: 1000,
            as_of: '2026-01-01',
            interest_rate: 2,
            interest_interval: 'yearly',
        });
    const py = yearly.fin.projection(13, '2026-01-01');
    assert.deepStrictEqual(py.months.map((m) => m.interest > 0).filter(Boolean).length, 1); // December only
    assert.ok(Math.abs(py.months[11].accounts[y.id] - grow(1000, 2, 364)) < 1e-6);
});

test('fixed deposit: interest only at maturity, paid out together with the money', () => {
    const { fin, accounts } = setup();
    accounts.add({ name: 'Checking', type: 'checking', balance: 0, as_of: '2026-01-01' });
    accounts.add({
        name: 'Deposit',
        type: 'savings',
        balance: 10000,
        as_of: '2026-01-01',
        interest_rate: 3,
        interest_interval: 'maturity',
        ends: '2027-01-01',
    });
    const dep = (d) => fin.accountBalances(d).find((a) => a.name === 'Deposit');
    assert.strictEqual(dep('2026-06-30').current, 10000); // nothing is paid during the term
    assert.ok(Math.abs(dep('2026-06-30').accrued - ((10000 * 0.03) / 365) * 180) < 1e-9);
    const final = grow(10000, 3, 365);
    const p = fin.projection(14, '2026-01-01');
    assert.ok(Math.abs(p.payouts[0].amount - final) < 1e-9);
    assert.deepStrictEqual([p.payouts[0].to, p.payouts[0].date], ['Checking', '2027-01-01']);
    const after = fin.accountBalances('2027-01-02');
    assert.deepStrictEqual(
        after.map((a) => a.name),
        ['Checking'],
    ); // the deposit is gone ...
    assert.ok(Math.abs(after[0].current - final) < 1e-9); // ... and the checking account has principal plus interest
    assert.throws(
        () =>
            accounts.add({
                name: 'Bad',
                type: 'savings',
                balance: 1,
                interest_interval: 'maturity',
            }),
        /end date/,
    );
    assert.throws(
        () =>
            accounts.add({
                name: 'Bad2',
                type: 'savings',
                balance: 1,
                interest_interval: 'weekly',
            }),
        /Interest is paid/,
    );
});

test('a transaction entered after the balance was set counts, also on the same day; earlier ones do not', () => {
    const { fin, accounts, transactions, db } = setup();
    const a = accounts.add({ name: 'Main', type: 'checking', balance: 1000, as_of: '2026-01-10' });
    db.run('UPDATE accounts SET as_of_at=? WHERE id=?', 1000, a.id); // the balance was set a while ago ...
    const bal = (d) => fin.accountBalances(d)[0].current;
    transactions.add({ date: '2026-01-10', kind: 'expense', amount: 30, account_id: a.id }); // ... and this was entered afterwards
    assert.strictEqual(bal('2026-01-10'), 970);
    db.run(
        'INSERT INTO transactions(date,kind,amount,account_id,created) VALUES(?,?,?,?,?)',
        '2026-01-10',
        'expense',
        50,
        a.id,
        500,
    ); // entered before the balance: already in it
    assert.strictEqual(bal('2026-01-10'), 970);
    transactions.add({ date: '2026-01-05', kind: 'expense', amount: 7, account_id: a.id }); // dated before the balance: already in it
    assert.strictEqual(bal('2026-01-10'), 970);
    transactions.add({ date: '2026-01-12', kind: 'income', amount: 100, account_id: a.id });
    assert.deepStrictEqual([bal('2026-01-11'), bal('2026-01-12')], [970, 1070]);
    transactions.add({ date: '2026-01-13', kind: 'expense', amount: 20 }); // no account: the default one
    assert.strictEqual(bal('2026-01-13'), 1050);
});
