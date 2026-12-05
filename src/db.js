const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS units(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
  dimension TEXT NOT NULL CHECK(dimension IN('mass','volume','count')), factor REAL NOT NULL);
CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, dimension TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 5, weekly_target REAL);
CREATE TABLE IF NOT EXISTS receipts(id INTEGER PRIMARY KEY, date TEXT NOT NULL, store TEXT NOT NULL, disc_type TEXT, disc_value REAL, note TEXT, account_id INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS purchases(id INTEGER PRIMARY KEY, date TEXT NOT NULL, item_id INTEGER,
  quantity REAL NOT NULL, total_price REAL NOT NULL, storage INTEGER NOT NULL DEFAULT 0, consume_by TEXT,
  receipt_id INTEGER, gross REAL, disc_type TEXT, disc_value REAL, one_time INTEGER NOT NULL DEFAULT 0, name TEXT);
CREATE TABLE IF NOT EXISTS batches(id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL, purchase_id INTEGER,
  purchased_on TEXT NOT NULL, qty_initial REAL NOT NULL, qty_left REAL NOT NULL,
  storage INTEGER NOT NULL DEFAULT 0, consume_by TEXT, finished_on TEXT);
CREATE TABLE IF NOT EXISTS consumption_log(id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL, date TEXT NOT NULL, quantity REAL NOT NULL);
CREATE TABLE IF NOT EXISTS price_history(id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL, date TEXT NOT NULL, price_per_base REAL NOT NULL);
CREATE TABLE IF NOT EXISTS goals(id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, priority INTEGER NOT NULL,
  deadline TEXT NOT NULL, target REAL, notes TEXT, done INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, start TEXT);
CREATE TABLE IF NOT EXISTS goal_progress(id INTEGER PRIMARY KEY, goal_id INTEGER NOT NULL, date TEXT NOT NULL, amount REAL NOT NULL);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, title TEXT NOT NULL, date TEXT NOT NULL, cost REAL NOT NULL DEFAULT 0, notes TEXT);
CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, type TEXT NOT NULL, balance REAL NOT NULL DEFAULT 0, as_of TEXT NOT NULL, interest_rate REAL NOT NULL DEFAULT 0,
  ends TEXT, closed INTEGER NOT NULL DEFAULT 0, closed_on TEXT, interest_interval TEXT NOT NULL DEFAULT 'monthly', as_of_at INTEGER);
CREATE TABLE IF NOT EXISTS balance_history(id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, date TEXT NOT NULL, balance REAL NOT NULL, at INTEGER, UNIQUE(account_id, date));
CREATE TABLE IF NOT EXISTS saving_goals(id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount REAL NOT NULL, deadline TEXT NOT NULL, account_id INTEGER, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS flows(id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, period TEXT NOT NULL, start TEXT NOT NULL, end TEXT, account_id INTEGER, to_account_id INTEGER, category TEXT);
CREATE TABLE IF NOT EXISTS transactions(id INTEGER PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, account_id INTEGER, to_account_id INTEGER, category TEXT, note TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS catchups(id INTEGER PRIMARY KEY, goal_id INTEGER NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, amount REAL NOT NULL, base REAL NOT NULL, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;
const TABLES = [
    'units',
    'items',
    'receipts',
    'purchases',
    'batches',
    'consumption_log',
    'price_history',
    'goals',
    'goal_progress',
    'events',
    'accounts',
    'balance_history',
    'saving_goals',
    'flows',
    'transactions',
    'catchups',
    'settings',
];
const UNITS = [
    ['g', 'mass', 1],
    ['kg', 'mass', 1000],
    ['ml', 'volume', 1],
    ['l', 'volume', 1000],
    ['piece', 'count', 1],
    ['pack', 'count', 1],
];

/** Thin wrapper over SQLite: schema, seed data, query helpers, dump/restore. */
class Db {
    constructor(file = ':memory:') {
        this.sql = new Database(file);
        this.sql.exec(SCHEMA);
        const ins = this.sql.prepare(
            'INSERT OR IGNORE INTO units(name,dimension,factor) VALUES(?,?,?)',
        );
        UNITS.forEach((u) => ins.run(...u));
        this.migrate();
    }
    /** Upgrades older files: purchases keep storage/consume_by, goals get a start date, fixed expenses become an expense item. */
    migrate() {
        const has = (t, c) => this.all(`PRAGMA table_info(${t})`).some((x) => x.name === c);
        if (!has('purchases', 'storage')) {
            this.sql.exec(`ALTER TABLE purchases ADD COLUMN storage INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE purchases ADD COLUMN consume_by TEXT;
        UPDATE purchases SET storage=COALESCE((SELECT storage FROM batches WHERE purchase_id=purchases.id),0),
          consume_by=(SELECT consume_by FROM batches WHERE purchase_id=purchases.id);
        INSERT INTO consumption_log(item_id,date,quantity) SELECT item_id,purchased_on,-qty_initial FROM batches WHERE purchase_id IS NULL;`);
        }
        if (!has('goals', 'start')) this.sql.exec('ALTER TABLE goals ADD COLUMN start TEXT');
        this.migrateGoals();
        this.migrateFinance();
        this.migrateReceipts();
        this.migrateLedger();
    }
    /** Goals used to need a unique deadline. Several things can be due on the same day, so older databases are rebuilt without that rule. */
    migrateGoals() {
        const unique = this.all('PRAGMA index_list(goals)').some(
            (i) =>
                i.unique &&
                this.all(`PRAGMA index_info('${i.name}')`).some((c) => c.name === 'deadline'),
        );
        if (!unique) return;
        const cols = this.all('PRAGMA table_info(goals)')
            .map((c) => c.name)
            .join(',');
        this.tx(() =>
            this.sql
                .exec(`CREATE TABLE goals_new(id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, priority INTEGER NOT NULL, deadline TEXT NOT NULL,
      target REAL, notes TEXT, done INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, start TEXT);
      INSERT INTO goals_new(${cols}) SELECT ${cols} FROM goals; DROP TABLE goals; ALTER TABLE goals_new RENAME TO goals;`),
        );
    }
    /** Earlier versions had no receipts: purchases of one day become one receipt at an unknown store. */
    migrateReceipts() {
        if (!this.all('PRAGMA table_info(purchases)').some((c) => c.name === 'receipt_id')) {
            this.sql.exec(
                'ALTER TABLE purchases ADD COLUMN receipt_id INTEGER; ALTER TABLE purchases ADD COLUMN gross REAL; ALTER TABLE purchases ADD COLUMN disc_type TEXT; ALTER TABLE purchases ADD COLUMN disc_value REAL;',
            );
        }
        for (const { date } of this.all(
            'SELECT DISTINCT date FROM purchases WHERE receipt_id IS NULL',
        )) {
            const r = this.run("INSERT INTO receipts(date,store) VALUES(?,'Unknown store')", date);
            this.run(
                'UPDATE purchases SET receipt_id=? WHERE date=? AND receipt_id IS NULL',
                r.lastInsertRowid,
                date,
            );
        }
        this.sql.exec('UPDATE purchases SET gross=total_price WHERE gross IS NULL');
        // one-time purchases have no item: item_id may be empty, and the line keeps its own name
        if (this.all('PRAGMA table_info(purchases)').find((c) => c.name === 'item_id').notnull) {
            this.tx(() =>
                this.sql
                    .exec(`CREATE TABLE purchases_new(id INTEGER PRIMARY KEY, date TEXT NOT NULL, item_id INTEGER, quantity REAL NOT NULL, total_price REAL NOT NULL,
        storage INTEGER NOT NULL DEFAULT 0, consume_by TEXT, receipt_id INTEGER, gross REAL, disc_type TEXT, disc_value REAL, one_time INTEGER NOT NULL DEFAULT 0, name TEXT);
        INSERT INTO purchases_new(id,date,item_id,quantity,total_price,storage,consume_by,receipt_id,gross,disc_type,disc_value)
          SELECT id,date,item_id,quantity,total_price,storage,consume_by,receipt_id,gross,disc_type,disc_value FROM purchases;
        DROP TABLE purchases; ALTER TABLE purchases_new RENAME TO purchases;`),
            );
        }
    }
    /** Columns added later: interest interval and snapshot time on accounts, entry times (to tell same-day entries from the balance), paying account of a receipt. */
    migrateLedger() {
        const add = (table, col, def) => {
            if (!this.all(`PRAGMA table_info(${table})`).some((c) => c.name === col))
                this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
        };
        add('accounts', 'interest_interval', "TEXT NOT NULL DEFAULT 'monthly'");
        add('accounts', 'as_of_at', 'INTEGER');
        add('balance_history', 'at', 'INTEGER');
        add('transactions', 'created', 'INTEGER');
        add('receipts', 'account_id', 'INTEGER');
        add('receipts', 'created', 'INTEGER');
    }
    /** Earlier versions kept one income number, one balance and a simple expenses table; these become accounts and planned items. */
    migrateFinance() {
        const month1 = `${new Date().toISOString().slice(0, 7)}-01`,
            day = new Date().toISOString().slice(0, 10);
        if (this.get("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='expenses'")) {
            this.run(
                "INSERT INTO flows(name,kind,amount,period,start) SELECT name,'expense',amount,period,? FROM expenses",
                month1,
            );
            this.sql.exec('DROP TABLE expenses');
        }
        const old = (k) =>
            Number((this.get('SELECT value FROM settings WHERE key=?', k) || {}).value) || 0;
        if (old('fixed_expenses') > 0)
            this.run(
                "INSERT INTO flows(name,kind,amount,period,start) VALUES('Fixed expenses (migrated)','expense',?,'monthly',?)",
                old('fixed_expenses'),
                month1,
            );
        if (old('income') > 0)
            this.run(
                "INSERT INTO flows(name,kind,amount,period,start) VALUES('Income (migrated)','income',?,'monthly',?)",
                old('income'),
                month1,
            );
        if (old('balance') !== 0 && !this.get('SELECT 1 x FROM accounts'))
            this.run(
                "INSERT INTO accounts(name,type,balance,as_of) VALUES('Main account','checking',?,?)",
                old('balance'),
                day,
            );
        this.run("DELETE FROM settings WHERE key IN ('fixed_expenses','income','balance')");
        if (!this.all('PRAGMA table_info(accounts)').some((c) => c.name === 'ends')) {
            this.sql.exec(
                'ALTER TABLE accounts ADD COLUMN ends TEXT; ALTER TABLE accounts ADD COLUMN closed INTEGER NOT NULL DEFAULT 0; ALTER TABLE accounts ADD COLUMN closed_on TEXT;',
            );
        }
        // every account's current snapshot is the first point of its balance history
        this.sql.exec(
            'INSERT INTO balance_history(account_id,date,balance) SELECT id, as_of, balance FROM accounts WHERE id NOT IN (SELECT account_id FROM balance_history)',
        );
    }
    all(q, ...p) {
        return this.sql.prepare(q).all(...p);
    }
    get(q, ...p) {
        return this.sql.prepare(q).get(...p);
    }
    run(q, ...p) {
        return this.sql.prepare(q).run(...p);
    }
    tx(fn) {
        return this.sql.transaction(fn)();
    }
    dump() {
        return Object.fromEntries(TABLES.map((t) => [t, this.all(`SELECT * FROM ${t}`)]));
    }
    restore(data) {
        if (data.expenses && !data.flows) {
            const start = `${new Date().toISOString().slice(0, 7)}-01`;
            data = {
                ...data,
                flows: data.expenses.map((e) => ({
                    name: e.name,
                    kind: 'expense',
                    amount: e.amount,
                    period: e.period,
                    start,
                })),
            };
        }
        this.tx(() => {
            for (const t of TABLES) {
                this.run(`DELETE FROM ${t}`);
                for (const row of data[t] || []) {
                    const cols = Object.keys(row);
                    this.run(
                        `INSERT INTO ${t}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`,
                        ...Object.values(row),
                    );
                }
            }
        });
        this.migrateFinance(); // backups from older versions: seed balance history
        this.migrateReceipts();
        this.migrateLedger();
    }
}
module.exports = { Db, TABLES };
