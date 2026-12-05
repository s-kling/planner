const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { ReceiptCalc } = require('../src/services/receipt');
const { ReceiptService } = require('../src/services/receipts');
const { createApp } = require('../src/app');
const { makePantry, unitId } = require('./helpers');

function setup() {
    const ctx = makePantry();
    return {
        ...ctx,
        receipts: new ReceiptService(ctx.db, ctx.pantry),
        g: unitId(ctx.db, 'g'),
        kg: unitId(ctx.db, 'kg'),
        l: unitId(ctx.db, 'l'),
        piece: unitId(ctx.db, 'piece'),
    };
}

test('receipt arithmetic: line discounts, receipt discount shared over the lines, cents add up', () => {
    const c = ReceiptCalc.compute(
        [
            { price: 10, disc_type: 'percent', disc_value: 10 },
            { price: 5, disc_type: 'amount', disc_value: 1 },
        ],
        { disc_type: 'percent', disc_value: 10 },
    );
    assert.deepStrictEqual(
        c.lines.map((l) => l.net),
        [9, 4],
    ); // the receipt discount does not touch the items
    assert.ok(c.lines.every((l) => l.net === l.gross - l.lineDiscount));
    assert.deepStrictEqual(
        [c.gross, c.lineDiscounts, c.receiptDiscount, c.total],
        [15, 2, 1.3, 11.7],
    );
    const odd = ReceiptCalc.compute([{ price: 1 }, { price: 1 }, { price: 1 }], {
        disc_type: 'amount',
        disc_value: 0.01,
    });
    assert.strictEqual(odd.total, 2.99);
    assert.deepStrictEqual(
        odd.lines.map((l) => l.net),
        [1, 1, 1],
    );
    assert.strictEqual(
        ReceiptCalc.compute([{ price: 2, disc_type: 'amount', disc_value: 5 }]).total,
        0,
    ); // never below zero
    assert.throws(
        () => ReceiptCalc.compute([{ price: 1, disc_type: 'percent', disc_value: 120 }]),
        /100/,
    );
    assert.throws(
        () => ReceiptCalc.compute([{ price: 1, disc_type: 'cash', disc_value: 1 }]),
        /amount or a percentage/,
    );
    assert.throws(() => ReceiptCalc.compute([{ price: '' }]), /price/);
});

test('a receipt needs a store; items are created from what is typed; prices are what was really paid', () => {
    const { receipts, pantry, db, g } = setup();
    assert.throws(
        () =>
            receipts.add({
                date: '2026-01-05',
                store: '  ',
                lines: [{ name: 'Tofu', quantity: 250, unit_id: g, price: 1 }],
            }),
        /store name/,
    );
    assert.throws(
        () => receipts.add({ date: '2026-01-05', store: 'Lidl', lines: [] }),
        /at least one item/,
    );
    const r = receipts.add({
        date: '2026-01-05',
        store: 'Lidl',
        lines: [
            {
                name: 'Tofu',
                quantity: 250,
                unit_id: g,
                price: 1,
                disc_type: 'percent',
                disc_value: 20,
            },
            { name: 'Beans', quantity: 500, unit_id: g, price: 2 },
        ],
    });
    assert.deepStrictEqual([r.gross, r.total, r.discount], [3, 2.8, 0.2]);
    assert.deepStrictEqual(
        db.all('SELECT name, dimension FROM items ORDER BY name').map((i) => [i.name, i.dimension]),
        [
            ['Beans', 'mass'],
            ['Tofu', 'mass'],
        ],
    );
    const tofu = db.get("SELECT id FROM items WHERE name='Tofu'").id;
    assert.strictEqual(pantry.stock(tofu), 250);
    assert.ok(Math.abs(pantry.latestPrice(tofu) * 1000 - 3.2) < 1e-9); // 0.80 for 250 g = 3.20 per kg
});

test('store names are matched case-insensitively; known items are reused', () => {
    const { receipts, db, g, kg } = setup();
    receipts.add({
        date: '2026-01-05',
        store: 'Lidl',
        lines: [{ name: 'Rice', quantity: 1, unit_id: kg, price: 2 }],
    });
    const second = receipts.add({
        date: '2026-01-12',
        store: ' lidl ',
        lines: [{ name: 'rice', quantity: 500, unit_id: g, price: 1.1 }],
    });
    assert.strictEqual(second.store, 'Lidl');
    assert.strictEqual(db.get('SELECT COUNT(*) n FROM items').n, 1);
    assert.deepStrictEqual(
        receipts.stores().map((s) => [s.store, s.visits]),
        [['Lidl', 2]],
    );
});

test('a receipt discount lowers the total, never the price of an item', () => {
    const { receipts, g } = setup();
    const r = receipts.add({
        date: '2026-01-05',
        store: 'Aldi',
        disc_type: 'amount',
        disc_value: 1,
        lines: [
            { name: 'Rice', quantity: 1000, unit_id: g, price: 3 },
            { name: 'Oats', quantity: 500, unit_id: g, price: 1 },
        ],
    });
    assert.deepStrictEqual(
        r.lines.map((l) => l.net),
        [3, 1],
    );
    assert.deepStrictEqual([r.total, r.discount, r.receipt_discount], [3, 1, 1]);
});

test('a wrong unit rolls the whole receipt back; editing and deleting rebuild stock and prices', () => {
    const { receipts, pantry, db, g, l } = setup();
    assert.throws(
        () =>
            receipts.add({
                date: '2026-01-05',
                store: 'Lidl',
                lines: [
                    { name: 'Milk', quantity: 1, unit_id: l, price: 1 },
                    { name: 'Milk', quantity: 5, unit_id: g, price: 1 },
                ],
            }),
        /volume/,
    );
    assert.strictEqual(
        db.get('SELECT COUNT(*) n FROM receipts').n + db.get('SELECT COUNT(*) n FROM items').n,
        0,
    );
    const r = receipts.add({
        date: '2026-01-05',
        store: 'Lidl',
        lines: [
            { name: 'Tofu', quantity: 500, unit_id: g, price: 2 },
            {
                name: 'Salt',
                quantity: 1,
                unit_id: db.get("SELECT id FROM units WHERE name='pack'").id,
                price: 1,
            },
        ],
    });
    const tofu = db.get("SELECT id FROM items WHERE name='Tofu'").id;
    receipts.update(r.id, {
        date: '2026-01-06',
        store: 'Aldi',
        lines: [{ name: 'Tofu', quantity: 250, unit_id: g, price: 1.5 }],
    });
    assert.strictEqual(pantry.stock(tofu), 250);
    assert.ok(Math.abs(pantry.latestPrice(tofu) * 1000 - 6) < 1e-9);
    assert.strictEqual(receipts.get(r.id).store, 'Aldi');
    assert.strictEqual(pantry.stock(db.get("SELECT id FROM items WHERE name='Salt'").id), 0); // line removed from the receipt
    receipts.remove(r.id);
    assert.strictEqual(pantry.stock(tofu), 0);
    assert.strictEqual(pantry.latestPrice(tofu), null);
    assert.strictEqual(db.get('SELECT COUNT(*) n FROM receipts').n, 0);
});

test('migration: purchases from before receipts become one receipt per day at an unknown store', () => {
    const { db } = setup();
    db.run("INSERT INTO items(name,dimension,priority) VALUES('Rice','mass',5)");
    db.run(
        "INSERT INTO purchases(date,item_id,quantity,total_price) VALUES('2026-01-02',1,500,1),('2026-01-02',1,500,1),('2026-01-09',1,500,1)",
    );
    db.migrateReceipts();
    assert.deepStrictEqual(
        db.all('SELECT date, store FROM receipts ORDER BY date').map((r) => [r.date, r.store]),
        [
            ['2026-01-02', 'Unknown store'],
            ['2026-01-09', 'Unknown store'],
        ],
    );
    assert.strictEqual(db.get('SELECT COUNT(*) n FROM purchases WHERE receipt_id IS NULL').n, 0);
    assert.strictEqual(db.get('SELECT gross FROM purchases LIMIT 1').gross, 1);
    db.migrateReceipts();
    assert.strictEqual(db.get('SELECT COUNT(*) n FROM receipts').n, 2);
});

test('API: receipts with discounts, stores, and the required store name', async () => {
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
        const g = (await call('GET', '/units')).body.find((u) => u.name === 'g').id;
        const lines = [{ name: 'Tofu', quantity: 250, unit_id: g, price: 1 }];
        assert.strictEqual(
            (await call('POST', '/receipts', { date: '2026-01-05', store: '', lines })).status,
            400,
        );
        const ok = await call('POST', '/receipts', {
            date: '2026-01-05',
            store: 'Lidl',
            disc_type: 'percent',
            disc_value: 50,
            lines,
        });
        assert.strictEqual(ok.body.total, 0.5);
        assert.strictEqual((await call('GET', '/receipts')).body.length, 1);
        assert.strictEqual((await call('GET', '/stores')).body[0].store, 'Lidl');
        assert.strictEqual((await call('GET', '/pantry')).body[0].stock, 250);
        assert.strictEqual((await call('DELETE', `/receipts/${ok.body.id}`)).status, 200);
    } finally {
        server.close();
    }
});

test('receipt discounts leave unit prices alone but still lower what was spent', () => {
    const { receipts, pantry, db, g } = setup();
    const r = receipts.add({
        date: '2026-01-05',
        store: 'Lidl',
        disc_type: 'percent',
        disc_value: 10,
        lines: [
            {
                name: 'Tofu',
                quantity: 250,
                unit_id: g,
                price: 1,
                disc_type: 'percent',
                disc_value: 20,
            },
            { name: 'Beans', quantity: 500, unit_id: g, price: 3 },
        ],
    });
    const tofu = db.get("SELECT id FROM items WHERE name='Tofu'").id,
        beans = db.get("SELECT id FROM items WHERE name='Beans'").id;
    assert.ok(Math.abs(pantry.latestPrice(tofu) * 1000 - 3.2) < 1e-9); // 0.80 for 250 g: only the item's own discount
    assert.ok(Math.abs(pantry.latestPrice(beans) * 1000 - 6) < 1e-9); // untouched by the 10 % off the receipt
    assert.deepStrictEqual(
        [r.gross, r.total, r.receipt_discount, r.discount],
        [4, 3.42, 0.38, 0.58],
    );
    const { FinanceService } = require('../src/services/finance');
    const {
        AccountService,
        FlowService,
        TransactionService,
        SavingsGoalService,
    } = require('../src/services/ledger');
    const fin = new FinanceService(db, pantry.settings, {
        accounts: new AccountService(db),
        flows: new FlowService(db),
        transactions: new TransactionService(db),
        goals: new SavingsGoalService(db),
    });
    assert.ok(Math.abs(fin.monthTotals('2026-01').shopping - 3.42) < 1e-9); // spending is what was really paid
    const { GroceryStats } = require('../src/services/grocery');
    assert.ok(Math.abs(new GroceryStats(db, pantry.settings).stats().spent - 3.42) < 1e-9);
});

test('repair: receipts saved when the receipt discount was shared over the items get their own prices back', () => {
    const { receipts, pantry, db, g } = setup();
    const r = receipts.add({
        date: '2026-01-05',
        store: 'Lidl',
        disc_type: 'amount',
        disc_value: 1,
        lines: [
            { name: 'Rice', quantity: 1000, unit_id: g, price: 3 },
            { name: 'Oats', quantity: 500, unit_id: g, price: 1 },
        ],
    });
    db.run('UPDATE purchases SET total_price=2.25 WHERE gross=3');
    db.run('UPDATE purchases SET total_price=0.75 WHERE gross=1'); // the old, shared way
    const rice = db.get("SELECT id FROM items WHERE name='Rice'").id;
    receipts.repair();
    assert.deepStrictEqual(
        receipts.get(r.id).lines.map((l) => l.net),
        [3, 1],
    );
    assert.strictEqual(receipts.get(r.id).total, 3);
    assert.ok(Math.abs(pantry.latestPrice(rice) * 1000 - 3) < 1e-9);
    receipts.repair();
    assert.strictEqual(receipts.get(r.id).total, 3); // running it again changes nothing
});
