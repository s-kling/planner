const PLANNING_DAYS = [
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
    'sunday',
];
const DEFAULTS = {
    target_surplus: 0,
    default_account_id: 0,
    trip_cost: 3,
    lead_days: 2,
    horizon_days: 7,
    decay: 0.5,
    ...Object.fromEntries(PLANNING_DAYS.map((day) => [`plan_hours_${day}`, 24])),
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
    planningHours() {
        const values = this.get();
        return PLANNING_DAYS.map((day) => values[`plan_hours_${day}`]);
    }
    /** True when the user entered a value (an empty value means "calculate it automatically"). */
    isSet(key) {
        const r = this.db.get('SELECT value FROM settings WHERE key=?', key);
        return !!r && r.value !== '';
    }
    set(values) {
        const entries = Object.entries(values).filter(([k]) => k in DEFAULTS);
        for (const [k, v] of entries) {
            if (v === '' || v == null) continue;
            if (!Number.isFinite(Number(v))) throw new Error(`Setting ${k} must be a number`);
            if (k.startsWith('plan_hours_') && (Number(v) < 0 || Number(v) > 24))
                throw new Error('Planning hours must be between 0 and 24 per day');
        }
        const plannedHours = this.get();
        for (const [k, v] of entries) {
            if (k.startsWith('plan_hours_'))
                plannedHours[k] = v === '' || v == null ? DEFAULTS[k] : Number(v);
        }
        if (PLANNING_DAYS.every((day) => plannedHours[`plan_hours_${day}`] === 0))
            throw new Error('At least one day must have planning hours above 0');
        this.db.tx(() => {
            for (const [k, v] of entries) {
                if (v === '' || v == null) {
                    this.db.run('DELETE FROM settings WHERE key=?', k);
                    continue;
                }
                this.db.run(
                    'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
                    k,
                    String(v),
                );
            }
        });
        return this.get();
    }
}
module.exports = { SettingsService, PLANNING_DAYS };
