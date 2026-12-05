const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { SettingsService } = require('../src/services/settings');
const { PantryService } = require('../src/services/pantry');
const { ReceiptService } = require('../src/services/receipts');
const { GroceryStats } = require('../src/services/grocery');
const { FinanceService } = require('../src/services/finance');
const {
    AccountService,
    FlowService,
    TransactionService,
    SavingsGoalService,
} = require('../src/services/ledger');
const { createApp } = require('../src/app');

function setup() {
    const db = new Db(),
        settings = new SettingsService(db),
        pantry = new PantryService(db, settings);
    const ledger = {
        accounts: new AccountService(db),
        flows: new FlowService(db),
        transactions: new TransactionService(db),
        goals: new SavingsGoalService(db),
    };
    const g = db.get("SELECT id FROM units WHERE name='g'").id;
    return {
        db,
        settings,
        pantry,
        g,
        ...ledger,
        receipts: new ReceiptService(db, pantry),
        fin: new FinanceService(db, settings, ledger),
        stats: new GroceryStats(db, settings),
    };
}
const main = (s) =>
    s.accounts.add({ name: 'Main', type: 'checking', balance: 1000, as_of: '2026-01-01' });
const card = (s) =>
    s.accounts.add({ name: 'Card', type: 'checking', balance: 500, as_of: '2026-01-01' });

test('a receipt takes its money from the chosen account, from the default account otherwise', () => {
    const s = setup();
    main(s);
    const c = card(s);
    const r = s.receipts.add({
        date: '2026-01-05',
        store: 'Lidl',
        account_id: c.id,
        disc_type: 'amount',
        disc_value: 1,
        lines: [{ name: 'Tofu', quantity: 250, unit_id: s.g, price: 4 }],
    });
    s.receipts.add({
        date: '2026-01-06',
        store: 'Aldi',
        lines: [{ name: 'Rice', quantity: 500, unit_id: s.g, price: 2 }],
    });
    assert.strictEqual(r.account_id, c.id);
    const bal = Object.fromEntries(
        s.fin.accountBalances('2026-01-10').map((a) => [a.name, a.current]),
    );
    assert.deepStrictEqual(bal, { Main: 998, Card: 497 }); // 4 - 1 discount from the card, 2 from the default account
    assert.throws(
        () =>
            s.receipts.add({
                date: '2026-01-07',
                store: 'X',
                account_id: 999,
                lines: [{ name: 'a', quantity: 1, unit_id: s.g, price: 1 }],
            }),
        /Unknown account/,
    );
    assert.throws(() => s.accounts.remove(c.id), /used by/);
    s.receipts.update(r.id, {
        date: '2026-01-05',
        store: 'Lidl',
        lines: [{ name: 'Tofu', quantity: 250, unit_id: s.g, price: 4 }],
    }); // paid from the default account after all
    assert.deepStrictEqual(
        s.fin.accountBalances('2026-01-10').map((a) => a.current),
        [994, 500],
    );
});

test('a receipt entered after the balance was set counts even on the same day', () => {
    const s = setup();
    const a = s.accounts.add({ name: 'Main', type: 'checking', balance: 100, as_of: '2026-01-10' });
    s.db.run('UPDATE accounts SET as_of_at=? WHERE id=?', 1000, a.id);
    s.receipts.add({
        date: '2026-01-10',
        store: 'Lidl',
        lines: [{ name: 'Tofu', quantity: 250, unit_id: s.g, price: 4 }],
    });
    assert.strictEqual(s.fin.accountBalances('2026-01-10')[0].current, 96);
});

test('one-time purchases only cost money: no item, stock, price history or shopping list entry', () => {
    const s = setup();
    main(s);
    const r = s.receipts.add({
        date: '2026-01-05',
        store: 'Hardware',
        lines: [
            { name: 'Drill', price: 50, one_time: true },
            { name: 'Tofu', quantity: 250, unit_id: s.g, price: 1 },
        ],
    });
    assert.deepStrictEqual(
        s.db.all('SELECT name FROM items').map((i) => i.name),
        ['Tofu'],
    );
    assert.deepStrictEqual(
        s.pantry.overview('2026-01-06').map((i) => i.name),
        ['Tofu'],
    );
    assert.deepStrictEqual(
        r.lines.map((l) => [l.name, l.one_time, l.net]),
        [
            ['Drill', true, 50],
            ['Tofu', false, 1],
        ],
    );
    assert.strictEqual(r.total, 51);
    assert.strictEqual(s.fin.accountBalances('2026-01-10')[0].current, 949); // the money was spent
    const t = s.fin.monthTotals('2026-01');
    assert.deepStrictEqual(
        [t.categories['One-time purchases'], t.categories.Groceries, t.shopping],
        [50, 1, 1],
    ); // not counted as groceries
    assert.deepStrictEqual(
        s.stats.stats().items.map((i) => i.name),
        ['Tofu'],
    ); // no price statistics for it
    assert.ok(s.fin.monthlyShopping('2026-01-20') < 1);
    // turn the drill into a normal item, and back
    const edited = s.receipts.update(r.id, {
        date: '2026-01-05',
        store: 'Hardware',
        lines: [
            {
                name: 'Drill',
                quantity: 1,
                unit_id: s.db.get("SELECT id FROM units WHERE name='piece'").id,
                price: 50,
            },
            { name: 'Tofu', quantity: 250, unit_id: s.g, price: 1 },
        ],
    });
    assert.ok(
        edited.lines.every((l) => !l.one_time) &&
            s.db.get("SELECT 1 x FROM items WHERE name='Drill'"),
    );
    s.receipts.update(r.id, {
        date: '2026-01-05',
        store: 'Hardware',
        lines: [{ name: 'Drill', price: 50, one_time: true }],
    });
    assert.strictEqual(s.pantry.stock(s.db.get("SELECT id FROM items WHERE name='Drill'").id), 0); // its stock went away with the line
    s.receipts.remove(r.id);
    assert.strictEqual(s.db.get('SELECT COUNT(*) n FROM purchases').n, 0);
});

test('a receipt with only one-time purchases does not appear in store price statistics', () => {
    const s = setup();
    s.receipts.add({
        date: '2026-01-05',
        store: 'IKEA',
        lines: [{ name: 'Lamp', price: 20, one_time: true }],
    });
    s.receipts.add({
        date: '2026-01-06',
        store: 'Lidl',
        lines: [{ name: 'Tofu', quantity: 250, unit_id: s.g, price: 1 }],
    });
    assert.deepStrictEqual(
        s.stats.stats().stores.map((x) => x.store),
        ['Lidl'],
    );
});

test('the ledger of an account lists everything with the running balance, and receipts as one line each', () => {
    const s = setup();
    const m = main(s),
        sv = s.accounts.add({ name: 'Savings', type: 'savings', balance: 0, as_of: '2026-01-01' });
    s.flows.add({
        name: 'Rent',
        kind: 'expense',
        amount: 400,
        period: 'monthly',
        start: '2026-01-05',
        account_id: m.id,
        category: 'Housing',
    });
    s.transactions.add({
        date: '2026-01-07',
        kind: 'expense',
        amount: 20,
        account_id: m.id,
        category: 'Gift',
    });
    s.transactions.add({
        date: '2026-01-08',
        kind: 'transfer',
        amount: 100,
        account_id: m.id,
        to_account_id: sv.id,
    });
    s.receipts.add({
        date: '2026-01-09',
        store: 'Lidl',
        account_id: m.id,
        disc_type: 'amount',
        disc_value: 1,
        lines: [
            { name: 'Tofu', quantity: 250, unit_id: s.g, price: 3 },
            { name: 'Rice', quantity: 500, unit_id: s.g, price: 2 },
        ],
    });
    s.db.run("INSERT INTO events(title,date,cost) VALUES('Dentist','2026-01-10',15)");
    const l = s.fin.ledger(m.id, '2026-01-20'),
        chrono = [...l.entries].reverse();
    assert.deepStrictEqual(
        chrono.map((e) => [e.date, e.source]),
        [
            ['2026-01-01', 'balance'],
            ['2026-01-05', 'planned'],
            ['2026-01-07', 'transaction'],
            ['2026-01-08', 'transaction'],
            ['2026-01-09', 'receipt'],
            ['2026-01-10', 'event'],
        ],
    );
    assert.deepStrictEqual(
        chrono.map((e) => e.balance),
        [1000, 600, 580, 480, 476, 461],
    );
    assert.strictEqual(chrono[3].label, 'Transfer to Savings');
    const rc = chrono[4];
    assert.deepStrictEqual(
        [rc.label, rc.amount, rc.detail.map((d) => d.name)],
        ['Lidl', -4, ['Tofu', 'Rice']],
    ); // 3 + 2 - 1 discount, one line
    assert.strictEqual(l.entries[0].balance, s.fin.accountBalances('2026-01-20')[0].current); // same numbers as everywhere else
    const sl = s.fin.ledger(sv.id, '2026-01-20');
    assert.deepStrictEqual(
        sl.entries.map((e) => [e.label, e.balance]),
        [
            ['Transfer from Main', 100],
            ['Balance set', 0],
        ],
    );
    const recent = s.fin.ledger(m.id, '2026-01-20', { days: 10 }); // from 10 January on
    assert.deepStrictEqual(
        [recent.entries.length, recent.entries[0].source, recent.opening],
        [1, 'event', 476],
    );
    assert.throws(() => s.fin.ledger(999), /Unknown account/);
});

test('the ledger shows interest payments and balance corrections', () => {
    const s = setup();
    const a = s.accounts.add({
        name: 'Savings',
        type: 'savings',
        balance: 1000,
        as_of: '2026-01-01',
        interest_rate: 12,
        interest_interval: 'monthly',
    });
    let l = s.fin.ledger(a.id, '2026-03-31');
    assert.deepStrictEqual(
        l.entries
            .filter((e) => e.source === 'interest')
            .map((e) => e.date)
            .reverse(),
        ['2026-01-31', '2026-02-28', '2026-03-31'],
    );
    assert.ok(
        Math.abs(l.entries[0].balance - s.fin.accountBalances('2026-03-31')[0].current) < 1e-9,
    );
    s.accounts.update(a.id, { balance: 1100, as_of: '2026-02-10' }); // the bank says something else
    l = s.fin.ledger(a.id, '2026-03-31');
    const fix = l.entries.find((e) => e.label === 'Balance corrected');
    assert.ok(fix && fix.date === '2026-02-10' && fix.balance === 1100 && fix.amount > 0);
    assert.ok(
        Math.abs(l.entries[0].balance - s.fin.accountBalances('2026-03-31')[0].current) < 1e-9,
    );
});

test('databases from before these features are upgraded', () => {
    const db = new Db();
    db.sql.exec(
        'DROP TABLE purchases; CREATE TABLE purchases(id INTEGER PRIMARY KEY, date TEXT NOT NULL, item_id INTEGER NOT NULL, quantity REAL NOT NULL, total_price REAL NOT NULL, storage INTEGER NOT NULL DEFAULT 0, consume_by TEXT, receipt_id INTEGER, gross REAL, disc_type TEXT, disc_value REAL);',
    );
    db.run("INSERT INTO items(name,dimension,priority) VALUES('Rice','mass',5)");
    db.run("INSERT INTO purchases(date,item_id,quantity,total_price) VALUES('2026-01-02',1,500,1)");
    db.sql.exec(
        'ALTER TABLE accounts DROP COLUMN interest_interval; ALTER TABLE accounts DROP COLUMN as_of_at; ALTER TABLE transactions DROP COLUMN created; ALTER TABLE receipts DROP COLUMN account_id;',
    );
    db.run("INSERT INTO accounts(name,type,balance,as_of) VALUES('Old','checking',5,'2026-01-01')");
    db.migrateReceipts();
    db.migrateLedger();
    db.migrateLedger();
    assert.strictEqual(db.get('SELECT interest_interval i FROM accounts').i, 'monthly');
    assert.deepStrictEqual(
        db
            .all('SELECT item_id, total_price, one_time FROM purchases')
            .map((p) => [p.item_id, p.total_price, p.one_time]),
        [[1, 1, 0]],
    );
    db.run(
        "INSERT INTO purchases(date,item_id,quantity,total_price,one_time,name) VALUES('2026-01-03',NULL,1,5,1,'Lamp')",
    ); // item_id may be empty now
    assert.strictEqual(db.get('SELECT COUNT(*) n FROM purchases').n, 2);
});

test('API: ledger, paying account and one-time purchases', async () => {
    const server = createApp(new Db()).listen(0);
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const call = async (m, u, b) => {
        const r = await fetch(base + u, {
            method: m,
            headers: { 'Content-Type': 'application/json' },
            body: b && JSON.stringify(b),
        });
        return { status: r.status, body: await r.json() };
    };
    try {
        const main = (
            await call('POST', '/accounts', {
                name: 'Main',
                type: 'checking',
                balance: 100,
                interest_interval: 'quarterly',
                interest_rate: 2,
            })
        ).body;
        const card = (
            await call('POST', '/accounts', { name: 'Card', type: 'checking', balance: 50 })
        ).body;
        assert.strictEqual(main.interest_interval, 'quarterly');
        await new Promise((r) => setTimeout(r, 10));
        const today = new Date().toISOString().slice(0, 10),
            g = (await call('GET', '/units')).body.find((u) => u.name === 'g').id;
        await call('POST', '/transactions', {
            date: today,
            kind: 'expense',
            amount: 25,
            account_id: main.id,
            category: 'Food',
        });
        assert.strictEqual(
            (await call('GET', '/accounts')).body.find((a) => a.id === main.id).current,
            75,
        ); // a transaction dated today counts at once
        const rc = await call('POST', '/receipts', {
            date: today,
            store: 'Lidl',
            account_id: card.id,
            lines: [
                { name: 'Lamp', price: 10, one_time: true },
                { name: 'Tofu', quantity: 250, unit_id: g, price: 5 },
            ],
        });
        assert.strictEqual(rc.status, 200);
        assert.strictEqual(
            (await call('GET', '/accounts')).body.find((a) => a.id === card.id).current,
            35,
        );
        assert.strictEqual((await call('GET', '/pantry')).body.length, 1);
        const led = (await call('GET', `/accounts/${card.id}/ledger`)).body;
        assert.deepStrictEqual(
            led.entries.map((e) => [e.source, e.amount]),
            [
                ['receipt', -15],
                ['balance', 0],
            ],
        );
        assert.strictEqual(
            (
                await call('POST', '/accounts', {
                    name: 'Bad',
                    type: 'checking',
                    balance: 1,
                    interest_interval: 'daily',
                })
            ).status,
            400,
        );
    } finally {
        server.close();
    }
});
