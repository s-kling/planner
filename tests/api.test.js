const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { createApp } = require('../src/app');

test('API: goal, purchase, consumption, export/import round trip', async () => {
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
        assert.strictEqual(
            (
                await call('post', '/goals', {
                    name: 'x',
                    type: 'checkmark',
                    priority: 99,
                    deadline: '2030-01-01',
                })
            ).status,
            400,
        );
        assert.strictEqual(
            (
                await call('post', '/goals', {
                    name: 'Uni',
                    type: 'checkmark',
                    priority: 9,
                    deadline: '2030-01-01',
                })
            ).status,
            200,
        );
        const item = (
            await call('post', '/items', { name: 'Tofu', dimension: 'mass', priority: 6 })
        ).body;
        const units = (await call('get', '/units')).body,
            g = units.find((u) => u.name === 'g').id;
        await call('post', '/purchases', {
            item_id: item.id,
            quantity: 250,
            unit_id: g,
            total_price: 1,
            date: '2026-01-01',
        });
        await call('post', '/consumption', {
            item_id: item.id,
            quantity: 125,
            unit_id: g,
            date: '2026-01-02',
        });
        assert.strictEqual((await call('get', '/pantry')).body[0].stock, 125);
        const dump = (await call('get', '/export')).body;
        await call('post', '/import', { ...dump, goals: [] });
        assert.strictEqual((await call('get', '/goals')).body.length, 0);
        assert.strictEqual((await call('get', '/dashboard')).status, 200);
    } finally {
        server.close();
    }
});
