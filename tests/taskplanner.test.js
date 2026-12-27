const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { TaskPlanner } = require('../src/services/taskplanner');
const { SettingsService } = require('../src/services/settings');
const { GoalService, EventService, CalendarService } = require('../src/services/goals');
const { addDays } = require('../src/dates');

const week = Array.from({ length: 7 }, (_, i) => addDays('2026-01-05', i)); // Mon 5 Jan .. Sun 11 Jan
const entry = (id, priority, amount, days = week) => ({
    id,
    priority,
    deadline: '2026-12-31',
    amount,
    days,
});

test('apportion gives whole numbers that add up exactly', () => {
    assert.deepStrictEqual(TaskPlanner.apportion(7, [7, 7]), [4, 3]);
    assert.strictEqual(
        TaskPlanner.apportion(100, [4, 7, 7, 6]).reduce((a, b) => a + b),
        100,
    );
});

test('70 per week becomes 10 per day', () => {
    const out = TaskPlanner.distribute([entry(1, 5, 70)], week);
    assert.ok(week.every((d) => out[d][1] === 10));
});

test('daily goal amounts follow available-hour proportions and exclude zero-hour days', () => {
    const hours = [3, 21, 0, 0, 0, 0, 0],
        out = TaskPlanner.distribute([entry(1, 5, 80)], week, hours);
    assert.deepStrictEqual(
        week.map((d) => out[d][1] || 0),
        [10, 70, 0, 0, 0, 0, 0],
    );
});

test('calendar reads planning hours from settings and settings reject impossible availability', () => {
    const db = new Db(),
        settings = new SettingsService(db),
        goals = new GoalService(db),
        calendar = new CalendarService(goals, new EventService(db), () => settings.planningHours());
    settings.set({
        plan_hours_monday: 3,
        plan_hours_tuesday: 21,
        plan_hours_wednesday: 0,
        plan_hours_thursday: 0,
        plan_hours_friday: 0,
        plan_hours_saturday: 0,
        plan_hours_sunday: 0,
    });
    goals.add(
        { name: 'Pages', type: 'quantitative', priority: 5, target: 80, deadline: '2026-01-11' },
        '2026-01-05',
    );
    const { daily, targets } = calendar.view('week', '2026-01-05', '2026-01-05');
    assert.deepStrictEqual(
        week.map((d) => daily[d]?.[0]?.amount || 0),
        [10, 70, 0, 0, 0, 0, 0],
    );
    assert.strictEqual(targets[0].amount, 80);
    assert.throws(
        () =>
            settings.set({
                plan_hours_monday: 0,
                plan_hours_tuesday: 0,
                plan_hours_wednesday: 0,
                plan_hours_thursday: 0,
                plan_hours_friday: 0,
                plan_hours_saturday: 0,
                plan_hours_sunday: 0,
            }),
        /At least one day/,
    );
    assert.throws(() => settings.set({ plan_hours_monday: 25 }), /between 0 and 24/);
});

test('3.5 -> 4 portions go on whole days, not 0.5 each day', () => {
    const out = TaskPlanner.distribute([entry(1, 5, 4)], week);
    assert.deepStrictEqual(
        week.map((d) => out[d][1] || 0),
        [1, 1, 1, 1, 0, 0, 0],
    );
});

test('higher priority early in the week; lower priority takes the free days, then loops back to the start', () => {
    const out = TaskPlanner.distribute([entry(1, 5, 70), entry(2, 8, 4), entry(3, 6, 4)], week);
    assert.ok(week.every((d) => out[d][1] === 10));
    assert.deepStrictEqual(
        week.map((d) => out[d][2] || 0),
        [1, 1, 1, 1, 0, 0, 0],
    ); // priority 8: Mon-Thu
    assert.deepStrictEqual(
        week.map((d) => out[d][3] || 0),
        [1, 0, 0, 0, 1, 1, 1],
    ); // priority 6: Fri-Sun, then Monday
    const loads = week.map((d) => Object.keys(out[d]).length);
    assert.ok(Math.max(...loads) - Math.min(...loads) <= 1);
});

test('calendar splits a weekly total of 7 over two weeks as 4 and 3, one unit per day', () => {
    const db = new Db(),
        g = new GoalService(db),
        cal = new CalendarService(g, new EventService(db));
    g.add(
        { name: 'Essays', type: 'quantitative', priority: 5, target: 7, deadline: '2026-01-18' },
        '2026-01-05',
    );
    const wk1 = cal.view('week', '2026-01-05', '2026-01-05'),
        wk2 = cal.view('week', '2026-01-12', '2026-01-05');
    assert.deepStrictEqual([wk1.targets[0].amount, wk2.targets[0].amount], [4, 3]);
    assert.deepStrictEqual(Object.keys(wk1.daily), [
        '2026-01-05',
        '2026-01-06',
        '2026-01-07',
        '2026-01-08',
    ]);
    assert.ok(Object.values(wk1.daily).every((t) => t[0].amount === 1));
});

test('days already past are not planned; missed work moves to later days and weeks', () => {
    const db = new Db(),
        g = new GoalService(db),
        cal = new CalendarService(g, new EventService(db));
    g.add(
        { name: 'Pages', type: 'quantitative', priority: 5, target: 140, deadline: '2026-01-18' },
        '2026-01-05',
    );
    const thu = cal.view('week', '2026-01-08', '2026-01-08'); // Thursday: Mon-Wed passed with nothing done
    assert.strictEqual(Object.keys(thu.daily).sort()[0], '2026-01-05'); // earlier days keep the plan the week started with
    assert.strictEqual(thu.targets[0].amount, 40); // 70/week: Mon-Wed missed (carried to later plans), 4 days still to do
    assert.strictEqual(thu.targets[0].left, 40);
    assert.ok(cal.view('week', '2026-01-12', '2026-01-08').targets[0].amount > 70); // the rest carries over
});

test("logging never changes today's plan; it only changes later days, weeks and months", () => {
    const db = new Db(),
        g = new GoalService(db),
        cal = new CalendarService(g, new EventService(db));
    const pages = g.add(
        { name: 'Pages', type: 'quantitative', priority: 5, target: 140, deadline: '2026-01-18' },
        '2026-01-05',
    );
    const NOW = '2026-01-08'; // Thursday
    const snap = () => ({
        day: cal.view('day', NOW, NOW).targets[0].amount,
        wk: cal.view('week', NOW, NOW).daily,
        next: cal.view('week', '2026-01-12', NOW).targets[0].amount,
    });
    const before = snap();
    assert.strictEqual(before.day, 10);
    g.log(pages.id, 25, NOW); // far more than today's 10
    const after = snap();
    assert.strictEqual(after.day, before.day); // today unchanged
    const amounts = (list) => list.map((t) => [t.goal_id, t.amount]);
    assert.deepStrictEqual(amounts(after.wk[NOW]), amounts(before.wk[NOW])); // the plan itself; only `logged` differs
    assert.ok(after.next < before.next); // the future shrinks
    const small = new GoalService(new Db()),
        cal2 = new CalendarService(small, new EventService(small.db));
    const p2 = small.add(
        { name: 'Pages', type: 'quantitative', priority: 5, target: 140, deadline: '2026-01-18' },
        '2026-01-05',
    );
    const w1 = cal2.view('week', NOW, NOW).targets[0].amount;
    small.log(p2.id, 4, NOW); // less than planned: the week total does not move
    assert.strictEqual(cal2.view('week', NOW, NOW).targets[0].amount, w1);
});
