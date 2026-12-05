const { addDays, isDate } = require('../dates');
const { ReceiptCalc } = require('./receipt');
const cents = (x) => Math.round(x * 100) / 100;
const BASE_UNIT = { mass: 'g', volume: 'ml', count: 'piece' };

/** Grocery receipts: a store, a date, items with quantity and price, and discounts per item or for the whole receipt.
 *  Items need not exist beforehand; they are created from what is typed. Each line becomes a purchase (stock, price history, spending). */
class ReceiptService {
    constructor(db, pantry) {
        this.db = db;
        this.pantry = pantry;
    }

    /** Required; spelled like the store was spelled before (case-insensitive match). */
    store(name) {
        const t = String(name || '').trim();
        if (!t) throw new Error('The store name is required');
        const known = this.db.get(
            'SELECT store FROM receipts WHERE lower(store)=lower(?) LIMIT 1',
            t,
        );
        return known ? known.store : t;
    }
    /** The account the money comes from (empty = the default account). */
    account(id) {
        const v = Number(id);
        if (!v) return null;
        if (!this.db.get('SELECT 1 x FROM accounts WHERE id=? AND closed=0', v))
            throw new Error('Unknown account');
        return v;
    }
    findOrCreate(name, unit) {
        const clean = String(name).trim();
        return (
            this.db.get('SELECT * FROM items WHERE lower(name)=lower(?)', clean) ||
            this.pantry.addItem({ name: clean, dimension: unit.dimension, priority: 5 })
        );
    }

    save(receiptId, p) {
        if (!isDate(p.date)) throw new Error('A date is required');
        const store = this.store(p.store),
            lines = (p.lines || []).filter((l) => String(l.name || '').trim());
        if (!lines.length) throw new Error('Add at least one item to the receipt');
        const calc = ReceiptCalc.compute(lines, p);
        const disc = [p.disc_type || null, Number(p.disc_value) > 0 ? Number(p.disc_value) : null],
            account = this.account(p.account_id);
        return this.db.tx(() => {
            const affected = new Set();
            let rid = receiptId;
            if (rid) {
                this.db
                    .all(
                        'SELECT DISTINCT item_id FROM purchases WHERE receipt_id=? AND item_id IS NOT NULL',
                        rid,
                    )
                    .forEach((r) => affected.add(r.item_id));
                this.db.run('DELETE FROM purchases WHERE receipt_id=?', rid);
                this.db.run(
                    'UPDATE receipts SET date=?,store=?,disc_type=?,disc_value=?,note=?,account_id=? WHERE id=?',
                    p.date,
                    store,
                    ...disc,
                    p.note || null,
                    account,
                    rid,
                );
            } else
                rid = this.db.run(
                    'INSERT INTO receipts(date,store,disc_type,disc_value,note,account_id,created) VALUES(?,?,?,?,?,?,?)',
                    p.date,
                    store,
                    ...disc,
                    p.note || null,
                    account,
                    Date.now(),
                ).lastInsertRowid;
            lines.forEach((l, i) => {
                if (l.one_time) {
                    // a one-time purchase: only the money is recorded, no item, stock or price history
                    this.db.run(
                        'INSERT INTO purchases(date,item_id,quantity,total_price,storage,consume_by,receipt_id,gross,disc_type,disc_value,one_time,name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                        p.date,
                        null,
                        Number(l.quantity) > 0 ? Number(l.quantity) : 1,
                        calc.lines[i].net,
                        0,
                        null,
                        rid,
                        calc.lines[i].gross,
                        l.disc_type || null,
                        Number(l.disc_value) > 0 ? Number(l.disc_value) : null,
                        1,
                        String(l.name).trim(),
                    );
                    return;
                }
                const item = this.findOrCreate(l.name, this.pantry.unit(l.unit_id)),
                    base = this.pantry.toBase(item, l.quantity, l.unit_id);
                let by = l.storage ? null : l.consume_by || null;
                if (!l.storage && !by) {
                    const rate = this.pantry.rate(item.id, p.date);
                    if (rate) by = addDays(p.date, Math.round(base / rate));
                }
                this.db.run(
                    'INSERT INTO purchases(date,item_id,quantity,total_price,storage,consume_by,receipt_id,gross,disc_type,disc_value) VALUES(?,?,?,?,?,?,?,?,?,?)',
                    p.date,
                    item.id,
                    base,
                    calc.lines[i].net,
                    l.storage ? 1 : 0,
                    by,
                    rid,
                    calc.lines[i].gross,
                    l.disc_type || null,
                    Number(l.disc_value) > 0 ? Number(l.disc_value) : null,
                );
                affected.add(item.id);
            });
            affected.forEach((id) => this.pantry.rebuild(id));
            this.db.run(
                'DELETE FROM receipts WHERE id NOT IN (SELECT DISTINCT receipt_id FROM purchases WHERE receipt_id IS NOT NULL)',
            );
            return this.get(rid);
        });
    }
    add(p) {
        return this.save(null, p);
    }
    update(id, p) {
        this.get(id);
        return this.save(id, p);
    }
    remove(id) {
        this.get(id);
        this.db.tx(() => {
            const items = this.db
                .all(
                    'SELECT DISTINCT item_id FROM purchases WHERE receipt_id=? AND item_id IS NOT NULL',
                    id,
                )
                .map((r) => r.item_id);
            this.db.run('DELETE FROM purchases WHERE receipt_id=?', id);
            this.db.run('DELETE FROM receipts WHERE id=?', id);
            items.forEach((i) => this.pantry.rebuild(i));
        });
    }

    get(id) {
        const r = this.db.get('SELECT * FROM receipts WHERE id=?', id);
        if (!r) throw new Error('Unknown receipt');
        const lines = this.db
            .all(
                'SELECT p.*, i.name item_name, i.dimension FROM purchases p LEFT JOIN items i ON i.id=p.item_id WHERE p.receipt_id=? ORDER BY p.id',
                id,
            )
            .map((l) => ({
                ...l,
                name: l.item_name || l.name,
                one_time: !!l.one_time,
                gross: l.gross ?? l.total_price,
                net: l.total_price,
                base_unit: BASE_UNIT[l.dimension] || null,
            }));
        const gross = cents(lines.reduce((s, l) => s + l.gross, 0)),
            sub = cents(lines.reduce((s, l) => s + l.net, 0));
        const receiptDiscount = cents(ReceiptCalc.discount(sub, r.disc_type, r.disc_value)),
            total = cents(sub - receiptDiscount);
        return {
            ...r,
            lines,
            gross,
            total,
            receipt_discount: receiptDiscount,
            discount: cents(gross - total),
        };
    }
    list(limit = 100) {
        return this.db
            .all('SELECT id FROM receipts ORDER BY date DESC, id DESC LIMIT ?', limit)
            .map((r) => this.get(r.id));
    }
    /** Receipts saved while the receipt discount was still shared over the items: every item goes back to its own price.
     *  Safe to run any number of times. */
    repair() {
        for (const r of this.db.all('SELECT id FROM receipts WHERE disc_value > 0')) {
            const wrong = this.db
                .all(
                    'SELECT id, item_id, gross, disc_type, disc_value, total_price FROM purchases WHERE receipt_id=?',
                    r.id,
                )
                .map((l) => ({
                    ...l,
                    own: cents(l.gross - ReceiptCalc.discount(l.gross, l.disc_type, l.disc_value)),
                }))
                .filter((l) => l.gross != null && Math.abs(l.total_price - l.own) > 0.004);
            if (!wrong.length) continue;
            this.db.tx(() => {
                wrong.forEach((l) =>
                    this.db.run('UPDATE purchases SET total_price=? WHERE id=?', l.own, l.id),
                );
                [...new Set(wrong.map((l) => l.item_id))]
                    .filter(Boolean)
                    .forEach((id) => this.pantry.rebuild(id));
            });
        }
    }
    /** Known stores, most visited first (for suggestions while typing). */
    stores() {
        return this.db.all(
            'SELECT MIN(store) store, COUNT(*) visits, MAX(date) last FROM receipts GROUP BY lower(store) ORDER BY visits DESC, last DESC',
        );
    }
}
module.exports = { ReceiptService };
