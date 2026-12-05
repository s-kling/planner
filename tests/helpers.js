const { Db } = require('../src/db');
const { SettingsService } = require('../src/services/settings');
const { PantryService } = require('../src/services/pantry');
module.exports = {
    makePantry() {
        const db = new Db(),
            settings = new SettingsService(db);
        return { db, settings, pantry: new PantryService(db, settings) };
    },
    unitId: (db, name) => db.get('SELECT id FROM units WHERE name=?', name).id,
};
