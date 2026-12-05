const { addDays, today } = require('../dates');
const { ReceiptCalc } = require('./receipt');
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const monthsBetween = (a, b) =>
    (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 +
    Number(b.slice(5, 7)) -
    Number(a.slice(5, 7));

/** Price statistics from receipts. Every price is what was really paid per base unit (g, ml, piece), discounts included. */
class GroceryStats {
    constructor(db, settings) {
        this.db = db;
        this.settings = settings;
    }

    rows() {
        return this.db
            .all(
                `SELECT p.date, p.item_id, p.quantity, p.total_price, p.receipt_id, r.store, i.name, i.dimension
      FROM purchases p JOIN receipts r ON r.id=p.receipt_id JOIN items i ON i.id=p.item_id ORDER BY p.date, p.id`,
            )
            .filter((r) => r.quantity > 0 && r.total_price > 0)
            .map((r) => ({ ...r, price: r.total_price / r.quantity }));
    }
    /** Newest price counts most: recency-weighted average of the last three prices (oldest first in). */
    weighted(prices) {
        const last = prices.slice(-3).reverse(),
            decay = this.settings.get().decay;
        const w = last.map((_, k) => Math.pow(decay, k));
        return last.reduce((s, p, k) => s + p * w[k], 0) / w.reduce((a, b) => a + b, 0);
    }

    /** Chain-linked price index (first month = 100). Only price changes of the same item at the same store count,
     *  so switching stores or buying different things does not look like inflation. */
    static chainIndex(rows) {
        const months = new Map();
        for (const r of rows) {
            const m = r.date.slice(0, 7),
                key = `${r.item_id}|${r.store.toLowerCase()}`;
            if (!months.has(m)) months.set(m, new Map());
            const cell = months.get(m).get(key) || { sum: 0, n: 0 };
            cell.sum += r.price;
            cell.n += 1;
            months.get(m).set(key, cell);
        }
        const out = [];
        let index = 100,
            prev = null;
        for (const m of [...months.keys()].sort()) {
            const cur = new Map([...months.get(m)].map(([k, c]) => [k, c.sum / c.n]));
            if (prev) {
                const logs = [...cur]
                    .filter(([k]) => prev.has(k))
                    .map(([k, p]) => Math.log(p / prev.get(k)));
                if (logs.length) index *= Math.exp(mean(logs));
            }
            out.push({ month: m, value: index });
            prev = cur;
        }
        return out;
    }
    /** Yearly rate from an index series; needs at least 3 months between the first and last point. */
    static annual(series) {
        if (series.length < 2) return null;
        const span = monthsBetween(series[0].month, series.at(-1).month);
        return span < 3
            ? null
            : (Math.pow(series.at(-1).value / series[0].value, 12 / span) - 1) * 100;
    }
    static last12(series) {
        if (!series.length) return null;
        const last = series.at(-1),
            older = series.filter((s) => monthsBetween(s.month, last.month) >= 12).at(-1);
        return older ? (last.value / older.value - 1) * 100 : null;
    }

    /** item -> store (lowercase) -> {store, prices: [oldest..newest]} */
    pairs(rows) {
        const map = new Map();
        for (const r of rows) {
            if (!map.has(r.item_id)) map.set(r.item_id, new Map());
            const stores = map.get(r.item_id),
                key = r.store.toLowerCase();
            if (!stores.has(key)) stores.set(key, { store: r.store, points: [] });
            stores.get(key).points.push({ date: r.date, price: r.price });
        }
        return map;
    }

    stats() {
        const rows = this.rows(),
            pairs = this.pairs(rows),
            series = this.constructor.chainIndex(rows);
        const byReceipt = new Map();
        for (const r of this.db.all(
            'SELECT r.id, r.store, r.date, r.disc_type, r.disc_value, COALESCE(SUM(p.total_price),0) total FROM receipts r JOIN purchases p ON p.receipt_id=r.id AND p.one_time=0 GROUP BY r.id',
        )) {
            byReceipt.set(r.id, {
                ...r,
                total: r.total - ReceiptCalc.discount(r.total, r.disc_type, r.disc_value),
            }); // what was really paid
        }

        // store price level: for items bought in several stores, how much dearer than the cheapest store (mean over shared items)
        const ratios = new Map();
        for (const stores of pairs.values()) {
            if (stores.size < 2) continue;
            const price = new Map(
                    [...stores].map(([k, s]) => [k, this.weighted(s.points.map((p) => p.price))]),
                ),
                best = Math.min(...price.values());
            for (const [k, p] of price) {
                if (!ratios.has(k)) ratios.set(k, []);
                ratios.get(k).push(p / best);
            }
        }
        const stores = new Map();
        for (const r of byReceipt.values()) {
            const k = r.store.toLowerCase(),
                s = stores.get(k) || { store: r.store, visits: 0, spent: 0, last_visit: '' };
            s.visits += 1;
            s.spent += r.total;
            if (r.date > s.last_visit) s.last_visit = r.date;
            stores.set(k, s);
        }
        const storeList = [...stores]
            .map(([k, s]) => ({
                ...s,
                avg_visit: s.spent / s.visits,
                compared: (ratios.get(k) || []).length,
                level: ratios.has(k) ? (mean(ratios.get(k)) - 1) * 100 : null,
            }))
            .sort((a, b) => b.visits - a.visits);

        const items = [];
        for (const [id, st] of pairs) {
            const all = rows.filter((r) => r.item_id === id),
                idx = this.constructor.chainIndex(all);
            items.push({
                id,
                name: all[0].name,
                dimension: all[0].dimension,
                purchases: all.length,
                stores: st.size,
                latest: all.at(-1).price,
                change_pct: idx.length > 1 ? (idx.at(-1).value / idx[0].value - 1) * 100 : null,
                annual_pct: this.constructor.annual(idx),
            });
        }
        const first = series[0];
        return {
            receipts: byReceipt.size,
            spent: [...byReceipt.values()].reduce((s, r) => s + r.total, 0),
            inflation: {
                annual: this.constructor.annual(series),
                since_start:
                    series.length > 1 ? (series.at(-1).value / first.value - 1) * 100 : null,
                last12: this.constructor.last12(series),
                months: series.length > 1 ? monthsBetween(first.month, series.at(-1).month) : 0,
                index: series,
            },
            stores: storeList,
            items: items.sort((a, b) => a.name.localeCompare(b.name)),
        };
    }

    /** Price development of one item: one line per store. */
    item(id) {
        const rows = this.rows().filter((r) => r.item_id === Number(id));
        if (!rows.length) throw new Error('No receipts for this item yet');
        const stores = [...this.pairs(rows).get(rows[0].item_id).values()].map((s) => ({
            store: s.store,
            points: s.points,
            purchases: s.points.length,
            latest: s.points.at(-1).price,
            average: mean(s.points.map((p) => p.price)),
            recent: this.weighted(s.points.map((p) => p.price)),
            change_pct:
                s.points.length > 1 ? (s.points.at(-1).price / s.points[0].price - 1) * 100 : null,
        }));
        const best = Math.min(...stores.map((s) => s.recent));
        return {
            id: rows[0].item_id,
            name: rows[0].name,
            dimension: rows[0].dimension,
            stores: stores
                .map((s) => ({ ...s, best: s.recent === best }))
                .sort((a, b) => a.recent - b.recent),
        };
    }

    /** What you usually buy in a week (last four weeks / 4), used when nothing is running low. */
    usualWeek(now = today()) {
        return this.db
            .all(
                `SELECT p.item_id, i.name, SUM(p.quantity) q FROM purchases p JOIN items i ON i.id=p.item_id
      WHERE p.date BETWEEN ? AND ? GROUP BY p.item_id`,
                addDays(now, -27),
                now,
            )
            .map((r) => ({ item_id: r.item_id, name: r.name, quantity: r.q / 4 }));
    }

    /** Cheapest way to buy `wanted` [{item_id,name,quantity}] using as few stores as sensible. For 1..maxStores stores the cheapest set is
     *  found (every item at the cheapest store of the set); every extra visit costs `trip_cost`. A price a store was never seen with is
     *  estimated at the dearest known price, so no saving is promised where nothing is known. */
    recommend(wanted, basis = 'shopping list', maxStores = 3) {
        const tripCost = this.settings.get().trip_cost,
            rows = this.rows(),
            pairs = this.pairs(rows);
        const visits = new Map();
        for (const r of this.db.all(
            'SELECT store, COUNT(*) n FROM receipts GROUP BY lower(store) ORDER BY n DESC LIMIT 8',
        ))
            visits.set(r.store, r.n);
        const stores = [...visits.keys()];
        if (!wanted.length || !stores.length)
            return { basis, items: wanted.length, tripCost, plans: [], recommended: null };
        const known = (id, store) => {
            const s = pairs.get(id) && pairs.get(id).get(store.toLowerCase());
            return s ? this.weighted(s.points.map((p) => p.price)) : null;
        };
        const dearest = (id) => Math.max(0, ...stores.map((s) => known(id, s) ?? 0));
        const unit = (id, store) => known(id, store) ?? dearest(id);
        const unpriced = wanted.filter((w) => !dearest(w.item_id)).map((w) => w.name);
        const plan = (set) => {
            const by = new Map(set.map((s) => [s, []]));
            for (const w of wanted) {
                const best = set.reduce(
                    (b, s) => (unit(w.item_id, s) < unit(w.item_id, b) ? s : b),
                    set[0],
                );
                by.get(best).push({
                    item_id: w.item_id,
                    name: w.name,
                    dimension: (
                        this.db.get('SELECT dimension FROM items WHERE id=?', w.item_id) || {}
                    ).dimension,
                    quantity: w.quantity,
                    unit_price: unit(w.item_id, best),
                    cost: w.quantity * unit(w.item_id, best),
                    estimated: known(w.item_id, best) == null,
                });
            }
            const list = [...by]
                .filter(([, it]) => it.length)
                .map(([store, items]) => ({
                    store,
                    items,
                    subtotal: items.reduce((s, i) => s + i.cost, 0),
                }))
                .sort((a, b) => b.subtotal - a.subtotal);
            const total = list.reduce((s, p) => s + p.subtotal, 0);
            return {
                stores: list,
                total,
                trips: list.length,
                net: total + tripCost * list.length,
                estimated: list.reduce((s, p) => s + p.items.filter((i) => i.estimated).length, 0),
            };
        };
        const combos = (arr, k) =>
            k === 0
                ? [[]]
                : arr.flatMap((x, i) =>
                      combos(arr.slice(i + 1), k - 1).map((rest) => [x, ...rest]),
                  );
        const plans = [];
        for (let k = 1; k <= Math.min(maxStores, stores.length); k++) {
            const best = combos(stores, k)
                .map(plan)
                .sort((a, b) => a.net - b.net)[0];
            if (!plans.length || best.trips > plans.at(-1).trips) plans.push(best); // a plan that needs no more stores than a cheaper-by-fewer one is a duplicate
        }
        const recommended = plans.reduce((b, p, i) => (p.net < plans[b].net - 1e-9 ? i : b), 0);
        const usual = plan([stores[0]]);
        return {
            basis,
            items: wanted.length,
            tripCost,
            plans,
            recommended,
            usual: { store: stores[0], total: usual.total },
            unpriced,
            saving: usual.total - plans[recommended].total,
            saving_net: usual.net - plans[recommended].net,
        };
    }
}
module.exports = { GroceryStats };
