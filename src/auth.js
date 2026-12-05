const crypto = require('crypto');
const { promisify } = require('util');
const Database = require('better-sqlite3');
const scrypt = promisify(crypto.scrypt);

const PARAMS = { N: 16384, r: 8, p: 1 },
    DAY = 86400000;
const SESSION_MAX = 30 * DAY,
    SESSION_IDLE = 7 * DAY,
    REFRESH = 5 * 60 * 1000;
const NAME_RE = /^[A-Za-z0-9._-]{3,40}$/;

class HttpError extends Error {
    constructor(message, status = 400, extra = {}) {
        super(message);
        this.status = status;
        Object.assign(this, extra);
    }
}

/** scrypt with a random salt per password; parameters are stored with the hash so they can be raised later. */
async function hashPassword(pw) {
    const salt = crypto.randomBytes(16),
        key = await scrypt(pw, salt, 64, PARAMS);
    return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function verifyPassword(pw, stored) {
    const [alg, N, r, p, salt, key] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(key, 'base64');
    return crypto.timingSafeEqual(
        await scrypt(pw, Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p }),
        expected,
    );
}
// Used for unknown usernames so that "no such user" takes as long as "wrong password".
const DUMMY = (() => {
    const salt = Buffer.alloc(16, 7);
    return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${crypto.scryptSync('x', salt, 64, PARAMS).toString('base64')}`;
})();

/** Counts failed logins in a sliding window. */
class LoginLimiter {
    constructor(now = Date.now, window = 15 * 60 * 1000) {
        this.now = now;
        this.window = window;
        this.hits = new Map();
    }
    recent(key) {
        const t = this.now() - this.window,
            list = (this.hits.get(key) || []).filter((x) => x > t);
        this.hits.set(key, list);
        return list;
    }
    /** Seconds until another attempt is allowed (0 = allowed now). */
    retryAfter(key, max) {
        const l = this.recent(key);
        return l.length >= max ? Math.ceil((l[0] + this.window - this.now()) / 1000) : 0;
    }
    fail(key) {
        this.recent(key).push(this.now());
    }
    reset(key) {
        this.hits.delete(key);
    }
}

/** Accounts and sessions live in their own database (auth.db), apart from every user's data. */
class AuthService {
    constructor(file, { now = Date.now } = {}) {
        this.now = now;
        this.limiter = new LoginLimiter(now);
        this.db = new Database(file);
        this.db
            .exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, username_lc TEXT NOT NULL UNIQUE,
        hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY AUTOINCREMENT, token_hash TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, created INTEGER NOT NULL, last_seen INTEGER NOT NULL);`);
    }
    static pub(u) {
        return u && { id: u.id, username: u.username, is_admin: !!u.is_admin };
    }
    hasUsers() {
        return !!this.db.prepare('SELECT 1 x FROM users LIMIT 1').get();
    }
    userExists(id) {
        return !!this.db.prepare('SELECT 1 x FROM users WHERE id=?').get(id);
    }
    listUsers() {
        return this.db
            .prepare('SELECT id, username, is_admin, created FROM users ORDER BY id')
            .all()
            .map((u) => ({ ...u, is_admin: !!u.is_admin }));
    }

    static checkName(name) {
        if (!NAME_RE.test(String(name || '')))
            throw new HttpError('Username: 3 to 40 letters, digits, dot, dash or underscore');
    }
    static checkPassword(pw, username = '') {
        if (typeof pw !== 'string' || pw.length < 10)
            throw new HttpError('Password must have at least 10 characters');
        if (pw.length > 200) throw new HttpError('Password is too long');
        if (pw.toLowerCase() === String(username).toLowerCase())
            throw new HttpError('Password must differ from the username');
    }

    /** firstOnly: succeeds only while no account exists (checked and inserted in one step, so two requests cannot both win). */
    async createUser({ username, password, isAdmin = false, firstOnly = false }) {
        AuthService.checkName(username);
        AuthService.checkPassword(password, username);
        const hash = await hashPassword(password),
            name = username.trim();
        try {
            return this.db.transaction(() => {
                if (firstOnly && this.hasUsers())
                    throw new HttpError('The first account already exists', 403);
                const r = this.db
                    .prepare(
                        'INSERT INTO users(username, username_lc, hash, is_admin, created) VALUES(?,?,?,?,?)',
                    )
                    .run(name, name.toLowerCase(), hash, isAdmin ? 1 : 0, this.now());
                return AuthService.pub(
                    this.db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid),
                );
            })();
        } catch (e) {
            if (/UNIQUE/.test(e.message)) throw new HttpError('That username is already taken');
            throw e;
        }
    }

    startSession(userId) {
        const token = crypto.randomBytes(32).toString('base64url'),
            t = this.now();
        this.db
            .prepare('DELETE FROM sessions WHERE last_seen < ? OR created < ?')
            .run(t - SESSION_IDLE, t - SESSION_MAX);
        this.db
            .prepare(
                'INSERT INTO sessions(token_hash, user_id, created, last_seen) VALUES(?,?,?,?)',
            )
            .run(AuthService.digest(token), userId, t, t);
        return token;
    }
    static digest(token) {
        return crypto.createHash('sha256').update(String(token)).digest('hex');
    }

    async login(username, password, ip = '') {
        const name = String(username || '')
                .trim()
                .toLowerCase(),
            pair = `${ip}|${name}`;
        const wait = Math.max(this.limiter.retryAfter(pair, 5), this.limiter.retryAfter(ip, 20));
        if (wait)
            throw new HttpError(
                `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}.`,
                429,
                { retryAfter: wait },
            );
        const row = this.db.prepare('SELECT * FROM users WHERE username_lc=?').get(name);
        const ok = (await verifyPassword(String(password || ''), row ? row.hash : DUMMY)) && !!row;
        if (!ok) {
            this.limiter.fail(pair);
            this.limiter.fail(ip);
            throw new HttpError('Wrong username or password', 401);
        }
        this.limiter.reset(pair);
        return { token: this.startSession(row.id), user: AuthService.pub(row) };
    }

    /** The user behind a session cookie, or null when it is unknown, too old or idle for too long. */
    sessionUser(token) {
        if (!token) return null;
        const s = this.db
            .prepare(
                'SELECT s.*, u.username, u.is_admin FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?',
            )
            .get(AuthService.digest(token));
        if (!s) return null;
        const t = this.now();
        if (t - s.created > SESSION_MAX || t - s.last_seen > SESSION_IDLE) {
            this.db.prepare('DELETE FROM sessions WHERE id=?').run(s.id);
            return null;
        }
        if (t - s.last_seen > REFRESH)
            this.db.prepare('UPDATE sessions SET last_seen=? WHERE id=?').run(t, s.id);
        return { id: s.user_id, username: s.username, is_admin: !!s.is_admin };
    }
    logout(token) {
        if (token)
            this.db
                .prepare('DELETE FROM sessions WHERE token_hash=?')
                .run(AuthService.digest(token));
    }

    /** Changing a password ends every other session of that user. */
    async changePassword(userId, current, next, keepToken = null) {
        const u = this.db.prepare('SELECT * FROM users WHERE id=?').get(userId);
        if (!u || !(await verifyPassword(String(current || ''), u.hash)))
            throw new HttpError('Your current password is wrong', 403);
        AuthService.checkPassword(next, u.username);
        this.db.prepare('UPDATE users SET hash=? WHERE id=?').run(await hashPassword(next), userId);
        this.db
            .prepare('DELETE FROM sessions WHERE user_id=? AND token_hash != ?')
            .run(userId, keepToken ? AuthService.digest(keepToken) : '');
    }
    async resetPassword(userId, next) {
        const u = this.db.prepare('SELECT * FROM users WHERE id=?').get(userId);
        if (!u) throw new HttpError('Unknown user', 404);
        AuthService.checkPassword(next, u.username);
        this.db.prepare('UPDATE users SET hash=? WHERE id=?').run(await hashPassword(next), userId);
        this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
    }
    deleteUser(userId) {
        const u = this.db.prepare('SELECT * FROM users WHERE id=?').get(userId);
        if (!u) throw new HttpError('Unknown user', 404);
        if (
            u.is_admin &&
            this.db.prepare('SELECT COUNT(*) n FROM users WHERE is_admin=1').get().n <= 1
        )
            throw new HttpError('The last administrator cannot be deleted');
        this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
        this.db.prepare('DELETE FROM users WHERE id=?').run(userId);
    }
}
module.exports = { AuthService, HttpError, hashPassword, verifyPassword, LoginLimiter };
