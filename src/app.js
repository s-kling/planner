const express = require('express');
const path = require('path');
const { today, addDays } = require('./dates');
const { SettingsService } = require('./services/settings');
const { GoalService, EventService, CalendarService } = require('./services/goals');
const { PantryService } = require('./services/pantry');
const { ReceiptService } = require('./services/receipts');
const { GroceryStats } = require('./services/grocery');
const { FinanceService } = require('./services/finance');
const { buildFeed, FeedService } = require('./services/ical');
const {
    AccountService,
    FlowService,
    TransactionService,
    SavingsGoalService,
} = require('./services/ledger');

function buildApp(db, { userId = null } = {}) {
    const settings = new SettingsService(db),
        goals = new GoalService(db),
        events = new EventService(db);
    const pantry = new PantryService(db, settings),
        accounts = new AccountService(db),
        flows = new FlowService(db),
        transactions = new TransactionService(db),
        savingGoals = new SavingsGoalService(db);
    const finance = new FinanceService(db, settings, {
        accounts,
        flows,
        transactions,
        goals: savingGoals,
    });
    const calendar = new CalendarService(goals, events, () => settings.planningHours()),
        feed = new FeedService(db);
    const receipts = new ReceiptService(db, pantry),
        grocery = new GroceryStats(db, settings);
    receipts.repair();
    const now = (req) => req.query.today || today(); // ?today= lets tests/dev simulate a date
    const budget = (n) => finance.summary(n).weeklyBudget;
    const id = (req) => Number(req.params.id);

    const api = express.Router();
    const route = (method, p, fn) =>
        api[method](p, (req, res) => res.json(fn(req) ?? { ok: true }));

    route('get', '/dashboard', (r) => {
        const n = now(r),
            all = goals.list(n),
            horizon = addDays(n, 30);
        const plans = Object.fromEntries(
            ['day', 'week', 'month', 'year', 'plan'].map((l) => [l, calendar.view(l, n, n)]),
        );
        const active = all.filter((g) => !g.done && g.started),
            outlook = finance.projection(12, n);
        const coming = [
            ...events
                .between(n, horizon)
                .map((e) => ({ date: e.date, kind: 'event', title: e.title, cost: e.cost })),
            ...active
                .filter((g) => g.deadline <= horizon)
                .map((g) => ({ date: g.deadline, kind: 'deadline', title: g.name })),
            ...all
                .filter((g) => g.upcoming && g.start && g.start <= horizon)
                .map((g) => ({ date: g.start, kind: 'start', title: g.name })),
        ]
            .sort((a, b) => a.date.localeCompare(b.date))
            .slice(0, 8);
        return {
            today: n,
            goals: active.slice(0, 8),
            upcoming: all.filter((g) => g.upcoming).slice(0, 3),
            plans,
            week: plans.week,
            coming,
            stats: {
                active: active.length,
                behind: active.filter((g) => g.status === 'behind').length,
                upcoming: all.filter((g) => g.upcoming).length,
                done: all.filter((g) => g.done).length,
            },
            outlook: {
                start: outlook.start,
                totals: outlook.months.map((m) => ({ month: m.month, total: m.total })),
                warnings: outlook.warnings,
            },
            suggestion: pantry.suggest(budget(n), n),
            finance: finance.summary(n),
        };
    });
    route('get', '/feed', () => ({
        token: feed.token(),
        path: `/calendar.ics?${userId ? `u=${userId}&` : ''}token=${feed.token()}`,
    }));
    route('post', '/feed/regenerate', () => {
        feed.regenerate();
    });
    route('get', '/accounts/closed', () => accounts.all().filter((a) => a.closed));
    route('get', '/saving-goals', (r) => finance.savingsGoals(now(r)));
    route('post', '/saving-goals', (r) => savingGoals.add(r.body));
    route('put', '/saving-goals/:id', (r) => savingGoals.update(id(r), r.body));
    route('delete', '/saving-goals/:id', (r) => savingGoals.remove(id(r)));
    route('get', '/finance/history', (r) =>
        finance.history(now(r), { from: r.query.from, step: r.query.step }),
    );
    route('get', '/accounts/:id/ledger', (r) =>
        finance.ledger(id(r), now(r), {
            days: r.query.days === undefined ? 120 : Number(r.query.days),
        }),
    );
    route('get', '/accounts', (r) => finance.accountBalances(now(r)));
    route('post', '/accounts', (r) => accounts.add(r.body));
    route('put', '/accounts/:id', (r) => accounts.update(id(r), r.body));
    route('delete', '/accounts/:id', (r) => accounts.remove(id(r)));
    route('get', '/flows', (r) => flows.list(now(r)));
    route('post', '/flows', (r) => flows.add(r.body));
    route('put', '/flows/:id', (r) => flows.update(id(r), r.body));
    route('delete', '/flows/:id', (r) => flows.remove(id(r)));
    route('get', '/transactions', (r) => transactions.list(Number(r.query.limit) || 200));
    route('post', '/transactions', (r) => transactions.add(r.body));
    route('put', '/transactions/:id', (r) => transactions.update(id(r), r.body));
    route('delete', '/transactions/:id', (r) => transactions.remove(id(r)));
    route('get', '/finance/projection', (r) =>
        finance.projection(Number(r.query.months) || 12, now(r)),
    );
    route('get', '/goals', (r) => goals.list(now(r)));
    route('post', '/goals/priority', (r) => goals.priorityStep(r.body, now(r)));
    route('post', '/goals', (r) =>
        r.body.placement
            ? goals.addRanked(r.body, r.body.placement, now(r))
            : goals.add(r.body, now(r)),
    );
    route('post', '/goals/:id/progress', (r) =>
        goals.log(id(r), r.body.amount, r.body.date || now(r)),
    );
    route('post', '/goals/:id/complete', (r) => goals.complete(id(r)));
    route('delete', '/goals/:id', (r) => goals.remove(id(r)));
    route('get', '/events', (r) =>
        events.between(r.query.from || '0000-01-01', r.query.to || '9999-12-31'),
    );
    route('post', '/events', (r) => events.add(r.body));
    route('delete', '/events/:id', (r) => events.remove(id(r)));
    route('get', '/calendar', (r) =>
        calendar.view(r.query.level || 'week', r.query.date || now(r), now(r)),
    );

    route('get', '/receipts', (r) => receipts.list(Number(r.query.limit) || 100));
    route('post', '/receipts', (r) => receipts.add(r.body));
    route('put', '/receipts/:id', (r) => receipts.update(id(r), r.body));
    route('delete', '/receipts/:id', (r) => receipts.remove(id(r)));
    route('get', '/stores', () => receipts.stores());
    route('get', '/grocery/stats', () => grocery.stats());
    route('get', '/grocery/items/:id', (r) => grocery.item(id(r)));
    route('get', '/grocery/recommendation', (r) => {
        const n = now(r),
            list = pantry
                .suggest(budget(n), n)
                .items.map((i) => ({ item_id: i.item_id, name: i.name, quantity: i.quantity }));
        return list.length
            ? grocery.recommend(list, 'your shopping list')
            : grocery.recommend(grocery.usualWeek(n), 'your usual week');
    });
    route('get', '/units', () => pantry.units());
    route('post', '/units', (r) => pantry.addUnit(r.body));
    route('get', '/pantry', (r) => pantry.overview(now(r)));
    route('post', '/items', (r) => pantry.addItem(r.body));
    route('post', '/purchases', (r) => pantry.purchase(r.body));
    route('post', '/consumption', (r) => pantry.consume(r.body));
    route('post', '/stock', (r) => pantry.setStock(r.body));
    route('get', '/suggestion', (r) => pantry.suggest(budget(now(r)), now(r)));
    route('get', '/prices', () => pantry.priceHistory());

    route('get', '/finance', (r) => ({
        summary: finance.summary(now(r)),
        settings: { ...settings.get(), target_surplus_manual: settings.isSet('target_surplus') },
    }));
    route('put', '/settings', (r) => settings.set(r.body));
    route('get', '/export', () => db.dump());
    route('post', '/import', (r) => db.restore(r.body));

    route('get', '/goals/:id', (r) => goals.get(id(r), now(r)));
    route('post', '/goals/:id/catchup', (r) => goals.catchUp(id(r), r.body, now(r)));
    route('delete', '/catchups/:id', (r) => goals.removeCatchup(id(r)));
    route('put', '/goals/:id', (r) => goals.update(id(r), r.body, now(r)));
    route('get', '/goals/:id/progress', (r) => goals.progressEntries(id(r)));
    route('put', '/progress/:id', (r) => goals.updateProgress(id(r), r.body));
    route('delete', '/progress/:id', (r) => goals.removeProgress(id(r)));
    route('put', '/events/:id', (r) => events.update(id(r), r.body));
    route('put', '/items/:id', (r) => pantry.updateItem(id(r), r.body));
    route('delete', '/items/:id', (r) => pantry.deleteItem(id(r)));
    route('put', '/units/:id', (r) => pantry.updateUnit(id(r), r.body));
    route('delete', '/units/:id', (r) => pantry.deleteUnit(id(r)));
    route('get', '/purchases', (r) =>
        pantry.purchases(r.query.item_id, Number(r.query.limit) || 200),
    );
    route('put', '/purchases/:id', (r) => pantry.updatePurchase(id(r), r.body));
    route('delete', '/purchases/:id', (r) => pantry.deletePurchase(id(r)));
    route('get', '/consumption', (r) =>
        pantry.consumption(r.query.item_id, Number(r.query.limit) || 200),
    );
    route('put', '/consumption/:id', (r) => pantry.updateConsumption(id(r), r.body));
    route('delete', '/consumption/:id', (r) => pantry.deleteConsumption(id(r)));

    // Read-only calendar subscription (Google / Apple Calendar). Protected by the secret token in the address.
    const feedHandler = (req, res) => {
        if (!feed.valid(req.query.token)) return res.status(404).type('text').send('Not found');
        const n = now(req),
            until = addDays(n, Math.min(365, Math.max(7, Number(req.query.days) || 90)));
        res.set('Content-Type', 'text/calendar; charset=utf-8')
            .set('Content-Disposition', 'inline; filename="ledger.ics"')
            .send(
                buildFeed({
                    goals: goals.list(n),
                    daily: calendar.daily(n, until),
                    events: events.between(n, until),
                    shop: pantry.suggest(budget(n), n),
                    now: n,
                    until,
                }),
            );
    };
    return { api, feedHandler };
}

const errorHandler = (err, req, res, next) =>
    res.status(err.status || 400).json({ error: err.message }); // eslint-disable-line no-unused-vars
const publicDir = path.join(__dirname, '..', 'public');

/** One user, no login: used by the tests and for local scripts. The real server is createMultiUserApp (src/multiuser.js). */
function createApp(db) {
    const { api, feedHandler } = buildApp(db),
        app = express();
    app.use(express.json({ limit: '10mb' }));
    app.get('/calendar.ics', feedHandler);
    app.use('/api', api);
    app.use(express.static(publicDir));
    app.use(errorHandler);
    return app;
}
module.exports = { createApp, buildApp, errorHandler, publicDir };
