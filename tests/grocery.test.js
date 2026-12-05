const test = require('node:test');
const assert = require('node:assert');
const { GroceryStats } = require('../src/services/grocery');
const { ReceiptService } = require('../src/services/receipts');
const { createApp } = require('../src/app');
const { Db } = require('../src/db');
const { makePantry, unitId } = require('./helpers');

const row = (date, store, price, item_id = 1) => ({ date, store, price, item_id });

test('price index only follows same-item, same-store changes', () => {
    const s = GroceryStats.chainIndex([
        row('2026-01-05', 'Lidl', 1),
        row('2026-02-05', 'Lidl', 1.1),
        row('2026-03-05', 'Lidl', 1.21),
    ]);
    assert.deepStrictEqual(
        s.map((p) => +p.value.toFixed(6)),
        [100, 110, 121],
    );
    const switched = GroceryStats.chainIndex([
        row('2026-01-05', 'Lidl', 1),
        row('2026-02-05', 'Aldi', 2),
    ]); // dearer store is not inflation
    assert.deepStrictEqual(
        switched.map((p) => p.value),
        [100, 100],
    );
    const mixed = GroceryStats.chainIndex([
        row('2026-01-05', 'Lidl', 1),
        row('2026-01-05', 'Lidl', 4, 2),
        row('2026-02-05', 'Lidl', 1.1),
        row('2026-02-05', 'Lidl', 4, 2),
    ]);
    assert.ok(Math.abs(mixed[1].value - 100 * Math.sqrt(1.1)) < 1e-9); // geometric mean of +10 % and 0 %
});

test('annual inflation needs three months; last 12 months needs a year', () => {
    assert.strictEqual(
        GroceryStats.annual([
            { month: '2026-01', value: 100 },
            { month: '2026-02', value: 101 },
        ]),
        null,
    );
    assert.ok(
        Math.abs(
            GroceryStats.annual([
                { month: '2026-01', value: 100 },
                { month: '2027-01', value: 110 },
            ]) - 10,
        ) < 1e-9,
    );
    assert.ok(
        Math.abs(
            GroceryStats.annual([
                { month: '2026-01', value: 100 },
                { month: '2026-07', value: 110.0 },
            ]) - 21,
        ) < 1e-9,
    ); // 10 % in half a year
    assert.strictEqual(
        GroceryStats.last12([
            { month: '2026-01', value: 100 },
            { month: '2026-06', value: 105 },
        ]),
        null,
    );
    assert.ok(
        Math.abs(
            GroceryStats.last12([
                { month: '2026-01', value: 100 },
                { month: '2026-06', value: 105 },
                { month: '2027-02', value: 120 },
            ]) - 20,
        ) < 1e-9,
    );
});

function shops(tripCost) {
    const ctx = makePantry(),
        receipts = new ReceiptService(ctx.db, ctx.pantry),
        kg = unitId(ctx.db, 'kg');
    ctx.settings.set({ trip_cost: tripCost });
    const buy = (date, store, rice, tofu) =>
        receipts.add({
            date,
            store,
            lines: [
                { name: 'Rice', quantity: 1, unit_id: kg, price: rice },
                { name: 'Tofu', quantity: 1, unit_id: kg, price: tofu },
            ],
        });
    buy('2026-01-05', 'Lidl', 2, 7);
    buy('2026-01-12', 'Lidl', 2, 7);
    buy('2026-01-14', 'Aldi', 3, 4);
    const id = (n) => ctx.db.get('SELECT id FROM items WHERE name=?', n).id;
    return {
        ...ctx,
        receipts,
        stats: new GroceryStats(ctx.db, ctx.settings),
        buy,
        wanted: [
            { item_id: id('Rice'), name: 'Rice', quantity: 2000 },
            { item_id: id('Tofu'), name: 'Tofu', quantity: 1000 },
        ],
    };
}

test('store comparison: how much dearer than the cheapest store for the same items', () => {
    const { stats } = shops(3),
        s = stats.stats();
    const by = Object.fromEntries(s.stores.map((x) => [x.store, x]));
    assert.ok(by.Lidl.visits === 2 && by.Aldi.visits === 1);
    assert.ok(Math.abs(by.Lidl.level - ((2 / 2 + 7 / 4) / 2 - 1) * 100) < 1e-9); // rice: best, tofu: 75 % dearer -> +37.5 %
    assert.ok(Math.abs(by.Aldi.level - ((3 / 2 + 4 / 4) / 2 - 1) * 100) < 1e-9); // rice 50 % dearer, tofu best -> +25 %
    assert.strictEqual(s.receipts, 3);
    const tofu = stats.item(s.items.find((i) => i.name === 'Tofu').id);
    assert.deepStrictEqual(
        tofu.stores.map((x) => [x.store, x.best]),
        [
            ['Aldi', true],
            ['Lidl', false],
        ],
    );
});

test('trip recommendation: one store when an extra trip costs more than it saves, two when it pays', () => {
    const dear = shops(5),
        cheap = shops(1);
    const a = dear.stats.recommend(dear.wanted),
        b = cheap.stats.recommend(cheap.wanted);
    assert.deepStrictEqual(
        a.plans.map((p) => [p.trips, +p.total.toFixed(2)]),
        [
            [1, 10],
            [2, 8],
        ],
    ); // Aldi alone 10; Rice at Lidl + Tofu at Aldi 8
    assert.strictEqual(a.plans[a.recommended].trips, 1);
    assert.strictEqual(a.plans[0].stores[0].store, 'Aldi');
    assert.strictEqual(b.plans[b.recommended].trips, 2);
    assert.deepStrictEqual(
        b.plans[1].stores.map((s) => [s.store, s.items.map((i) => i.name)]).sort(),
        [
            ['Aldi', ['Tofu']],
            ['Lidl', ['Rice']],
        ],
    );
    assert.strictEqual(b.usual.store, 'Lidl');
    assert.strictEqual(+b.saving.toFixed(2), 3); // usual store 11 -> 8
});

test('prices a store was never seen with are estimated pessimistically, and unknown items are listed', () => {
    const { stats, receipts, db, wanted, buy } = shops(0);
    const kg = unitId(db, 'kg');
    receipts.add({
        date: '2026-01-20',
        store: 'Lidl',
        lines: [{ name: 'Oats', quantity: 1, unit_id: kg, price: 2 }],
    });
    const oats = db.get("SELECT id FROM items WHERE name='Oats'").id;
    const r = stats.recommend([
        ...wanted,
        { item_id: oats, name: 'Oats', quantity: 500 },
        { item_id: 999, name: 'Mystery', quantity: 1 },
    ]);
    assert.ok(r.unpriced.includes('Mystery'));
    const all = r.plans.at(-1).stores.flatMap((s) => s.items);
    assert.strictEqual(all.find((i) => i.name === 'Oats').unit_price, 0.002); // per gram
    assert.strictEqual(all.find((i) => i.name === 'Oats').dimension, 'mass');
    assert.deepStrictEqual(stats.recommend([]).plans, []);
    void buy;
});

test('usual week = last four weeks of purchases / 4', () => {
    const { stats } = shops(3),
        w = stats.usualWeek('2026-01-20');
    assert.deepStrictEqual(w.map((x) => [x.name, x.quantity]).sort(), [
        ['Rice', 750],
        ['Tofu', 750],
    ]); // 3 kg in four weeks
});

test('API: stats, item detail and recommendation', async () => {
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
        const kg = (await call('GET', '/units')).body.find((u) => u.name === 'kg').id;
        for (const [date, store, price] of [
            ['2026-01-05', 'Lidl', 2],
            ['2026-01-06', 'Aldi', 3],
        ])
            await call('POST', '/receipts', {
                date,
                store,
                lines: [{ name: 'Rice', quantity: 1, unit_id: kg, price }],
            });
        const stats = (await call('GET', '/grocery/stats')).body;
        assert.deepStrictEqual(
            [stats.receipts, stats.stores.length, stats.items[0].name],
            [2, 2, 'Rice'],
        );
        assert.strictEqual(
            (await call('GET', `/grocery/items/${stats.items[0].id}`)).body.stores[0].store,
            'Lidl',
        );
        const rec = (await call('GET', '/grocery/recommendation?today=2026-01-10')).body;
        assert.strictEqual(rec.basis, 'your usual week');
        assert.strictEqual(rec.plans[rec.recommended].stores[0].store, 'Lidl');
    } finally {
        server.close();
    }
});
