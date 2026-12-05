const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { GoalService, EventService, CalendarService } = require('../src/services/goals');
const { createApp } = require('../src/app');

const setup = () => {
    const db = new Db(),
        g = new GoalService(db),
        e = new EventService(db);
    return { db, g, e, cal: new CalendarService(g, e) };
};

test('goal with a start date is upcoming: no index, no targets until it starts', () => {
    const { g, cal } = setup();
    const exam = g.add(
        {
            name: 'Study for exam',
            type: 'quantitative',
            priority: 9,
            target: 14,
            start: '2026-01-20',
            deadline: '2026-01-27',
        },
        '2026-01-01',
    );
    const early = g.get(exam.id, '2026-01-05');
    assert.ok(early.upcoming && early.index === null && early.startsIn === 15);
    assert.strictEqual(cal.view('week', '2026-01-05', '2026-01-05').targets.length, 0);
    assert.strictEqual(cal.view('plan', '2026-01-05', '2026-01-05').targets[0].amount, 14); // all 14 are planned, from the start date on
    const wk = cal.view('week', '2026-01-21', '2026-01-05').targets[0].amount;
    assert.ok(wk > 0 && Number.isInteger(wk));
    assert.strictEqual(
        cal.view('week', '2026-01-19', '2026-01-05').starts[0].name,
        'Study for exam',
    );
    assert.throws(
        () =>
            g.add({
                name: 'x',
                type: 'checkmark',
                priority: 5,
                start: '2026-02-01',
                deadline: '2026-01-01',
            }),
        /Start/,
    );
});

test('upcoming goals sort after active ones', () => {
    const { g } = setup();
    g.add(
        {
            name: 'Later',
            type: 'checkmark',
            priority: 10,
            start: '2026-03-01',
            deadline: '2026-04-01',
        },
        '2026-01-01',
    );
    g.add({ name: 'Now', type: 'checkmark', priority: 1, deadline: '2026-12-01' }, '2026-01-01');
    assert.deepStrictEqual(
        g.list('2026-01-02').map((x) => x.name),
        ['Now', 'Later'],
    );
});

test('calendar: day and whole-plan levels with logged progress', () => {
    const { g, cal } = setup();
    const a = g.add(
        { name: 'Study', type: 'recurring', priority: 5, target: 7, deadline: '2026-06-01' },
        '2026-01-01',
    );
    g.add(
        { name: 'Books', type: 'quantitative', priority: 5, target: 52, deadline: '2026-12-31' },
        '2026-01-01',
    );
    g.log(a.id, 2, '2026-01-02');
    const day = cal.view('day', '2026-01-02', '2026-01-02');
    assert.strictEqual(day.start, day.end);
    const study = day.targets.find((t) => t.name === 'Study');
    assert.strictEqual(study.amount, 2);
    assert.strictEqual(study.logged, 2); // today's plan is as it stood before logging
    const plan = cal.view('plan', '2026-01-02', '2026-01-02');
    assert.strictEqual(plan.end, '2026-12-31');
    assert.ok(Math.abs(plan.targets.find((t) => t.name === 'Books').amount - 52) < 1);
});

test('API: dashboard plans and expenses', async () => {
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
        await call('POST', '/goals', {
            name: 'Uni',
            type: 'checkmark',
            priority: 9,
            deadline: '2030-01-01',
            start: '2029-12-01',
        });
        const d = (await call('GET', '/dashboard')).body;
        assert.deepStrictEqual(Object.keys(d.plans), ['day', 'week', 'month', 'year', 'plan']);
        assert.strictEqual(d.upcoming.length, 1);
        assert.ok(
            Array.isArray(d.coming) && d.stats.upcoming === 1 && d.outlook.totals.length === 12,
        );
        assert.strictEqual(
            (
                await call('POST', '/flows', {
                    name: 'Rent',
                    kind: 'expense',
                    period: 'monthly',
                    amount: 500,
                    start: '2026-01-01',
                })
            ).status,
            200,
        );
        assert.strictEqual((await call('GET', '/flows')).body[0].monthly, 500);
    } finally {
        server.close();
    }
});

test("logging never changes today's plan, only later days; a goal finished today stays in today's plan", () => {
    const { g, cal } = setup();
    const pages = g.add(
        { name: 'Pages', type: 'quantitative', priority: 5, target: 140, deadline: '2026-01-18' },
        '2026-01-05',
    );
    const day = (d) => cal.view('day', d, '2026-01-05').targets[0];
    const mon = day('2026-01-05').amount,
        tue = day('2026-01-06').amount,
        week2 = cal.view('week', '2026-01-12', '2026-01-05').targets[0].amount;
    assert.strictEqual(mon, 10);
    g.log(pages.id, 25, '2026-01-05'); // far more than planned
    assert.strictEqual(day('2026-01-05').amount, mon); // today unchanged ...
    assert.strictEqual(day('2026-01-05').logged, 25);
    assert.ok(day('2026-01-06').amount < tue); // ... tomorrow shrinks
    assert.ok(cal.view('week', '2026-01-12', '2026-01-05').targets[0].amount <= week2);
    const short = g.add(
        { name: 'Essay', type: 'quantitative', priority: 9, target: 10, deadline: '2026-01-11' },
        '2026-01-05',
    );
    const planned = cal
        .view('day', '2026-01-05', '2026-01-05')
        .targets.find((t) => t.name === 'Essay').amount;
    g.log(short.id, 10, '2026-01-05'); // finished today
    const after = cal
        .view('day', '2026-01-05', '2026-01-05')
        .targets.find((t) => t.name === 'Essay');
    assert.strictEqual(after.amount, planned);
    assert.strictEqual(after.logged, 10);
});
