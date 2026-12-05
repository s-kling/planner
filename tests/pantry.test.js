const test = require('node:test');
const assert = require('node:assert');
const { ConsumptionPredictor } = require('../src/services/pantry');
const { makePantry, unitId } = require('./helpers');

function setup() {
    const ctx = makePantry();
    ctx.beans = ctx.pantry.addItem({ name: 'Beans', dimension: 'mass', priority: 8 });
    ctx.tofu = ctx.pantry.addItem({ name: 'Tofu', dimension: 'mass', priority: 6 });
    ctx.g = unitId(ctx.db, 'g');
    ctx.kg = unitId(ctx.db, 'kg');
    return ctx;
}

test('recency-weighted average favours newer values', () => {
    assert.strictEqual(ConsumptionPredictor.weightedAverage([10, 4], 0.5), 8);
    assert.strictEqual(ConsumptionPredictor.weightedAverage([]), null);
});

test('purchase creates stock and price; consumption reduces it (spec example)', () => {
    const { pantry, beans, tofu, g } = setup();
    pantry.purchase({
        date: '2026-01-01',
        item_id: beans.id,
        quantity: 500,
        unit_id: g,
        total_price: 2,
    });
    pantry.purchase({
        date: '2026-01-01',
        item_id: tofu.id,
        quantity: 250,
        unit_id: g,
        total_price: 1,
    });
    assert.strictEqual(pantry.latestPrice(beans.id) * 1000, 4);
    pantry.consume({ date: '2026-01-01', item_id: tofu.id, quantity: 125, unit_id: g });
    assert.strictEqual(pantry.stock(tofu.id), 125);
    assert.throws(
        () => pantry.consume({ item_id: tofu.id, quantity: 1000, unit_id: g }),
        /Not enough/,
    );
});

test('price history is kept and latest price wins', () => {
    const { pantry, beans, kg, g } = setup();
    pantry.purchase({
        date: '2026-01-01',
        item_id: beans.id,
        quantity: 1,
        unit_id: kg,
        total_price: 4,
    });
    pantry.purchase({
        date: '2026-02-01',
        item_id: beans.id,
        quantity: 500,
        unit_id: g,
        total_price: 2.5,
    });
    assert.strictEqual(pantry.priceHistory().find((p) => p.name === 'Beans').history.length, 2);
    assert.strictEqual(pantry.latestPrice(beans.id) * 1000, 5);
});

test('units must match item dimension; new units can be added', () => {
    const { pantry, beans, db } = setup();
    assert.throws(
        () =>
            pantry.purchase({
                item_id: beans.id,
                quantity: 1,
                unit_id: unitId(db, 'l'),
                total_price: 1,
            }),
        /mass/,
    );
    pantry.addUnit({ name: 'oz', dimension: 'mass', factor: 28.35 });
    assert.ok(pantry.units().some((u) => u.name === 'oz'));
});

test('consume-by is predicted from history (tofu finished in 6 days)', () => {
    const { pantry, tofu, g } = setup();
    pantry.purchase({
        date: '2026-01-01',
        item_id: tofu.id,
        quantity: 500,
        unit_id: g,
        total_price: 2,
    });
    pantry.consume({ date: '2026-01-07', item_id: tofu.id, quantity: 500, unit_id: g });
    const r = pantry.purchase({
        date: '2026-01-07',
        item_id: tofu.id,
        quantity: 500,
        unit_id: g,
        total_price: 2,
    });
    assert.strictEqual(r.consume_by, '2026-01-13');
    const s = pantry.purchase({
        date: '2026-01-07',
        item_id: tofu.id,
        quantity: 500,
        unit_id: g,
        total_price: 2,
        storage: true,
    });
    assert.strictEqual(s.consume_by, null);
});

test('FIFO consumption and stock correction', () => {
    const { pantry, beans, g, db } = setup();
    pantry.purchase({
        date: '2026-01-01',
        item_id: beans.id,
        quantity: 100,
        unit_id: g,
        total_price: 1,
    });
    pantry.purchase({
        date: '2026-01-02',
        item_id: beans.id,
        quantity: 100,
        unit_id: g,
        total_price: 1,
    });
    pantry.consume({ date: '2026-01-03', item_id: beans.id, quantity: 150, unit_id: g });
    assert.deepStrictEqual(
        db.all('SELECT qty_left FROM batches ORDER BY id').map((b) => b.qty_left),
        [0, 50],
    );
    pantry.setStock({ item_id: beans.id, quantity: 80, unit_id: g });
    assert.strictEqual(pantry.stock(beans.id), 80);
});

test('empty items are flagged and suggestions are trimmed to budget by priority', () => {
    const { pantry, beans, tofu, g } = setup();
    pantry.purchase({
        date: '2026-01-01',
        item_id: beans.id,
        quantity: 700,
        unit_id: g,
        total_price: 3.5,
    });
    pantry.purchase({
        date: '2026-01-01',
        item_id: tofu.id,
        quantity: 700,
        unit_id: g,
        total_price: 3.5,
    });
    pantry.consume({ date: '2026-01-08', item_id: beans.id, quantity: 700, unit_id: g }); // 100 g/day
    pantry.consume({ date: '2026-01-08', item_id: tofu.id, quantity: 700, unit_id: g });
    const flagged = pantry
        .overview('2026-01-08')
        .filter((o) => o.flagged)
        .map((o) => o.name);
    assert.deepStrictEqual(flagged, ['Beans', 'Tofu']);
    const full = pantry.suggest(null, '2026-01-08');
    assert.strictEqual(Math.round(full.total * 100), 700); // 2 x 700 g at 0.005/g
    const tight = pantry.suggest(4, '2026-01-08'); // essentials (300 g each) first, then Beans (higher priority) topped up
    assert.deepStrictEqual(
        tight.items.map((i) => [i.name, i.quantity, i.partial]),
        [
            ['Beans', 500, true],
            ['Tofu', 300, true],
        ],
    );
    assert.ok(tight.withinBudget && tight.total <= 4 + 1e-9);
    const none = pantry.suggest(0, '2026-01-08');
    assert.deepStrictEqual(
        none.trimmed.map((i) => i.name),
        ['Beans', 'Tofu'],
    );
});
