const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { GoalService, EventService, CalendarService } = require('../src/services/goals');

function setup(goal, created) {
    const db = new Db(),
        g = new GoalService(db),
        cal = new CalendarService(g, new EventService(db));
    return { g, cal, id: g.add({ type: 'quantitative', priority: 5, ...goal }, created).id };
}

test('week, month and year compare what was logged with the plan of the same days', () => {
    const { g, cal, id } = setup(
        { name: 'Reading', target: 280, deadline: '2026-01-18' },
        '2026-01-05',
    ); // 140 per week, 20 per day
    ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'].forEach((d) => g.log(id, 23, d)); // Friday the 9th is today
    const NOW = '2026-01-09';
    const week = cal.view('week', NOW, NOW);
    // Mon-Thu 20 each; today only 16 (logging 23 a day put the reader ahead), Sat-Sun 16 each: 80 + 16 + 32
    assert.deepStrictEqual([week.targets[0].amount, week.targets[0].logged], [128, 92]); // not "92 of 16"
    const mon = week.daily['2026-01-05'][0];
    assert.deepStrictEqual([mon.amount, mon.logged], [20, 23]);
    assert.deepStrictEqual([week.daily[NOW][0].amount, week.daily[NOW][0].logged], [16, 0]);
    const yesterday = cal.view('day', '2026-01-08', NOW).targets[0];
    assert.deepStrictEqual([yesterday.amount, yesterday.logged], [20, 23]);
    for (const level of ['month', 'year']) {
        const v = cal.view(level, NOW, NOW).targets[0];
        assert.deepStrictEqual([v.amount, v.logged], [268, 92], level); // this week 128 + next week 140
    }
    assert.deepStrictEqual(Object.keys(cal.view('plan', NOW, NOW).daily), []);
});

test('being ahead of the plan: week total = days already planned + today + the rest', () => {
    const { g, cal, id } = setup(
        { name: 'Reading', target: 280, deadline: '2026-01-18' },
        '2026-01-05',
    );
    ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-10'].forEach(
        (d) => g.log(id, 23, d),
    );
    g.log(id, 23, '2026-01-11'); // Sunday, today
    const week = cal.view('week', '2026-01-11', '2026-01-11').targets[0];
    assert.strictEqual(week.logged, 161);
    assert.strictEqual(week.amount, 6 * 20 + 2); // Mon-Sat 20 each, today only 2 (already ahead)
});

test('a goal created mid-week only has plan days from its creation day', () => {
    const { g, cal, id } = setup({ name: 'Mid', target: 70, deadline: '2026-01-18' }, '2026-01-07');
    g.log(id, 10, '2026-01-07');
    const week = cal.view('week', '2026-01-09', '2026-01-09');
    assert.ok(!('2026-01-05' in week.daily) && !('2026-01-06' in week.daily));
    assert.ok(week.daily['2026-01-07'][0].amount > 0 && week.daily['2026-01-08'][0].amount > 0);
    assert.strictEqual(week.targets[0].logged, 10);
});

test('catch-ups made today do not rewrite earlier days', () => {
    const { g, cal, id } = setup(
        { name: 'Pages', target: 140, deadline: '2026-01-18' },
        '2026-01-05',
    );
    const NOW = '2026-01-08',
        before = cal.view('week', NOW, NOW).daily['2026-01-06'][0].amount;
    g.catchUp(id, { scope: 'today', amount: 20 }, NOW);
    assert.strictEqual(cal.view('week', NOW, NOW).daily['2026-01-06'][0].amount, before);
});

test('reading more today than planned: nothing is left for the week, and the missed pages are not demanded again', () => {
    const { g, cal, id } = setup(
        { name: 'Reading', target: 280, deadline: '2026-01-18' },
        '2026-01-05',
    ); // 20 pages a day
    ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-10'].forEach(
        (d) => g.log(id, 15, d),
    ); // behind: 90 of 120
    g.log(id, 42, '2026-01-11'); // Sunday: 42 of the planned 20
    const NOW = '2026-01-11',
        week = cal.view('week', NOW, NOW).targets[0],
        day = cal.view('day', NOW, NOW).targets[0];
    assert.deepStrictEqual([day.amount, day.logged, day.left], [20, 42, 0]);
    assert.deepStrictEqual([week.amount, week.logged, week.left], [132, 132, 0]); // not "132 of 140, 8 left"
    assert.strictEqual(cal.view('week', '2026-01-12', NOW).targets[0].amount, 148); // the shortfall is planned in the following week
});

test('a task missed yesterday and moved to today is one task, not two', () => {
    const { g, cal, id } = setup(
        { name: 'Hand in form', target: 1, deadline: '2026-01-13' },
        '2026-01-09',
    ); // created Friday, due Tuesday
    const NOW = '2026-01-11'; // Sunday: Friday's task was not done
    const before = cal.view('week', NOW, NOW);
    assert.ok(before.daily['2026-01-09'] && before.daily[NOW]); // planned on Friday and again today
    assert.deepStrictEqual(
        [before.targets[0].amount, before.targets[0].logged, before.targets[0].left],
        [1, 0, 1],
    );
    g.log(id, 1, NOW);
    const after = cal.view('week', NOW, NOW).targets[0];
    assert.deepStrictEqual([after.amount, after.logged, after.left], [1, 1, 0]);
});

test('a finished week keeps its honest history: what was planned against what was done', () => {
    const { g, cal, id } = setup(
        { name: 'Reading', target: 280, deadline: '2026-01-25' },
        '2026-01-05',
    );
    ['2026-01-05', '2026-01-06', '2026-01-07'].forEach((d) => g.log(id, 15, d));
    const past = cal.view('week', '2026-01-07', '2026-01-19').targets[0];
    assert.deepStrictEqual([past.amount > 45, past.logged, past.left], [true, 45, 0]);
});

test('behind on earlier days of a running week: the work is counted once, split into done and still to do', () => {
    const { g, cal, id } = setup(
        { name: 'Reading', target: 280, deadline: '2026-01-18' },
        '2026-01-05',
    );
    g.log(id, 20, '2026-01-05');
    const NOW = '2026-01-08',
        w = cal.view('week', NOW, NOW).targets[0]; // Thursday, Tuesday and Wednesday missed
    assert.strictEqual(w.logged, 20);
    assert.strictEqual(w.amount, w.logged + w.left); // done + still to do, nothing twice
    const sumPlanned = Object.values(cal.view('week', NOW, NOW).daily)
        .flat()
        .reduce((s, t) => s + t.amount, 0);
    assert.ok(w.amount < sumPlanned); // the carried-over part was removed from the total
});

test('the whole plan shows the progress of each goal against its full target, not the target minus progress', () => {
    const { g, cal, id } = setup(
        { name: 'Books', target: 100, deadline: '2026-12-31' },
        '2026-01-05',
    );
    g.log(id, 30, '2026-01-06');
    const t = cal.view('plan', '2026-01-10', '2026-01-10').targets[0];
    assert.deepStrictEqual([t.amount, t.logged, t.left], [100, 30, 70]);
    g.log(id, 70, '2026-01-09'); // finished goals leave the plan
    assert.strictEqual(cal.view('plan', '2026-01-10', '2026-01-10').targets.length, 0);
});

test('goals can share a deadline, also in an existing database that still has the old unique rule', () => {
    const { Db } = require('../src/db');
    const db = new Db();
    db.sql.exec(
        'DROP TABLE goals; CREATE TABLE goals(id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, priority INTEGER NOT NULL, deadline TEXT NOT NULL UNIQUE, target REAL, notes TEXT, done INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, start TEXT);',
    );
    db.run(
        "INSERT INTO goals(name,type,priority,deadline,created) VALUES('A','checkmark',5,'2026-03-01','2026-01-01')",
    );
    assert.throws(
        () =>
            db.run(
                "INSERT INTO goals(name,type,priority,deadline,created) VALUES('B','checkmark',5,'2026-03-01','2026-01-01')",
            ),
        /UNIQUE/,
    );
    db.migrateGoals();
    db.run(
        "INSERT INTO goals(name,type,priority,deadline,created) VALUES('B','checkmark',5,'2026-03-01','2026-01-01')",
    );
    assert.deepStrictEqual(
        db.all('SELECT name FROM goals ORDER BY id').map((x) => x.name),
        ['A', 'B'],
    );
});
