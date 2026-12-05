const DEFAULTS = {
    target_surplus: 0,
    default_account_id: 0,
    trip_cost: 3,
    lead_days: 2,
    horizon_days: 7,
    decay: 0.5,
};

class SettingsService {
    constructor(db) {
        this.db = db;
    }
    get() {
        const out = { ...DEFAULTS };
        this.db.all('SELECT * FROM settings').forEach((r) => {
            if (r.key in DEFAULTS) out[r.key] = Number(r.value);
        });
        return out;
    }
    /** True when the user entered a value (an empty value means "calculate it automatically"). */
    isSet(key) {
        const r = this.db.get('SELECT value FROM settings WHERE key=?', key);
        return !!r && r.value !== '';
    }
    set(values) {
        for (const [k, v] of Object.entries(values)) {
            if (!(k in DEFAULTS)) continue;
            if (v === '' || v == null) {
                this.db.run('DELETE FROM settings WHERE key=?', k);
                continue;
            }
            if (!Number.isFinite(Number(v))) throw new Error(`Setting ${k} must be a number`);
            this.db.run(
                'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
                k,
                String(v),
            );
        }
        return this.get();
    }
}
module.exports = { SettingsService };
