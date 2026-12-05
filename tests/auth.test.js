const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMultiUserApp } = require('../src/multiuser');
const { hashPassword, verifyPassword, LoginLimiter, AuthService } = require('../src/auth');
const { Db } = require('../src/db');

const PW = 'correct horse battery';

async function start(opts = {}) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
    if (opts.legacy) {
        const db = new Db(path.join(dataDir, 'planner.db'));
        db.run(
            "INSERT INTO goals(name,type,priority,deadline,created) VALUES('Old goal','checkmark',5,'2030-01-01','2026-01-01')",
        );
        db.sql.close();
    }
    const clock = { t: Date.now() };
    const server = createMultiUserApp({ dataDir, now: () => clock.t }).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const client = () => {
        // a browser: keeps its session cookie
        let jar = '';
        const call = async (method, url, body, headers = {}) => {
            const res = await fetch(base + url, {
                method,
                redirect: 'manual',
                headers: {
                    'Content-Type': 'application/json',
                    ...(jar ? { Cookie: jar } : {}),
                    ...headers,
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            for (const c of res.headers.getSetCookie()) {
                const kv = c.split(';')[0];
                jar = kv.endsWith('=') ? '' : kv;
            }
            let json = null;
            try {
                json = await res.json();
            } catch {
                /* not json */
            }
            return { status: res.status, body: json, res };
        };
        return Object.assign(call, { jar: () => jar });
    };
    return { dataDir, clock, base, client, stop: () => server.close() };
}

test('passwords: salted scrypt hashes, verify, and a wrong password fails', async () => {
    const a = await hashPassword(PW),
        b = await hashPassword(PW);
    assert.notStrictEqual(a, b); // random salt
    assert.match(a, /^scrypt\$16384\$8\$1\$/);
    assert.ok(await verifyPassword(PW, a));
    assert.ok(!(await verifyPassword('wrong password!', a)));
    assert.ok(!(await verifyPassword(PW, 'plaintext')));
    assert.throws(() => AuthService.checkPassword('short'), /10 characters/);
    assert.throws(() => AuthService.checkName('a b'), /Username/);
});

test('login limiter: five misses lock one user, the window then expires', () => {
    let t = 0;
    const l = new LoginLimiter(() => t, 1000);
    for (let i = 0; i < 5; i++) l.fail('k');
    assert.ok(l.retryAfter('k', 5) > 0);
    assert.strictEqual(l.retryAfter('other', 5), 0);
    t = 1001;
    assert.strictEqual(l.retryAfter('k', 5), 0);
});

test('first run: no account yet, the first account becomes administrator, and only the first', async () => {
    const s = await start(),
        anon = s.client();
    try {
        assert.deepStrictEqual((await anon('GET', '/api/auth/status')).body, {
            setup: true,
            user: null,
        });
        assert.strictEqual((await anon('GET', '/api/goals')).status, 401);
        assert.strictEqual(
            (await anon('POST', '/api/auth/setup', { username: 'ab', password: PW })).status,
            400,
        );
        const made = await anon('POST', '/api/auth/setup', { username: 'Admin', password: PW });
        assert.deepStrictEqual(made.body, { id: 1, username: 'Admin', is_admin: true });
        const cookie = made.res.headers.get('set-cookie');
        assert.match(cookie, /HttpOnly/);
        assert.match(cookie, /SameSite=Strict/);
        assert.strictEqual((await anon('GET', '/api/goals')).status, 200); // set-up logs the new admin in
        assert.strictEqual(
            (await s.client()('POST', '/api/auth/setup', { username: 'other', password: PW }))
                .status,
            403,
        );
        assert.ok(
            fs.existsSync(path.join(s.dataDir, 'auth.db')) &&
                fs.existsSync(path.join(s.dataDir, 'users', '1.db')),
        );
        const raw = fs.readFileSync(path.join(s.dataDir, 'auth.db')).toString('latin1');
        assert.ok(!raw.includes(PW)); // no plain-text password on disk
    } finally {
        s.stop();
    }
});

test('login: generic error, lockout after five misses, recovery after the window, logout ends the session', async () => {
    const s = await start(),
        admin = s.client();
    try {
        await admin('POST', '/api/auth/setup', { username: 'Admin', password: PW });
        const c = s.client();
        const wrongUser = await c('POST', '/api/auth/login', { username: 'nobody', password: PW }),
            wrongPw = await c('POST', '/api/auth/login', {
                username: 'admin',
                password: 'nope nope nope',
            });
        assert.deepStrictEqual([wrongUser.status, wrongPw.status], [401, 401]);
        assert.strictEqual(wrongUser.body.error, wrongPw.body.error); // does not reveal which usernames exist
        for (let i = 0; i < 4; i++)
            await c('POST', '/api/auth/login', { username: 'admin', password: 'nope nope nope' }); // five misses in all
        const locked = await c('POST', '/api/auth/login', { username: 'admin', password: PW });
        assert.strictEqual(locked.status, 429); // even the right password is refused while locked
        assert.ok(Number(locked.res.headers.get('retry-after')) > 0);
        s.clock.t += 16 * 60 * 1000;
        const ok = await c('POST', '/api/auth/login', { username: 'ADMIN', password: PW }); // usernames are not case sensitive
        assert.strictEqual(ok.status, 200);
        assert.strictEqual((await c('GET', '/api/goals')).status, 200);
        await c('POST', '/api/auth/logout', {});
        assert.strictEqual((await c('GET', '/api/goals')).status, 401);
    } finally {
        s.stop();
    }
});

test('every user has a database of their own, and sees only their own data', async () => {
    const s = await start(),
        a = s.client(),
        b = s.client();
    try {
        await a('POST', '/api/auth/setup', { username: 'Admin', password: PW });
        assert.strictEqual(
            (
                await a('POST', '/api/admin/users', {
                    username: 'bob',
                    password: 'bobs long password',
                })
            ).status,
            200,
        );
        assert.strictEqual(
            (
                await b('POST', '/api/auth/login', {
                    username: 'bob',
                    password: 'bobs long password',
                })
            ).status,
            200,
        );
        await a('POST', '/api/goals', {
            name: 'Admin goal',
            type: 'checkmark',
            priority: 5,
            deadline: '2030-01-01',
        });
        await b('POST', '/api/goals', {
            name: 'Bob goal',
            type: 'checkmark',
            priority: 5,
            deadline: '2030-01-01',
        });
        await b('POST', '/api/accounts', { name: 'Bob bank', type: 'checking', balance: 5 });
        assert.deepStrictEqual(
            (await a('GET', '/api/goals')).body.map((g) => g.name),
            ['Admin goal'],
        );
        assert.deepStrictEqual(
            (await b('GET', '/api/goals')).body.map((g) => g.name),
            ['Bob goal'],
        );
        assert.strictEqual((await a('GET', '/api/accounts')).body.length, 0);
        assert.deepStrictEqual(
            fs
                .readdirSync(path.join(s.dataDir, 'users'))
                .filter((f) => f.endsWith('.db'))
                .sort(),
            ['1.db', '2.db'],
        );
        const own = new Db(path.join(s.dataDir, 'users', '2.db'));
        assert.deepStrictEqual(
            own.all('SELECT name FROM goals').map((g) => g.name),
            ['Bob goal'],
        );
    } finally {
        s.stop();
    }
});

test('only administrators manage accounts; roles, reset, delete and the last-admin rule', async () => {
    const s = await start(),
        a = s.client(),
        b = s.client();
    try {
        await a('POST', '/api/auth/setup', { username: 'Admin', password: PW });
        const bob = (
            await a('POST', '/api/admin/users', { username: 'bob', password: 'bobs long password' })
        ).body;
        assert.strictEqual(
            (await a('POST', '/api/admin/users', { username: 'BOB', password: 'another long one' }))
                .status,
            400,
        ); // taken
        await b('POST', '/api/auth/login', { username: 'bob', password: 'bobs long password' });
        assert.strictEqual((await b('GET', '/api/admin/users')).status, 403);
        assert.strictEqual(
            (
                await b('POST', '/api/admin/users', {
                    username: 'eve',
                    password: 'evil long password',
                })
            ).status,
            403,
        );
        assert.deepStrictEqual(
            (await a('GET', '/api/admin/users')).body.map((u) => [u.username, u.is_admin, u.me]),
            [
                ['Admin', true, true],
                ['bob', false, false],
            ],
        );
        assert.strictEqual((await a('DELETE', '/api/admin/users/1')).status, 400); // not yourself
        await a('POST', `/api/admin/users/${bob.id}/password`, { password: 'a new long password' }); // reset ends bob's sessions
        assert.strictEqual((await b('GET', '/api/goals')).status, 401);
        assert.strictEqual(
            (
                await b('POST', '/api/auth/login', {
                    username: 'bob',
                    password: 'bobs long password',
                })
            ).status,
            401,
        );
        assert.strictEqual(
            (
                await b('POST', '/api/auth/login', {
                    username: 'bob',
                    password: 'a new long password',
                })
            ).status,
            200,
        );
        await b('POST', '/api/goals', {
            name: 'x',
            type: 'checkmark',
            priority: 5,
            deadline: '2030-01-01',
        });
        assert.strictEqual((await a('DELETE', `/api/admin/users/${bob.id}`)).status, 200);
        assert.strictEqual((await b('GET', '/api/goals')).status, 401);
        assert.ok(!fs.existsSync(path.join(s.dataDir, 'users', `${bob.id}.db`))); // their data is gone with them
        assert.strictEqual(
            (
                await a('POST', '/api/admin/users', {
                    username: 'second',
                    password: 'second long password',
                    is_admin: true,
                })
            ).status,
            200,
        );
    } finally {
        s.stop();
    }
});

test('changing the password ends other sessions and needs the current one', async () => {
    const s = await start(),
        laptop = s.client(),
        phone = s.client();
    try {
        await laptop('POST', '/api/auth/setup', { username: 'Admin', password: PW });
        await phone('POST', '/api/auth/login', { username: 'admin', password: PW });
        assert.strictEqual(
            (
                await laptop('POST', '/api/auth/password', {
                    current: 'wrong wrong wrong',
                    next: 'brand new password',
                })
            ).status,
            403,
        );
        assert.strictEqual(
            (await laptop('POST', '/api/auth/password', { current: PW, next: 'short' })).status,
            400,
        );
        assert.strictEqual(
            (
                await laptop('POST', '/api/auth/password', {
                    current: PW,
                    next: 'brand new password',
                })
            ).status,
            200,
        );
        assert.strictEqual((await laptop('GET', '/api/goals')).status, 200); // this session stays
        assert.strictEqual((await phone('GET', '/api/goals')).status, 401); // the other one is ended
        assert.strictEqual(
            (
                await s.client()('POST', '/api/auth/login', {
                    username: 'admin',
                    password: 'brand new password',
                })
            ).status,
            200,
        );
    } finally {
        s.stop();
    }
});

test('sessions expire when idle; cross-site and non-JSON writes are refused; security headers are set', async () => {
    const s = await start(),
        a = s.client();
    try {
        await a('POST', '/api/auth/setup', { username: 'Admin', password: PW });
        const host = new URL(s.base).host;
        assert.strictEqual(
            (
                await a(
                    'POST',
                    '/api/goals',
                    { name: 'x', type: 'checkmark', priority: 5, deadline: '2030-01-01' },
                    { Origin: 'https://evil.example' },
                )
            ).status,
            403,
        );
        assert.strictEqual(
            (
                await a(
                    'POST',
                    '/api/goals',
                    { name: 'x', type: 'checkmark', priority: 5, deadline: '2030-01-01' },
                    { Origin: `http://${host}` },
                )
            ).status,
            200,
        );
        assert.strictEqual(
            (await a('POST', '/api/goals', undefined, { 'Content-Type': 'text/plain' })).status,
            415,
        );
        const page = await fetch(s.base + '/');
        assert.strictEqual(page.status, 200);
        assert.strictEqual(page.headers.get('x-frame-options'), 'DENY');
        assert.strictEqual(page.headers.get('x-content-type-options'), 'nosniff');
        assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
        assert.strictEqual(page.headers.get('x-powered-by'), null);
        assert.strictEqual(
            (await a('GET', '/api/goals')).res.headers.get('cache-control'),
            'no-store',
        );
        s.clock.t += 8 * 86400000; // a week without use
        assert.strictEqual((await a('GET', '/api/goals')).status, 401);
    } finally {
        s.stop();
    }
});

test('data from before accounts existed is handed to the first administrator', async () => {
    const s = await start({ legacy: true }),
        a = s.client();
    try {
        await a('POST', '/api/auth/setup', { username: 'Admin', password: PW });
        assert.deepStrictEqual(
            (await a('GET', '/api/goals')).body.map((g) => g.name),
            ['Old goal'],
        );
        assert.ok(!fs.existsSync(path.join(s.dataDir, 'planner.db')));
    } finally {
        s.stop();
    }
});

test('calendar feed: no login, but the user id and the secret token are both needed', async () => {
    const s = await start(),
        a = s.client(),
        b = s.client(),
        anon = s.client();
    try {
        await a('POST', '/api/auth/setup', { username: 'Admin', password: PW });
        await a('POST', '/api/admin/users', { username: 'bob', password: 'bobs long password' });
        await b('POST', '/api/auth/login', { username: 'bob', password: 'bobs long password' });
        await a('POST', '/api/goals', {
            name: 'Admin deadline',
            type: 'checkmark',
            priority: 5,
            deadline: '2030-01-01',
        });
        const { path: p } = (await a('GET', '/api/feed')).body,
            today = '&days=3650&today=2029-12-20';
        assert.match(p, /^\/calendar\.ics\?u=1&token=/);
        const ok = await anon('GET', p + today);
        assert.strictEqual(ok.status, 200);
        assert.match(ok.res.headers.get('content-type'), /text\/calendar/);
        const bobPath = (await b('GET', '/api/feed')).body.path;
        assert.strictEqual((await anon('GET', p.replace('u=1', 'u=2') + today)).status, 404); // admin's token does not open bob's calendar
        assert.strictEqual((await anon('GET', '/calendar.ics?u=1&token=wrong')).status, 404);
        assert.strictEqual(
            (await anon('GET', '/calendar.ics?token=' + bobPath.split('token=')[1])).status,
            404,
        ); // the id is required
        assert.strictEqual((await anon('GET', '/calendar.ics?u=abc&token=x')).status, 404);
    } finally {
        s.stop();
    }
});
