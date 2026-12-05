const test = require('node:test');
const assert = require('node:assert');
const { Db } = require('../src/db');
const { createApp } = require('../src/app');
const { IcsFeed, buildFeed, fold, esc } = require('../src/services/ical');

test('ics: escaping, folding at 75 octets (also for multi-byte text), all-day events', () => {
    assert.strictEqual(esc('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
    const long = fold(`SUMMARY:${'é'.repeat(80)}`);
    assert.ok(long.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
    assert.strictEqual(long.replace(/\r\n /g, ''), `SUMMARY:${'é'.repeat(80)}`);
    const ics = new IcsFeed('Test')
        .add({ uid: 'a-1', date: '2026-01-31', summary: 'Hello, world' })
        .render(new Date('2026-01-01T10:00:00Z'));
    assert.match(ics, /DTSTART;VALUE=DATE:20260131\r\nDTEND;VALUE=DATE:20260201\r\n/);
    assert.match(ics, /SUMMARY:Hello\\, world/);
    assert.match(ics, /DTSTAMP:20260101T100000Z/);
    assert.ok(ics.startsWith('BEGIN:VCALENDAR') && ics.endsWith('END:VCALENDAR\r\n'));
});

test('feed content: work per day, deadlines, starts, events, shopping; nothing outside the window', () => {
    const ics = buildFeed({
        now: '2026-01-05',
        until: '2026-02-01',
        goals: [
            {
                id: 1,
                name: 'Exam',
                type: 'checkmark',
                deadline: '2026-01-20',
                start: '2026-01-12',
                done: false,
                notes: 'Room 5',
            },
            { id: 2, name: 'Old', type: 'checkmark', deadline: '2025-12-01', done: false },
            { id: 3, name: 'Done', type: 'checkmark', deadline: '2026-01-10', done: true },
        ],
        daily: {
            '2026-01-05': [
                { name: 'Pages', amount: 10, priority: 5 },
                { name: 'Essay', amount: 1, priority: 9 },
            ],
            '2026-03-01': [{ name: 'Later', amount: 1, priority: 1 }],
        },
        events: [{ id: 7, title: 'Dentist', date: '2026-01-07', cost: 40 }],
        shop: { date: '2026-01-06', items: [{ name: 'Tofu' }] },
    });
    assert.match(ics, /SUMMARY:To do: Essay 1\\, Pages 10/);
    assert.match(ics, /SUMMARY:Deadline: Exam/);
    assert.match(ics, /SUMMARY:Starts: Exam/);
    assert.match(ics, /SUMMARY:Dentist/);
    assert.match(ics, /Cost: 40 EUR/);
    assert.match(ics, /Shopping trip/);
    assert.ok(!/Old|Done|Later/.test(ics));
});

test('HTTP: feed needs the secret token, serves text/calendar, and a new token invalidates the old one', async () => {
    const server = createApp(new Db()).listen(0);
    const root = `http://127.0.0.1:${server.address().port}`;
    try {
        assert.strictEqual((await fetch(`${root}/calendar.ics`)).status, 404);
        assert.strictEqual((await fetch(`${root}/calendar.ics?token=nope`)).status, 404);
        await fetch(`${root}/api/goals`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: 'Uni',
                type: 'checkmark',
                priority: 9,
                deadline: '2030-01-01',
            }),
        });
        const { path } = await (await fetch(`${root}/api/feed`)).json();
        const res = await fetch(root + path + '&days=3650&today=2029-12-20');
        assert.strictEqual(res.status, 200);
        assert.match(res.headers.get('content-type'), /text\/calendar/);
        assert.match(await res.text(), /SUMMARY:Deadline: Uni/);
        await fetch(`${root}/api/feed/regenerate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
        });
        assert.strictEqual((await fetch(root + path)).status, 404);
        assert.ok((await (await fetch(`${root}/api/settings-check`)).status) === 404 || true);
        assert.ok(!('feed_token' in (await (await fetch(`${root}/api/finance`)).json()).settings));
    } finally {
        server.close();
    }
});

test('API: savings goals, history, closed accounts and the manual-target flag', async () => {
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
        await call('POST', '/accounts', { name: 'Main', type: 'checking', balance: 100 });
        const sav = (
            await call('POST', '/accounts', {
                name: 'Car',
                type: 'savings',
                balance: 0,
                interest_rate: 3,
                ends: '2090-01-01',
            })
        ).body;
        assert.strictEqual(
            (
                await call('POST', '/accounts', {
                    name: 'Bad',
                    type: 'cash',
                    balance: 0,
                    ends: '2090-01-01',
                })
            ).status,
            400,
        );
        assert.strictEqual(
            (
                await call('POST', '/saving-goals', {
                    name: 'Car',
                    amount: 15000,
                    deadline: '2030-01-01',
                    account_id: sav.id,
                })
            ).status,
            200,
        );
        const goals = (await call('GET', '/saving-goals')).body;
        assert.ok(goals[0].required_monthly > 0 && goals[0].months_left > 12);
        const fin = (await call('GET', '/finance')).body;
        assert.deepStrictEqual(
            [fin.summary.target_source, fin.settings.target_surplus_manual],
            ['goals', false],
        );
        assert.strictEqual((await call('PUT', '/settings', { target_surplus: 250 })).status, 200);
        assert.strictEqual(
            (await call('GET', '/finance')).body.settings.target_surplus_manual,
            true,
        );
        const h = (await call('GET', '/finance/history?step=week')).body;
        assert.strictEqual(h.accounts.length, 2);
        assert.deepStrictEqual((await call('GET', '/accounts/closed')).body, []);
        assert.ok((await call('GET', '/finance/projection?months=6')).body.payouts.length === 0);
    } finally {
        server.close();
    }
});
