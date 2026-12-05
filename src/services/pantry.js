const { today, daysBetween, addDays, isDate } = require('../dates');
const ESSENTIAL_DAYS = 3;
const BASE_UNIT = { mass: 'g', volume: 'ml', count: 'piece' };

class ConsumptionPredictor {
    /** values newest first; weight = decay^position, so recent batches count most. */
    static weightedAverage(values, decay = 0.5) {
        let num = 0,
            den = 0;
        values.forEach((v, i) => {
            const w = Math.pow(decay, i);
            num += w * v;
            den += w;
        });
        return den ? num / den : null;
    }
}

class PantryService {
    constructor(db, settings) {
        this.db = db;
        this.settings = settings;
    }

    // ---- units & items ----
    units() {
        return this.db.all('SELECT * FROM units ORDER BY dimension, factor');
    }
    addUnit({ name, dimension, factor }) {
        if (!name || !(Number(factor) > 0))
            throw new Error('Unit needs a name and a factor above 0');
        if (!BASE_UNIT[dimension]) throw new Error('Dimension must be mass, volume or count');
        this.db.run(
            'INSERT INTO units(name,dimension,factor) VALUES(?,?,?)',
            name.trim(),
            dimension,
            Number(factor),
        );
        return this.units();
    }
    unit(id) {
        const u = this.db.get('SELECT * FROM units WHERE id=?', id);
        if (!u) throw new Error('Unknown unit');
        return u;
    }
    addItem({ name, dimension, priority = 5, weekly_target = null }) {
        this.checkItem(name, dimension, priority);
        const r = this.db.run(
            'INSERT INTO items(name,dimension,priority,weekly_target) VALUES(?,?,?,?)',
            name.trim(),
            dimension,
            Number(priority),
            weekly_target ? Number(weekly_target) : null,
        );
        return this.item(r.lastInsertRowid);
    }
    checkItem(name, dimension, priority) {
        if (!name || !BASE_UNIT[dimension]) throw new Error('Item needs a name and a dimension');
        if (!(Number(priority) >= 1 && Number(priority) <= 10))
            throw new Error('Priority must be between 1 and 10');
    }
    updateItem(id, { name, dimension, priority, weekly_target }) {
        const cur = this.item(id);
        this.checkItem(name, dimension, priority);
        const used =
            this.db.get('SELECT 1 x FROM purchases WHERE item_id=?', id) ||
            this.db.get('SELECT 1 x FROM consumption_log WHERE item_id=?', id);
        if (dimension !== cur.dimension && used)
            throw new Error('Measured-in cannot change once the item has purchases or consumption');
        this.db.run(
            'UPDATE items SET name=?,dimension=?,priority=?,weekly_target=? WHERE id=?',
            name.trim(),
            dimension,
            Number(priority),
            weekly_target ? Number(weekly_target) : null,
            id,
        );
        return this.item(id);
    }
    deleteItem(id) {
        this.item(id);
        this.db.tx(() =>
            ['purchases', 'consumption_log', 'batches', 'price_history', 'items'].forEach((t) =>
                this.db.run(`DELETE FROM ${t} WHERE ${t === 'items' ? 'id' : 'item_id'}=?`, id),
            ),
        );
    }
    updateUnit(id, { name, dimension, factor }) {
        this.unit(id);
        if (!name || !BASE_UNIT[dimension] || !(Number(factor) > 0))
            throw new Error('Unit needs a name, a dimension and a factor above 0');
        this.db.run(
            'UPDATE units SET name=?,dimension=?,factor=? WHERE id=?',
            name.trim(),
            dimension,
            Number(factor),
            id,
        );
        return this.units();
    }
    deleteUnit(id) {
        if (Object.values(BASE_UNIT).includes(this.unit(id).name))
            throw new Error('Base units (g, ml, piece) cannot be deleted');
        this.db.run('DELETE FROM units WHERE id=?', id);
        return this.units();
    }
    item(id) {
        const it = this.db.get('SELECT * FROM items WHERE id=?', id);
        if (!it) throw new Error('Unknown item');
        return it;
    }
    stock(itemId) {
        return this.db.get(
            'SELECT COALESCE(SUM(qty_left),0) v FROM batches WHERE item_id=?',
            itemId,
        ).v;
    }
    latestPrice(itemId) {
        const r = this.db.get(
            'SELECT price_per_base FROM price_history WHERE item_id=? ORDER BY date DESC, id DESC LIMIT 1',
            itemId,
        );
        return r ? r.price_per_base : null;
    }
    toBase(item, quantity, unitId) {
        const u = this.unit(unitId);
        if (u.dimension !== item.dimension)
            throw new Error(`${item.name} is measured in ${item.dimension}, not ${u.dimension}`);
        if (!(Number(quantity) > 0)) throw new Error('Quantity must be greater than 0');
        return Number(quantity) * u.factor;
    }

    // ---- purchases & consumption (the logs are the truth; batches and price history are rebuilt from them) ----
    purchase({
        date = today(),
        item_id,
        quantity,
        unit_id,
        total_price,
        storage = false,
        consume_by = null,
        store = 'Unknown store',
    }) {
        const item = this.item(item_id);
        const base = this.toBase(item, quantity, unit_id);
        if (!(Number(total_price) >= 0) || total_price === '' || total_price == null)
            throw new Error('Total price is required');
        let by = consume_by || null;
        if (!storage && !by) {
            const rate = this.rate(item_id, date);
            if (rate) by = addDays(date, Math.round(base / rate));
        }
        const rc = this.db.run('INSERT INTO receipts(date,store) VALUES(?,?)', date, store); // programmatic helper: a one-line receipt
        const p = this.db.run(
            'INSERT INTO purchases(date,item_id,quantity,total_price,storage,consume_by,receipt_id,gross) VALUES(?,?,?,?,?,?,?,?)',
            date,
            item_id,
            base,
            total_price,
            storage ? 1 : 0,
            storage ? null : by,
            rc.lastInsertRowid,
            total_price,
        );
        this.rebuild(item_id);
        return {
            purchase_id: p.lastInsertRowid,
            consume_by: storage ? null : by,
            price_per_base: total_price / base,
        };
    }
    purchases(itemId = null, limit = 200) {
        return this.db
            .all(
                `SELECT p.*, i.name, i.dimension FROM purchases p JOIN items i ON i.id=p.item_id ${itemId ? 'WHERE p.item_id=?' : ''}
      ORDER BY p.date DESC, p.id DESC LIMIT ?`,
                ...(itemId ? [Number(itemId)] : []),
                limit,
            )
            .map((p) => ({
                ...p,
                base_unit: BASE_UNIT[p.dimension],
                price_per_base: p.quantity ? p.total_price / p.quantity : null,
            }));
    }
    updatePurchase(
        id,
        { date, quantity, unit_id, total_price, storage = false, consume_by = null },
    ) {
        const cur = this.db.get('SELECT * FROM purchases WHERE id=?', id);
        if (!cur) throw new Error('Unknown purchase');
        const base = this.toBase(this.item(cur.item_id), quantity, unit_id);
        if (!isDate(date) || !(Number(total_price) >= 0) || total_price === '')
            throw new Error('Date and total price are required');
        this.db.run(
            'UPDATE purchases SET date=?,quantity=?,total_price=?,storage=?,consume_by=? WHERE id=?',
            date,
            base,
            total_price,
            storage ? 1 : 0,
            storage ? null : consume_by || null,
            id,
        );
        this.rebuild(cur.item_id);
    }
    deletePurchase(id) {
        const cur = this.db.get('SELECT * FROM purchases WHERE id=?', id);
        if (!cur) throw new Error('Unknown purchase');
        this.db.run('DELETE FROM purchases WHERE id=?', id);
        this.db.run(
            'DELETE FROM receipts WHERE id NOT IN (SELECT DISTINCT receipt_id FROM purchases WHERE receipt_id IS NOT NULL)',
        );
        this.rebuild(cur.item_id);
    }

    /** Removes quantity from the oldest batches first (FIFO). */
    consume({ date = today(), item_id, quantity, unit_id }) {
        const base = this.toBase(this.item(item_id), quantity, unit_id);
        return this.consumeBase(item_id, base, date);
    }
    consumeBase(itemId, base, date) {
        if (base > this.stock(itemId) + 1e-9)
            throw new Error('Not enough stock to consume that amount');
        this.db.run(
            'INSERT INTO consumption_log(item_id,date,quantity) VALUES(?,?,?)',
            itemId,
            date,
            base,
        );
        this.rebuild(itemId);
        return { stock: this.stock(itemId) };
    }
    /** Direct correction: "actually 80 g left". Increases are logged as negative consumption. */
    setStock({ item_id, quantity, unit_id, date = today() }) {
        const item = this.item(item_id);
        const target = Number(quantity) === 0 ? 0 : this.toBase(item, quantity, unit_id);
        const diff = target - this.stock(item_id);
        if (diff < 0) return this.consumeBase(item_id, -diff, date);
        if (diff > 0) {
            this.db.run(
                'INSERT INTO consumption_log(item_id,date,quantity) VALUES(?,?,?)',
                item_id,
                date,
                -diff,
            );
            this.rebuild(item_id);
        }
        return { stock: this.stock(item_id) };
    }
    consumption(itemId = null, limit = 200) {
        return this.db
            .all(
                `SELECT c.*, i.name, i.dimension FROM consumption_log c JOIN items i ON i.id=c.item_id ${itemId ? 'WHERE c.item_id=?' : ''}
      ORDER BY c.date DESC, c.id DESC LIMIT ?`,
                ...(itemId ? [Number(itemId)] : []),
                limit,
            )
            .map((c) => ({ ...c, base_unit: BASE_UNIT[c.dimension] }));
    }
    updateConsumption(id, { date, quantity, unit_id }) {
        const cur = this.db.get('SELECT * FROM consumption_log WHERE id=?', id);
        if (!cur) throw new Error('Unknown entry');
        if (!isDate(date)) throw new Error('Date is required');
        const base = this.toBase(this.item(cur.item_id), quantity, unit_id);
        this.db.run(
            'UPDATE consumption_log SET date=?, quantity=? WHERE id=?',
            date,
            cur.quantity < 0 ? -base : base,
            id,
        );
        this.rebuild(cur.item_id);
    }
    deleteConsumption(id) {
        const cur = this.db.get('SELECT * FROM consumption_log WHERE id=?', id);
        if (!cur) throw new Error('Unknown entry');
        this.db.run('DELETE FROM consumption_log WHERE id=?', id);
        this.rebuild(cur.item_id);
    }

    /** Replays purchases and consumption in date order to recreate batches, finish dates and price history. */
    rebuild(itemId) {
        this.db.tx(() => {
            this.db.run('DELETE FROM batches WHERE item_id=?', itemId);
            this.db.run('DELETE FROM price_history WHERE item_id=?', itemId);
            const events = [
                ...this.db
                    .all('SELECT * FROM purchases WHERE item_id=?', itemId)
                    .map((p) => ({ ...p, kind: 0 })),
                ...this.db
                    .all('SELECT * FROM consumption_log WHERE item_id=?', itemId)
                    .map((c) => ({ ...c, kind: 1 })),
            ].sort((a, b) => a.date.localeCompare(b.date) || a.kind - b.kind || a.id - b.id);
            for (const e of events) {
                if (e.kind === 0) {
                    this.db.run(
                        'INSERT INTO batches(item_id,purchase_id,purchased_on,qty_initial,qty_left,storage,consume_by) VALUES(?,?,?,?,?,?,?)',
                        itemId,
                        e.id,
                        e.date,
                        e.quantity,
                        e.quantity,
                        e.storage,
                        e.consume_by,
                    );
                    this.db.run(
                        'INSERT INTO price_history(item_id,date,price_per_base) VALUES(?,?,?)',
                        itemId,
                        e.date,
                        e.total_price / e.quantity,
                    );
                } else if (e.quantity < 0) {
                    this.db.run(
                        'INSERT INTO batches(item_id,purchased_on,qty_initial,qty_left,storage) VALUES(?,?,?,?,1)',
                        itemId,
                        e.date,
                        -e.quantity,
                        -e.quantity,
                    );
                } else {
                    let left = e.quantity;
                    for (const b of this.db.all(
                        'SELECT * FROM batches WHERE item_id=? AND qty_left>0 ORDER BY purchased_on, id',
                        itemId,
                    )) {
                        if (left <= 1e-9) break;
                        const take = Math.min(b.qty_left, left),
                            rest = b.qty_left - take;
                        this.db.run(
                            'UPDATE batches SET qty_left=?, finished_on=? WHERE id=?',
                            rest,
                            rest <= 1e-9 ? e.date : null,
                            b.id,
                        );
                        left -= take;
                    }
                }
            }
        });
    }

    // ---- prediction ----
    /** Predicted consumption in base units per day, or null when nothing is known. */
    rate(itemId, now = today()) {
        const finished = this.db.all(
            'SELECT * FROM batches WHERE item_id=? AND finished_on IS NOT NULL ORDER BY finished_on DESC, id DESC',
            itemId,
        );
        const rates = finished.map(
            (b) => b.qty_initial / Math.max(1, daysBetween(b.purchased_on, b.finished_on)),
        );
        const cur = this.db.get(
            'SELECT * FROM batches WHERE item_id=? AND finished_on IS NULL AND qty_left<qty_initial ORDER BY purchased_on DESC, id DESC',
            itemId,
        );
        if (cur && daysBetween(cur.purchased_on, now) >= 1)
            rates.unshift((cur.qty_initial - cur.qty_left) / daysBetween(cur.purchased_on, now));
        const avg = ConsumptionPredictor.weightedAverage(rates, this.settings.get().decay);
        if (avg) return avg;
        const t = this.item(itemId).weekly_target;
        return t ? t / 7 : null;
    }

    overview(now = today()) {
        const s = this.settings.get();
        return this.db.all('SELECT * FROM items ORDER BY name').map((it) => {
            const stock = this.stock(it.id),
                rate = this.rate(it.id, now);
            const hasBatches = !!this.db.get('SELECT 1 x FROM batches WHERE item_id=?', it.id);
            const runOut = stock <= 0 ? now : rate ? addDays(now, Math.floor(stock / rate)) : null;
            const flagged =
                stock <= 0
                    ? !!(hasBatches || it.weekly_target)
                    : !!(runOut && daysBetween(now, runOut) <= s.lead_days);
            const price = this.latestPrice(it.id);
            return {
                ...it,
                base_unit: BASE_UNIT[it.dimension],
                stock,
                rate,
                runOut,
                flagged,
                price_per_base: price,
            };
        });
    }

    /** Reactive shopping suggestion that tries to stay inside the budget. Budget is spent in item-priority order:
     *  first every item's essentials (ESSENTIAL_DAYS of use), then top-ups towards the full horizon.
     *  The last affordable item is bought in a reduced quantity instead of being dropped. */
    suggest(budget = null, now = today()) {
        const horizon = this.settings.get().horizon_days;
        const lines = this.overview(now)
            .filter((o) => o.flagged)
            .map((o) => {
                const last = this.db.get(
                    'SELECT qty_initial FROM batches WHERE item_id=? ORDER BY id DESC LIMIT 1',
                    o.id,
                );
                const round = (x) => (o.dimension === 'count' ? Math.ceil(x) : x);
                const need = Math.max(
                    0,
                    round(o.rate ? o.rate * horizon - o.stock : last ? last.qty_initial : 0),
                );
                const essential = o.rate
                    ? Math.min(need, Math.max(0, round(o.rate * ESSENTIAL_DAYS - o.stock)))
                    : need;
                return {
                    item_id: o.id,
                    name: o.name,
                    dimension: o.dimension,
                    priority: o.priority,
                    base_unit: o.base_unit,
                    price_per_base: o.price_per_base,
                    runOut: o.runOut,
                    wanted: need,
                    essential,
                    quantity: 0,
                };
            })
            .filter((l) => l.wanted > 0)
            .sort((a, b) => b.priority - a.priority);

        let remaining = budget == null ? Infinity : budget;
        const buy = (l, want) => {
            let q = want;
            if (l.price_per_base && q * l.price_per_base > remaining + 1e-9) {
                const afford = remaining / l.price_per_base;
                q = l.dimension === 'count' ? Math.floor(afford) : Math.floor(afford / 10) * 10;
            }
            q = Math.max(0, q);
            l.quantity += q;
            remaining -= q * (l.price_per_base || 0);
        };
        lines.forEach((l) => buy(l, l.essential));
        lines.forEach((l) => buy(l, l.wanted - l.quantity));

        lines.forEach((l) => {
            l.cost = l.quantity * (l.price_per_base || 0);
            l.partial = l.quantity > 0 && l.quantity < l.wanted - 1e-9;
        });
        const items = lines.filter((l) => l.quantity > 0),
            trimmed = lines.filter((l) => l.quantity === 0);
        const total = items.reduce((t, l) => t + l.cost, 0);
        const dates = this.overview(now)
            .filter((o) => o.flagged)
            .map((o) => o.runOut)
            .filter(Boolean)
            .sort();
        return {
            date: dates[0] || null,
            items,
            trimmed,
            total,
            budget,
            withinBudget: budget == null || total <= budget + 1e-9,
            fullCost: lines.reduce((t, l) => t + l.wanted * (l.price_per_base || 0), 0),
        };
    }

    priceHistory() {
        return this.db.all('SELECT id,name,dimension FROM items ORDER BY name').map((it) => ({
            ...it,
            base_unit: BASE_UNIT[it.dimension],
            history: this.db.all(
                'SELECT date, price_per_base FROM price_history WHERE item_id=? ORDER BY date, id',
                it.id,
            ),
        }));
    }
}
module.exports = { PantryService, ConsumptionPredictor, BASE_UNIT };
