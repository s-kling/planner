import { api } from '../api.js';
import { h, form, modal, eur, today, days, isoDay } from '../ui.js';
import { editGoal, editEvent, logProgress, statusTag, remove } from '../editors.js';
import { timeline } from '../timeline.js';
import { subscribe } from '../subscribe.js';

const T = today(),
    WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LEVELS = [
    ['day', 'Day'],
    ['week', 'Week'],
    ['month', 'Month'],
    ['year', 'Year'],
    ['plan', 'n-year plan'],
];
let level = 'month',
    date = T;

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const wd = (s) => (new Date(days(s) * 864e5).getUTCDay() + 6) % 7;
const dim = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const monthName = (y, m) =>
    new Date(Date.UTC(y, m, 1)).toLocaleString('en', { month: 'long', timeZone: 'UTC' });
const weekNo = (s) => {
    const thu = days(s) - wd(s) + 3,
        y = new Date(thu * 864e5).getUTCFullYear();
    return Math.floor((thu - days(`${y}-01-01`)) / 7) + 1;
};
const monthDays = (y, m) => {
    const first = iso(y, m, 1),
        off = wd(first),
        n = Math.ceil((off + dim(y, m)) / 7) * 7;
    return Array.from({ length: n }, (_, i) => isoDay(days(first) - off + i));
};
function shift(dir) {
    const d = new Date(date + 'T00:00:00Z');
    if (level === 'day') d.setUTCDate(d.getUTCDate() + dir);
    else if (level === 'week') d.setUTCDate(d.getUTCDate() + 7 * dir);
    else if (level === 'month') d.setUTCMonth(d.getUTCMonth() + dir, 1);
    else d.setUTCFullYear(d.getUTCFullYear() + dir, 0, 1);
    date = d.toISOString().slice(0, 10);
}

/** date -> things on that day (deadlines, starts, events, shopping done, suggested trip, pantry run-outs). */
function collect(goals, events, purchases, shopDate, pantry, refresh) {
    const map = {},
        add = (d, it) => (map[d] ??= []).push(it);
    const toPantry = () => {
        location.hash = '#pantry';
    };
    goals.forEach((g) => {
        add(g.deadline, {
            cls: g.done ? 'done' : g.overdue ? 'bad' : 'goal',
            text: `${g.type === 'checkmark' ? 'Due' : 'Deadline'}: ${g.name}`,
            on: () => editGoal(g, refresh),
        });
        if (g.start)
            add(g.start, {
                cls: 'start',
                text: `Starts: ${g.name}`,
                on: () => editGoal(g, refresh),
            });
    });
    events.forEach((e) =>
        add(e.date, {
            cls: 'event',
            text: e.title + (e.cost ? ` (${e.cost} €)` : ''),
            on: () => editEvent(e, refresh),
            del: () => remove(`/events/${e.id}`, `"${e.title}"`, refresh),
        }),
    );
    purchases.forEach((r) =>
        add(r.date, {
            cls: 'shop',
            text: `${r.store} ${eur(r.total)}`,
            on: () => {
                location.hash = '#finance';
            },
        }),
    ); // receipts
    if (shopDate) add(shopDate, { cls: 'suggest', text: 'Suggested shopping trip', on: toPantry });
    pantry
        .filter((i) => i.stock > 0 && i.runOut)
        .forEach((i) => add(i.runOut, { cls: 'pantry', text: `${i.name} runs out`, on: toPantry }));
    return map;
}
/** Daily target chips from the planner: whole-number amounts, spread over the week by priority. */
const targetChips = (ctx, d) =>
    (ctx.daily[d] || []).map((t) => {
        const seen = d <= T && t.logged != null; // today and earlier: show what was done against the plan
        return {
            cls: seen && d < T && t.logged < t.amount ? 'bad' : 'target',
            text: seen
                ? `${t.name}: ${+t.logged.toFixed(1)}/${t.amount}`
                : `${t.name}: ${t.amount}`,
            on: () => logProgress(ctx.byId[t.goal_id], ctx.refresh),
        };
    });

const eventForm = (d, ctx, done) =>
    form(
        [
            { name: 'title', label: 'New event', required: true },
            { name: 'date', label: 'Date', type: 'date', value: d, required: true },
            { name: 'cost', label: 'Cost in € (optional)', type: 'number' },
        ],
        'Add event',
        async (x) => {
            await api.post('/events', x);
            done();
            ctx.refresh();
        },
    );
const itemList = (items, close) =>
    h(
        'ul',
        { class: 'daylist' },
        items.map((i) =>
            h(
                'li',
                { class: 'row' },
                h(
                    'button',
                    {
                        class: `chip ${i.cls}`,
                        onclick: () => {
                            close();
                            i.on();
                        },
                    },
                    i.text,
                ),
                i.del
                    ? h(
                          'button',
                          {
                              class: 'small ghost',
                              onclick: () => {
                                  close();
                                  i.del();
                              },
                          },
                          'Delete',
                      )
                    : null,
            ),
        ),
    );

function openDay(d, ctx) {
    let dlg;
    const items = [...targetChips(ctx, d), ...(ctx.map[d] || [])];
    dlg = modal(
        `${WD[wd(d)]} ${d}`,
        items.length
            ? itemList(items, () => dlg.close())
            : h('p', { class: 'muted' }, 'Nothing planned.'),
        eventForm(d, ctx, () => dlg.close()),
    );
}
const chip = (it) =>
    h(
        'button',
        {
            class: `chip ${it.cls}`,
            title: it.text,
            onclick: (e) => {
                e.stopPropagation();
                it.on();
            },
        },
        it.text,
    );

function cell(d, ctx, o) {
    const other = o.month != null && Number(d.slice(5, 7)) - 1 !== o.month;
    const tg = o.targets ? targetChips(ctx, d) : [],
        base = ctx.map[d] || [];
    const items = other && o.mini ? [] : o.targets === 'last' ? [...base, ...tg] : [...tg, ...base];
    const open = (e) => {
        e.stopPropagation();
        openDay(d, ctx);
    };
    return h(
        'div',
        {
            class: `day${other ? ' other' : ''}${d === T ? ' today' : ''}`,
            role: 'gridcell',
            onclick: open,
        },
        h(
            'button',
            { 'class': 'dnum', 'aria-label': d, 'onclick': open },
            o.week ? `${WD[wd(d)]} ${Number(d.slice(8))}` : Number(d.slice(8)),
        ),
        o.mini
            ? items.length
                ? h(
                      'span',
                      { class: 'dots' },
                      items.slice(0, 4).map((i) => h('span', { class: `dot ${i.cls}` })),
                  )
                : null
            : [
                  items.slice(0, o.max).map(chip),
                  items.length > o.max
                      ? h('span', { class: 'more' }, `+${items.length - o.max} more`)
                      : null,
              ],
    );
}
const grid = (list, ctx, o) =>
    h(
        'div',
        { class: `cal${o.week ? ' week' : ''}${o.mini ? ' mini' : ''}`, role: 'grid' },
        o.week ? null : WD.map((w) => h('div', { class: 'cal-head' }, o.mini ? w[0] : w)),
        list.map((d) => cell(d, ctx, o)),
    );

/** Daily planning: what to do today, what is scheduled, and quick logging. */
function dayView(d, v, ctx) {
    const byId = Object.fromEntries(ctx.goals.map((g) => [g.id, g]));
    const items = ctx.map[d] || [];
    const th = (cols) =>
        h(
            'tr',
            {},
            cols.map((t) => h('th', {}, t)),
        );
    return h(
        'div',
        { class: 'grid' },
        h(
            'section',
            { class: 'card' },
            h('h3', {}, 'Plan for the day'),
            v.targets.length
                ? h(
                      'table',
                      {},
                      th(['Goal', 'Target', 'Logged', '']),
                      v.targets.map((t) =>
                          h(
                              'tr',
                              {},
                              h('td', {}, t.name, statusTag(ctx.byId[t.goal_id], ctx.refresh)),
                              h('td', { class: 'num' }, +t.amount.toFixed(1)),
                              h('td', { class: 'num' }, +t.logged.toFixed(1)),
                              h(
                                  'td',
                                  {},
                                  h(
                                      'button',
                                      {
                                          class: 'small',
                                          onclick: () => logProgress(byId[t.goal_id], ctx.refresh),
                                      },
                                      'Log',
                                  ),
                              ),
                          ),
                      ),
                  )
                : h('p', { class: 'muted' }, 'No targets for this day.'),
            v.checkpoints.length
                ? [
                      h('h3', {}, 'Due today'),
                      h(
                          'ul',
                          {},
                          v.checkpoints.map((c) => h('li', {}, c.name)),
                      ),
                  ]
                : null,
        ),
        h(
            'section',
            { class: 'card' },
            h('h3', {}, 'Schedule'),
            items.length
                ? itemList(items, () => {})
                : h('p', { class: 'muted' }, 'Nothing scheduled.'),
            eventForm(d, ctx, () => {}),
        ),
    );
}

export async function render(root, refresh) {
    const [v, goals, events, purchases, sug, pantry] = await Promise.all([
        api.get(`/calendar?level=${level}&date=${date}`),
        api.get('/goals'),
        api.get('/events'),
        api.get('/receipts?limit=500'),
        api.get('/suggestion'),
        api.get('/pantry'),
    ]);
    const ctx = {
        map: collect(goals, events, purchases, sug.date, pantry, refresh),
        goals,
        refresh,
        daily: v.daily || {},
        byId: Object.fromEntries(goals.map((g) => [g.id, g])),
    };
    const y = Number(date.slice(0, 4)),
        m = Number(date.slice(5, 7)) - 1;
    const title = {
        day: `${WD[wd(date)]} ${date}`,
        week: `Week ${weekNo(v.start)}: ${v.start} to ${v.end}`,
        month: `${monthName(y, m)} ${y}`,
        year: String(y),
        plan: `Whole plan: ${v.start} to ${v.end}`,
    }[level];
    const overview = h(
        'section',
        { class: 'card' },
        h('h3', {}, 'Goal timeline'),
        timeline(goals, events, (g) => editGoal(g, refresh)),
    );

    const body =
        level === 'day'
            ? dayView(date, v, ctx)
            : level === 'plan'
              ? overview
              : level === 'month'
                ? grid(monthDays(y, m), ctx, { month: m, max: 3, targets: 'last' })
                : level === 'week'
                  ? grid(
                        Array.from({ length: 7 }, (_, i) => isoDay(days(v.start) + i)),
                        ctx,
                        { week: true, max: 99, targets: true },
                    )
                  : h(
                        'div',
                        { class: 'year' },
                        Array.from({ length: 12 }, (_, mo) =>
                            h(
                                'section',
                                { class: 'card' },
                                h(
                                    'button',
                                    {
                                        class: 'ghost small',
                                        onclick: () => {
                                            level = 'month';
                                            date = iso(y, mo, 1);
                                            refresh();
                                        },
                                    },
                                    monthName(y, mo),
                                ),
                                grid(monthDays(y, mo), ctx, { month: mo, mini: true }),
                            ),
                        ),
                    );

    root.append(
        h('h2', {}, `Calendar: plan spans ${v.n} year${v.n > 1 ? 's' : ''}`),
        h(
            'div',
            { class: 'row' },
            LEVELS.map(([l, t]) =>
                h(
                    'button',
                    {
                        class: l === level ? '' : 'ghost',
                        onclick: () => {
                            level = l;
                            refresh();
                        },
                    },
                    t,
                ),
            ),
            level === 'plan'
                ? null
                : [
                      h(
                          'button',
                          {
                              class: 'ghost',
                              onclick: () => {
                                  shift(-1);
                                  refresh();
                              },
                          },
                          'Previous',
                      ),
                      h(
                          'button',
                          {
                              class: 'ghost',
                              onclick: () => {
                                  date = T;
                                  refresh();
                              },
                          },
                          'Today',
                      ),
                      h(
                          'button',
                          {
                              class: 'ghost',
                              onclick: () => {
                                  shift(1);
                                  refresh();
                              },
                          },
                          'Next',
                      ),
                  ],
            h('button', { class: 'ghost', onclick: () => subscribe() }, 'Subscribe'),
            h('h3', { class: 'caltitle' }, title),
        ),
        body,
        h(
            'div',
            { class: 'row legend' },
            [
                ['target', 'Daily target'],
                ['goal', 'Deadline'],
                ['start', 'Goal starts'],
                ['bad', 'Overdue'],
                ['event', 'Event'],
                ['shop', 'Shopping done'],
                ['suggest', 'Suggested trip'],
                ['pantry', 'Runs out'],
            ].map(([c, t]) => h('span', {}, h('span', { class: `dot ${c}` }), ` ${t}`)),
            h('span', { class: 'muted' }, 'Click a day to plan it, or a chip to edit or log.'),
        ),
        level === 'day'
            ? null
            : h(
                  'section',
                  { class: 'card' },
                  h('h3', {}, `Targets, ${level === 'plan' ? 'whole plan' : `this ${level}`}`),
                  v.targets.length || v.checkpoints.length
                      ? h(
                            'ul',
                            {},
                            v.targets.map((t) =>
                                h(
                                    'li',
                                    {},
                                    `${t.name}: ${+t.logged.toFixed(1)} of ${+t.amount.toFixed(1)} done, ${+t.left.toFixed(1)} left `,
                                    statusTag(ctx.byId[t.goal_id], ctx.refresh),
                                ),
                            ),
                            v.checkpoints.map((c) => h('li', {}, `${c.deadline}: ${c.name}`)),
                        )
                      : h('p', { class: 'muted' }, 'No targets in this period.'),
              ),
        level === 'plan' ? null : level === 'day' ? overview : null,
    );
}
