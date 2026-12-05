const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { PriorityRanker: R } = require('../src/services/priority');
const { GoalService } = require('../src/services/goals');
const { createApp } = require('../src/app');

const goals = (...ps) =>
    ps.map((priority, i) => ({
        id: i + 1,
        name: `G${i + 1}`,
        priority,
        deadline: `2026-0${i + 1}-01`,
    }));

test('no other goals: priority stays as given, no question', () => {
    assert.deepStrictEqual(R.step([], 6), { done: true, reason: 'first', priority: 6, shifts: [] });
});

test('first question is about the goal nearest to the rough priority; "equal" ends it', () => {
    const g = goals(9, 5, 4, 2);
    const q = R.step(g, 5);
    assert.strictEqual(q.question.level, 5);
    assert.deepStrictEqual(R.step(g, 5, [{ level: 5, answer: 'equal' }]), {
        done: true,
        priority: 5,
        shifts: [],
    });
    assert.strictEqual(R.step(g, 6).question.level, 5); // 6 is closest to 5 (tie with none)
});

test('more, then less: sits between the two levels, nothing else changes', () => {
    const g = goals(9, 5, 4, 2);
    const a = [{ level: 5, answer: 'more' }];
    assert.strictEqual(R.step(g, 5, a).question.level, 9);
    assert.deepStrictEqual(R.step(g, 5, [...a, { level: 9, answer: 'less' }]), {
        done: true,
        priority: 7,
        shifts: [],
    });
});

test('adjacent levels: others shift to make room, only as far as needed', () => {
    const r = R.step(goals(5, 6, 7, 9), 5, [
        { level: 5, answer: 'more' },
        { level: 6, answer: 'less' },
    ]);
    assert.strictEqual(r.priority, 6);
    assert.deepStrictEqual(
        r.shifts.map((s) => [s.name, s.from, s.to]),
        [
            ['G2', 6, 7],
            ['G3', 7, 8],
        ],
    ); // 9 stays: there is a gap at 8
});

test('top and bottom of the scale', () => {
    const top = R.step(goals(10, 9), 10, [{ level: 10, answer: 'more' }]);
    assert.strictEqual(top.priority, 10);
    assert.deepStrictEqual(
        top.shifts.map((s) => [s.from, s.to]),
        [
            [10, 9],
            [9, 8],
        ],
    );
    const bottom = R.step(goals(1), 1, [{ level: 1, answer: 'less' }]);
    assert.strictEqual(bottom.priority, 1);
    assert.deepStrictEqual(
        bottom.shifts.map((s) => [s.from, s.to]),
        [[1, 2]],
    );
    assert.strictEqual(R.step(goals(5), 5, [{ level: 5, answer: 'more' }]).priority, 6);
});

test('a full scale 1..10 is re-spread evenly and keeps the order', () => {
    const g = goals(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    const r = R.step(g, 5, [
        { level: 5, answer: 'more' },
        { level: 6, answer: 'less' },
    ]);
    const now = new Map(g.map((x) => [x.priority, x.priority]));
    r.shifts.forEach((s) => now.set(s.from, s.to));
    const ordered = [...now.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    assert.ok(ordered.every((v, i) => !i || v > ordered[i - 1]));
    assert.ok(r.priority > now.get(5) && r.priority < now.get(6));
    assert.ok(Math.min(...ordered) >= 1 && Math.max(...ordered) <= 10);
});

test('stale or forged answers are rejected', () => {
    const g = goals(9, 5);
    assert.throws(() => R.step(g, 5, [{ level: 9, answer: 'more' }]), /start the comparison again/);
    assert.throws(() => R.step(g, 5, [{ level: 5, answer: 'maybe' }]), /start/);
});

test('addRanked applies the shifts and adds the goal atomically', () => {
    const g = new GoalService(new Db()),
        now = '2026-01-01';
    const a = g.add({ name: 'A', type: 'checkmark', priority: 5, deadline: '2026-03-01' }, now);
    const b = g.add({ name: 'B', type: 'checkmark', priority: 6, deadline: '2026-04-01' }, now);
    const goal = { name: 'New', type: 'checkmark', priority: 5, deadline: '2026-05-01' };
    const step = g.priorityStep({ goal }, now);
    assert.strictEqual(step.question.level, 5);
    const answers = [
        { level: 5, answer: 'more' },
        { level: 6, answer: 'less' },
    ];
    const added = g.addRanked(goal, answers, now);
    assert.strictEqual(added.priority, 6);
    assert.strictEqual(g.get(b.id, now).priority, 7);
    assert.strictEqual(g.get(a.id, now).priority, 5);
    // a failing add rolls the shifts back
    assert.throws(() => g.addRanked({ ...goal, name: '' }, answers, now), /Name is required/);
    assert.strictEqual(g.get(b.id, now).priority, 7);
    assert.throws(() => g.priorityStep({ goal: { ...goal, deadline: 'x' } }, now), /Deadline/);
});

test('API: question, then add with placement', async () => {
    const server = createApp(new Db()).listen(0);
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const call = async (u, b) => {
        const r = await fetch(base + u, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(b),
        });
        return { status: r.status, body: await r.json() };
    };
    try {
        await call('/goals', { name: 'A', type: 'checkmark', priority: 5, deadline: '2030-01-01' });
        const goal = { name: 'B', type: 'checkmark', priority: 5, deadline: '2030-02-01' };
        const q = (await call('/goals/priority', { goal, answers: [] })).body;
        assert.strictEqual(q.question.goals[0].name, 'A');
        const added = await call('/goals', { ...goal, placement: [{ level: 5, answer: 'less' }] });
        assert.strictEqual(added.body.priority, 4);
        assert.strictEqual(
            (
                await call('/goals', {
                    ...goal,
                    deadline: '2030-03-01',
                    placement: [{ level: 7, answer: 'less' }],
                })
            ).status,
            400,
        );
    } finally {
        server.close();
    }
});
