const fs = require('fs');
const path = require('path');
const express = require('express');
const { Db } = require('./db');
const { buildApp, publicDir } = require('./app');
const { AuthService, HttpError } = require('./auth');

const COOKIE = 'ledger_session',
    MAX_AGE = 30 * 86400;
const parseCookies = (header = '') =>
    Object.fromEntries(
        header
            .split(';')
            .map((c) => {
                const i = c.indexOf('=');
                if (i < 0) return null;
                try {
                    return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1).trim())];
                } catch {
                    return null;
                }
            })
            .filter(Boolean),
    );

/** The real server. Accounts are in data/auth.db; every user's data is in a database of their own (data/users/<id>.db).
 *  A request is answered by the services of the logged-in user's database only. */
function createMultiUserApp({
    dataDir,
    now = Date.now,
    secureCookies = process.env.COOKIE_SECURE === '1',
} = {}) {
    fs.mkdirSync(path.join(dataDir, 'users'), { recursive: true, mode: 0o700 });
    const authFile = path.join(dataDir, 'auth.db'),
        auth = new AuthService(authFile, { now }),
        open = new Map();
    try {
        fs.chmodSync(authFile, 0o600);
    } catch {
        /* best effort */
    }
    const userFile = (id) => path.join(dataDir, 'users', `${Number(id)}.db`); // numeric ids only: no user-supplied path ever reaches the disk
    const forUser = (id) => {
        if (!open.has(id)) {
            const db = new Db(userFile(id));
            try {
                fs.chmodSync(userFile(id), 0o600);
            } catch {
                /* best effort */
            }
            open.set(id, { db, ...buildApp(db, { userId: id }) });
        }
        return open.get(id);
    };
    const token = (req) => parseCookies(req.headers.cookie)[COOKIE];
    const cookie = (req, res, value, age) =>
        res.append(
            'Set-Cookie',
            `${COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secureCookies || req.secure ? '; Secure' : ''}`,
        );

    const app = express();
    app.disable('x-powered-by');
    if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);
    app.use((req, res, next) => {
        res.set({
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'same-origin',
            'Content-Security-Policy':
                "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        });
        if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
        next();
    });
    app.use(express.json({ limit: '10mb' }));

    // The calendar feed cannot log in: it is addressed by user id plus the user's own secret token.
    app.get('/calendar.ics', (req, res) => {
        const id = Number(req.query.u);
        if (!Number.isInteger(id) || !auth.userExists(id))
            return res.status(404).type('text').send('Not found');
        return forUser(id).feedHandler(req, res);
    });

    // Every API call: never cached, and state changes must be same-origin JSON (together with SameSite=Strict this blocks cross-site requests).
    app.use('/api', (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
        const origin = req.get('origin');
        if (origin) {
            let host = null;
            try {
                host = new URL(origin).host;
            } catch {
                /* invalid */
            }
            if (host !== req.get('host'))
                return res.status(403).json({ error: 'Cross-site request blocked' });
        }
        if (!/^application\/json\b/i.test(req.get('content-type') || ''))
            return res.status(415).json({ error: 'JSON only' }); // (DELETE has no body, so look at the header)
        return next();
    });

    const requireLogin = (req, res, next) => {
        const user = auth.sessionUser(token(req));
        if (!user) return res.status(401).json({ error: 'Please log in' });
        req.user = user;
        return next();
    };
    const requireAdmin = (req, res, next) =>
        req.user.is_admin ? next() : res.status(403).json({ error: 'Administrators only' });
    const wrap = (fn) => async (req, res, next) => {
        try {
            res.json((await fn(req, res)) ?? { ok: true });
        } catch (e) {
            if (e.retryAfter) res.set('Retry-After', String(e.retryAfter));
            next(e);
        }
    };

    app.get('/api/auth/status', (req, res) =>
        res.json({ setup: !auth.hasUsers(), user: auth.sessionUser(token(req)) }),
    );
    app.post(
        '/api/auth/setup',
        wrap(async (req, res) => {
            if (auth.hasUsers()) throw new HttpError('The first account already exists', 403);
            const user = await auth.createUser({
                username: req.body.username,
                password: req.body.password,
                isAdmin: true,
                firstOnly: true,
            });
            const legacy = path.join(dataDir, 'planner.db'); // data from before there were accounts goes to the administrator
            if (fs.existsSync(legacy) && !fs.existsSync(userFile(user.id)))
                for (const ext of ['', '-wal', '-shm'])
                    if (fs.existsSync(legacy + ext))
                        fs.renameSync(legacy + ext, userFile(user.id) + ext);
            cookie(req, res, auth.startSession(user.id), MAX_AGE);
            return user;
        }),
    );
    app.post(
        '/api/auth/login',
        wrap(async (req, res) => {
            const { token: t, user } = await auth.login(
                req.body.username,
                req.body.password,
                req.ip,
            );
            cookie(req, res, t, MAX_AGE);
            return user;
        }),
    );
    app.post(
        '/api/auth/logout',
        wrap(async (req, res) => {
            auth.logout(token(req));
            cookie(req, res, '', 0);
        }),
    );
    app.post(
        '/api/auth/password',
        requireLogin,
        wrap(async (req) =>
            auth.changePassword(req.user.id, req.body.current, req.body.next, token(req)),
        ),
    );

    app.use('/api/admin', requireLogin, requireAdmin);
    app.get(
        '/api/admin/users',
        wrap(async (req) => auth.listUsers().map((u) => ({ ...u, me: u.id === req.user.id }))),
    );
    app.post(
        '/api/admin/users',
        wrap(async (req) =>
            auth.createUser({
                username: req.body.username,
                password: req.body.password,
                isAdmin: !!req.body.is_admin,
            }),
        ),
    );
    app.post(
        '/api/admin/users/:id/password',
        wrap(async (req) => auth.resetPassword(Number(req.params.id), req.body.password)),
    );
    app.delete(
        '/api/admin/users/:id',
        wrap(async (req) => {
            const id = Number(req.params.id);
            if (id === req.user.id) throw new HttpError('You cannot delete your own account');
            auth.deleteUser(id);
            if (open.has(id)) {
                open.get(id).db.sql.close();
                open.delete(id);
            }
            for (const ext of ['', '-wal', '-shm']) fs.rmSync(userFile(id) + ext, { force: true });
        }),
    );

    app.use('/api', requireLogin, (req, res, next) => forUser(req.user.id).api(req, res, next));
    app.use(express.static(publicDir));
    app.use((err, req, res, next) =>
        res
            .status(err.status || 400)
            .json({ error: err.status === 413 ? 'That is too large' : err.message }),
    ); // eslint-disable-line no-unused-vars
    return app;
}
module.exports = { createMultiUserApp };
