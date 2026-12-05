const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { GoalService, EventService, CalendarService } = require('../src/services/goals');
const { createApp } = require('../src/app');

const NOW = '2026-01-08'; // Thursday; the goal started Monday the 5th with nothing done yet
function setup(deadline = '2026-01-18') {
    const db = new Db(),
        g = new GoalService(db),
        cal = new CalendarService(g, new EventService(db));
    const goal = g.add(
        { name: 'Pages', type: 'quantitative', priority: 5, target: 140, deadline },
        '2026-01-05',
    );
    return {
        g,
        cal,
        id: goal.id,
        today: () => cal.view('day', NOW, NOW).targets[0].amount,
        week: (d) => cal.view('week', d, NOW).targets[0].amount,
        total: () => cal.view('plan', NOW, NOW).targets[0].amount,
    };
}

test('a goal that is behind knows how much, and what is still unassigned', () => {
    const { g, id } = setup();
    const f = g.get(id, NOW);
    assert.strictEqual(f.status, 'behind');
    assert.strictEqual(f.behindBy, 33); // 140 * 3 / 13 expected so far = 32.3
    assert.strictEqual(f.uncovered, 33);
});

test('catching up on today raises today only, and nothing is lost or double counted', () => {
    const { g, id, today, total } = setup();
    const before = today();
    g.catchUp(id, { scope: 'today', amount: 20 }, NOW);
    assert.ok(today() > before + 15);
    assert.strictEqual(total(), 140);
    assert.strictEqual(g.get(id, NOW).uncovered, 13);
    assert.throws(() => g.catchUp(id, { scope: 'today', amount: 14 }, NOW), /only 13/);
    g.catchUp(id, { scope: 'today', amount: 13 }, NOW);
    assert.strictEqual(g.get(id, NOW).status, 'catching up');
    assert.throws(() => g.catchUp(id, { scope: 'today', amount: 1 }, NOW), /already/);
});

test('rest of this week moves work from later weeks into this week', () => {
    const { g, id, week } = setup();
    const [w1, w2] = [week('2026-01-08'), week('2026-01-12')];
    g.catchUp(id, { scope: 'week', amount: 20 }, NOW);
    assert.ok(week('2026-01-08') > w1 && week('2026-01-12') < w2);
    assert.strictEqual(week('2026-01-08') + week('2026-01-12'), w1 + w2);
});

test('next week, custom windows and impossible windows', () => {
    const { g, id, week } = setup();
    const w2 = week('2026-01-12');
    g.catchUp(id, { scope: 'nextweek', amount: 10 }, NOW);
    assert.ok(week('2026-01-12') > w2 - 1);
    g.catchUp(id, { scope: 'custom', amount: 5, start: '2026-01-09', end: '2026-01-10' }, NOW);
    assert.throws(
        () =>
            g.catchUp(
                id,
                { scope: 'custom', amount: 1, start: '2026-02-01', end: '2026-02-02' },
                NOW,
            ),
        /not available/,
    );
    const short = setup('2026-01-11');
    assert.throws(
        () => short.g.catchUp(short.id, { scope: 'nextweek', amount: 5 }, NOW),
        /not available/,
    );
});

test('work logged after a catch-up pays it down, and a catch-up can be cancelled', () => {
    const { g, id, total } = setup();
    g.catchUp(id, { scope: 'week', amount: 20 }, NOW);
    assert.strictEqual(g.get(id, NOW).catchups[0].left, 20);
    g.log(id, 25, NOW);
    assert.strictEqual(g.get(id, NOW).catchups[0].left, 0);
    const second = setup();
    const pin = second.g.catchUp(second.id, { scope: 'today', amount: 10 }, NOW).catchups[0];
    second.g.removeCatchup(pin.id);
    assert.strictEqual(second.g.get(second.id, NOW).uncovered, 33);
    assert.strictEqual(second.total(), 140);
    assert.ok(total() > 0);
});

test('API: goal detail and catch-up errors', async () => {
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
                name: 'Books',
                type: 'quantitative',
                priority: 5,
                target: 10,
                deadline: '2030-01-01',
            })
        ).body;
        assert.strictEqual((await call('GET', `/goals/${goal.id}`)).body.behindBy, 0);
        assert.strictEqual(
            (await call('POST', `/goals/${goal.id}/catchup`, { scope: 'today', amount: 5 })).status,
            400,
        );
        assert.strictEqual((await call('DELETE', '/catchups/999')).status, 200);
    } finally {
        server.close();
    }
});
