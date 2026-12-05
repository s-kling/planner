const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { GoalService, EventService } = require('../src/services/goals');
const { createApp } = require('../src/app');
const { makePantry, unitId } = require('./helpers');

test("goals can be edited; own deadline is allowed, another goal's is not", () => {
    const g = new GoalService(new Db());
    const a = g.add(
        { name: 'A', type: 'quantitative', priority: 3, deadline: '2026-06-01', target: 10 },
        '2026-01-01',
    );
    const b = g.add(
        { name: 'B', type: 'checkmark', priority: 5, deadline: '2026-07-01' },
        '2026-01-01',
    );
    const edited = g.update(
        a.id,
        { name: 'A2', priority: 9, target: 20, deadline: '2026-06-01' },
        '2026-01-01',
    );
    assert.strictEqual(edited.name, 'A2');
    assert.strictEqual(edited.target, 20);
    assert.strictEqual(g.update(a.id, { deadline: '2026-07-01' }).deadline, '2026-07-01'); // the same day as another goal is fine
    assert.ok(g.update(b.id, { done: true }).done);
    assert.ok(!g.update(b.id, { done: false }).done);
});

test('progress entries can be corrected and removed', () => {
    const g = new GoalService(new Db());
    const a = g.add(
        { name: 'A', type: 'quantitative', priority: 3, deadline: '2026-06-01', target: 10 },
        '2026-01-01',
    );
    g.log(a.id, 2, '2026-01-02');
    g.log(a.id, 3, '2026-01-03');
    const [last] = g.progressEntries(a.id);
    g.updateProgress(last.id, { amount: 5, date: '2026-01-03' });
    assert.strictEqual(g.get(a.id, '2026-01-04').progress, 7);
    g.removeProgress(last.id);
    assert.strictEqual(g.get(a.id, '2026-01-04').progress, 2);
});

test('events can be edited', () => {
    const e = new EventService(new Db());
    const ev = e.add({ title: 'Dentist', date: '2026-01-05', cost: 40 });
    assert.strictEqual(
        e.update(ev.id, { title: 'Dentist', date: '2026-01-06', cost: 55 }).cost,
        55,
    );
});

test('editing or deleting a purchase / consumption rebuilds stock and price', () => {
    const { pantry, db } = makePantry();
    const g = unitId(db, 'g');
    const beans = pantry.addItem({ name: 'Beans', dimension: 'mass' });
    pantry.purchase({
        date: '2026-01-01',
        item_id: beans.id,
        quantity: 500,
        unit_id: g,
        total_price: 2,
    });
    pantry.consume({ date: '2026-01-02', item_id: beans.id, quantity: 100, unit_id: g });
    const [p] = pantry.purchases(beans.id),
        [c] = pantry.consumption(beans.id);
    pantry.updatePurchase(p.id, { date: '2026-01-01', quantity: 400, unit_id: g, total_price: 2 });
    assert.strictEqual(pantry.stock(beans.id), 300);
    assert.strictEqual(pantry.latestPrice(beans.id) * 1000, 5);
    pantry.updateConsumption(c.id, { date: '2026-01-02', quantity: 400, unit_id: g });
    assert.strictEqual(pantry.stock(beans.id), 0);
    pantry.deleteConsumption(c.id);
    assert.strictEqual(pantry.stock(beans.id), 400);
    pantry.deletePurchase(p.id);
    assert.strictEqual(pantry.stock(beans.id), 0);
    assert.strictEqual(pantry.latestPrice(beans.id), null);
});

test('stock corrections survive a rebuild', () => {
    const { pantry, db } = makePantry();
    const g = unitId(db, 'g');
    const it = pantry.addItem({ name: 'Rice', dimension: 'mass' });
    pantry.purchase({
        date: '2026-01-01',
        item_id: it.id,
        quantity: 500,
        unit_id: g,
        total_price: 1,
    });
    pantry.setStock({ item_id: it.id, quantity: 200, unit_id: g, date: '2026-01-03' });
    pantry.setStock({ item_id: it.id, quantity: 300, unit_id: g, date: '2026-01-04' });
    pantry.rebuild(it.id);
    assert.strictEqual(pantry.stock(it.id), 300);
});

test('items and units: edit, guards and delete', () => {
    const { pantry, db } = makePantry();
    const g = unitId(db, 'g');
    const it = pantry.addItem({ name: 'Tofu', dimension: 'mass', priority: 5 });
    assert.strictEqual(
        pantry.updateItem(it.id, {
            name: 'Firm tofu',
            dimension: 'mass',
            priority: 7,
            weekly_target: 500,
        }).priority,
        7,
    );
    pantry.updateItem(it.id, { name: 'Firm tofu', dimension: 'volume', priority: 7 }); // allowed while unused
    pantry.updateItem(it.id, { name: 'Firm tofu', dimension: 'mass', priority: 7 });
    pantry.purchase({ item_id: it.id, quantity: 100, unit_id: g, total_price: 1 });
    assert.throws(
        () => pantry.updateItem(it.id, { name: 'Firm tofu', dimension: 'volume', priority: 7 }),
        /cannot change/,
    );
    const oz = pantry
        .addUnit({ name: 'oz', dimension: 'mass', factor: 28 })
        .find((u) => u.name === 'oz');
    assert.ok(
        pantry
            .updateUnit(oz.id, { name: 'oz', dimension: 'mass', factor: 28.35 })
            .some((u) => u.factor === 28.35),
    );
    assert.throws(() => pantry.deleteUnit(g), /Base units/);
    pantry.deleteUnit(oz.id);
    pantry.deleteItem(it.id);
    assert.strictEqual(db.get('SELECT COUNT(*) n FROM purchases').n, 0);
});

test('API: edit endpoints', async () => {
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
        const goal = (
            await call('POST', '/goals', {
                name: 'Uni',
                type: 'checkmark',
                priority: 9,
                deadline: '2030-01-01',
            })
        ).body;
        assert.strictEqual(
            (await call('PUT', `/goals/${goal.id}`, { name: 'University', priority: 10 })).body
                .name,
            'University',
        );
        const item = (
            await call('POST', '/items', { name: 'Milk', dimension: 'volume', priority: 8 })
        ).body;
        const l = (await call('GET', '/units')).body.find((u) => u.name === 'l').id;
        await call('POST', '/purchases', {
            item_id: item.id,
            quantity: 1,
            unit_id: l,
            total_price: 1,
            date: '2026-01-01',
        });
        const [p] = (await call('GET', `/purchases?item_id=${item.id}`)).body;
        assert.strictEqual(
            (
                await call('PUT', `/purchases/${p.id}`, {
                    date: '2026-01-01',
                    quantity: 2,
                    unit_id: l,
                    total_price: 2,
                })
            ).status,
            200,
        );
        assert.strictEqual((await call('GET', '/pantry')).body[0].stock, 2000);
        assert.strictEqual((await call('DELETE', `/purchases/${p.id}`)).status, 200);
        assert.strictEqual((await call('DELETE', `/items/${item.id}`)).status, 200);
    } finally {
        server.close();
    }
});
