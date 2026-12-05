const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const {
    PriorityIndex,
    GoalService,
    EventService,
    CalendarService,
} = require('../src/services/goals');
const dates = require('../src/dates');

test('dates: weeks start on Monday, day arithmetic', () => {
    assert.strictEqual(dates.weekStart('2026-10-03'), '2026-09-28');
    assert.strictEqual(dates.addDays('2026-12-30', 3), '2027-01-02');
    assert.strictEqual(dates.daysBetween('2026-01-01', '2026-01-31'), 30);
    assert.strictEqual(dates.monthEnd('2026-02-10'), '2026-02-28');
});

test('priority index = priority / days left, 10 is highest', () => {
    assert.strictEqual(PriorityIndex.compute(10, '2026-01-11', '2026-01-01'), 1);
    assert.ok(
        PriorityIndex.compute(10, '2026-03-01', '2026-01-01') >
            PriorityIndex.compute(5, '2026-03-01', '2026-01-01'),
    );
    assert.strictEqual(PriorityIndex.compute(4, '2025-12-01', '2026-01-01'), 4); // overdue is capped
});

test('goals: validation, unique deadline, urgency order', () => {
    const g = new GoalService(new Db());
    const now = '2026-01-01';
    g.add(
        { name: 'Books', type: 'quantitative', priority: 5, deadline: '2026-12-31', target: 100 },
        now,
    );
    g.add({ name: 'Same day', type: 'checkmark', priority: 4, deadline: '2026-12-31' }, now); // several things can be due on one day
    assert.strictEqual(g.list(now).filter((x) => x.deadline === '2026-12-31').length, 2);
    g.remove(g.list(now).find((x) => x.name === 'Same day').id);
    assert.throws(
        () => g.add({ name: 'X', type: 'checkmark', priority: 11, deadline: '2026-06-01' }, now),
        /Priority/,
    );
    g.add({ name: 'School', type: 'checkmark', priority: 9, deadline: '2026-02-01' }, now);
    assert.deepStrictEqual(
        g.list(now).map((x) => x.name),
        ['School', 'Books'],
    );
});

test('quantitative goal is planned in whole numbers, stable within a week, and replanned from progress', () => {
    const g = new GoalService(new Db());
    const goal = g.add(
        { name: 'Books', type: 'quantitative', priority: 5, deadline: '2026-01-29', target: 40 },
        '2026-01-01',
    );
    assert.strictEqual(goal.weeksLeft, 5); // calendar weeks Mon-Sun, from this week to the deadline's week
    assert.strictEqual(goal.perWeek, 10);
    assert.strictEqual(g.log(goal.id, 4, '2026-01-01').perWeek, 10); // logging inside the week does not shrink its target
    assert.strictEqual(g.get(goal.id, '2026-01-15').status, 'behind');
    g.log(goal.id, 36, '2026-01-20');
    assert.ok(g.get(goal.id, '2026-01-21').done);
});

test('calendar: week targets, checkmarks, events, n', () => {
    const db = new Db(),
        g = new GoalService(db),
        e = new EventService(db),
        cal = new CalendarService(g, e);
    g.add(
        { name: 'Books', type: 'quantitative', priority: 5, deadline: '2028-01-01', target: 100 },
        '2026-01-01',
    );
    g.add({ name: 'Exam', type: 'checkmark', priority: 8, deadline: '2026-01-07' }, '2026-01-01');
    e.add({ title: 'Dentist', date: '2026-01-05', cost: 40 });
    const v = cal.view('week', '2026-01-07', '2026-01-01');
    assert.strictEqual(v.start, '2026-01-05');
    assert.ok(v.targets[0].amount > 0 && v.targets[0].amount < 100);
    assert.strictEqual(v.checkpoints[0].name, 'Exam');
    assert.strictEqual(v.events.length, 1);
    assert.strictEqual(v.n, 2);
});
