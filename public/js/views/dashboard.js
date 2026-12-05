import { api } from '../api.js';
import { h, eur, qty, days } from '../ui.js';
import { statusTag } from '../editors.js';

const NS = 'http://www.w3.org/2000/svg';
const fmt = (n) => +n.toFixed(1);
const dimOf = (u) => (u === 'piece' ? 'count' : u === 'g' ? 'mass' : 'volume');
const pctOf = (a, b) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0);
const bar = (pct, cls = '') =>
    h('div', { class: `bar ${cls}` }, h('span', { style: `width:${pct}%` }));

function spark(values, w = 150, ht = 34) {
    const min = Math.min(...values),
        max = Math.max(...values),
        x = (i) => (i / Math.max(1, values.length - 1)) * w;
    const y = (v) => (max === min ? ht / 2 : ht - 3 - ((v - min) / (max - min)) * (ht - 6));
    const line = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${ht}`);
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', ht);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = `<polygon points="0,${ht} ${line} ${w},${ht}" fill="currentColor" opacity=".18"/><polyline points="${line}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
    return svg;
}

/** One plan period: completion ring, what is left per goal, and what else falls in the period. */
function planCard(label, v) {
    const open = v.targets.filter((t) => t.amount > 0);
    const done = open.length
        ? Math.round(
              (open.reduce((s, t) => s + (t.amount - t.left) / t.amount, 0) / open.length) * 100,
          )
        : null;
    const rows = [...open].sort((a, b) => b.amount - b.logged - (a.amount - a.logged));
    const pills = [
        [v.checkpoints.length, 'deadline'],
        [v.events.length, 'event'],
        [v.starts.length, 'start'],
    ]
        .filter(([n]) => n)
        .map(([n, t]) => h('span', { class: 'pill' }, `${n} ${t}${n > 1 ? 's' : ''}`));
    return h(
        'section',
        { class: 'card dcard' },
        h(
            'div',
            { class: 'dh' },
            h(
                'div',
                {},
                h('div', { class: 'eyebrow' }, label),
                h(
                    'div',
                    { class: 'muted small' },
                    v.start === v.end ? v.start : `${v.start} to ${v.end}`,
                ),
            ),
            done == null
                ? null
                : h(
                      'div',
                      {
                          class: 'ring',
                          style: `--p:${done}`,
                          title: `${done}% of planned work done`,
                      },
                      h('div', { class: 'ring-in mono' }, `${done}%`),
                  ),
        ),
        rows.length
            ? rows.slice(0, 4).map((t) => {
                  const left = t.left; // what is still to do, not total minus logged (missed work is already planned later)
                  return h(
                      'div',
                      { class: 'trow' },
                      h(
                          'div',
                          { class: 'tname' },
                          t.name,
                          h(
                              'div',
                              { class: 'muted small mono' },
                              `${fmt(t.logged)} of ${fmt(t.amount)}`,
                          ),
                      ),
                      h(
                          'div',
                          { class: `mono tleft${left ? '' : ' ok'}` },
                          left ? `${fmt(left)} left` : 'done',
                      ),
                      bar(pctOf(t.amount - t.left, t.amount)),
                  );
              })
            : h('p', { class: 'muted' }, 'No work planned.'),
        rows.length > 4 ? h('p', { class: 'muted small' }, `+${rows.length - 4} more goals`) : null,
        pills.length ? h('div', { class: 'chips' }, pills) : null,
    );
}

const rel = (today, date) => {
    const n = days(date) - days(today);
    return n === 0
        ? 'today'
        : n === 1
          ? 'tomorrow'
          : n === -1
            ? 'yesterday'
            : n > 0
              ? `in ${n} d`
              : `${-n} d ago`;
};

function goalRow(g, today, refresh) {
    const done = g.type === 'checkmark' ? null : pctOf(g.progress, g.target);
    const elapsed = pctOf(days(today) - days(g.begin), days(g.deadline) - days(g.begin));
    return h(
        'div',
        { class: 'grow' },
        h(
            'div',
            { class: 'ghead' },
            h('strong', {}, g.name),
            h('span', { class: 'muted small' }, g.type),
            statusTag(g, refresh),
            g.overdue
                ? h('span', { class: 'tag bad' }, 'overdue')
                : g.atRisk
                  ? h('span', { class: 'tag warn' }, 'at risk')
                  : null,
        ),
        bar(done ?? elapsed, done == null ? 'time' : ''),
        h(
            'div',
            { class: 'gmeta mono' },
            h(
                'span',
                {},
                done == null
                    ? `due ${g.deadline}, ${elapsed}% of time used`
                    : `${fmt(g.progress)} of ${g.target}${g.type === 'recurring' ? ' this week' : ''} (${done}%)`,
            ),
            h('span', {}, g.overdue ? 'past deadline' : `${g.daysLeft} d left`),
        ),
    );
}

export async function render(root, refresh) {
    const d = await api.get('/dashboard');
    const s = d.suggestion,
        f = d.finance,
        p = d.plans,
        st = d.stats,
        totals = [d.outlook.start, ...d.outlook.totals.map((m) => m.total)];
    const next = d.coming[0],
        over = s.budget != null && s.total > s.budget + 0.005;
    const long = new Date(d.today + 'T00:00:00Z').toLocaleDateString('en-GB', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
    });
    const kpi = (lbl, val, note, extra) =>
        h(
            'div',
            { class: 'kpi' },
            h('div', { class: 'lbl' }, lbl),
            h('div', { class: 'val' }, val),
            h('div', { class: 'note' }, note),
            extra,
        );

    root.append(
        h(
            'section',
            { class: 'hero' },
            h('h2', {}, long),
            h('p', { class: 'sub' }, 'Your plan, your goals and your money at a glance.'),
            h(
                'div',
                { class: 'kpis' },
                kpi(
                    'Net worth',
                    eur(f.netWorth),
                    `${eur(totals.at(-1))} in 12 months`,
                    spark(totals),
                ),
                kpi(
                    'Month surplus',
                    eur(f.projectedSurplus),
                    f.onTrack
                        ? `on track for ${eur(f.target_surplus)}`
                        : `behind the ${eur(f.target_surplus)} target`,
                ),
                kpi(
                    'Shopping budget',
                    eur(f.weeklyBudget),
                    s.items.length ? `plan ${eur(s.total)} this week` : 'nothing to buy now',
                    s.items.length ? bar(pctOf(s.total, f.weeklyBudget), over ? 'warn' : '') : null,
                ),
                kpi(
                    'Goals on track',
                    `${st.active - st.behind}/${st.active}`,
                    `${st.behind ? `${st.behind} behind` : 'none behind'}${st.upcoming ? `, ${st.upcoming} upcoming` : ''}`,
                ),
                kpi(
                    'Next up',
                    next ? rel(d.today, next.date) : 'free',
                    next ? next.title : 'nothing in the next 30 days',
                ),
            ),
        ),

        h(
            'div',
            { class: 'grid plans' },
            planCard('Today', p.day),
            planCard('This week', p.week),
            planCard('This month', p.month),
            planCard('This year', p.year),
            planCard(`Whole plan, ${p.plan.n} year${p.plan.n > 1 ? 's' : ''}`, p.plan),
        ),

        h(
            'div',
            { class: 'split' },
            h(
                'section',
                { class: 'card dcard' },
                h('div', { class: 'eyebrow' }, 'Goal progress'),
                d.goals.length
                    ? d.goals.map((g) => goalRow(g, d.today, refresh))
                    : h('p', { class: 'muted' }, 'No active goals. Add one under Goals.'),
                d.upcoming.length
                    ? h(
                          'p',
                          { class: 'muted small' },
                          `Starting soon: ${d.upcoming.map((g) => `${g.name} (${g.begin})`).join(', ')}`,
                      )
                    : null,
            ),
            h(
                'section',
                { class: 'card dcard' },
                h('div', { class: 'eyebrow' }, 'Coming up, next 30 days'),
                d.coming.length
                    ? h(
                          'ul',
                          { class: 'coming' },
                          d.coming.map((c) =>
                              h(
                                  'li',
                                  { class: c.kind },
                                  h('span', { class: 'mono cdate' }, rel(d.today, c.date)),
                                  ' ',
                                  h('strong', {}, c.title),
                                  ' ',
                                  h(
                                      'span',
                                      { class: 'muted small' },
                                      c.kind === 'event'
                                          ? `${c.date}${c.cost ? `, ${eur(c.cost)}` : ''}`
                                          : c.kind === 'deadline'
                                            ? `deadline ${c.date}`
                                            : `starts ${c.date}`,
                                  ),
                              ),
                          ),
                      )
                    : h(
                          'p',
                          { class: 'muted' },
                          'No events, deadlines or starts in the next 30 days.',
                      ),
            ),
        ),

        h(
            'div',
            { class: 'split' },
            h(
                'section',
                { class: 'card dcard' },
                h('div', { class: 'eyebrow' }, `Finances, ${f.month}`),
                [
                    ['Income', f.income],
                    ['Expenses', f.expenses],
                ].map(([k, v]) =>
                    h(
                        'div',
                        { class: 'trow' },
                        h('div', { class: 'tname' }, k),
                        h('div', { class: 'mono' }, eur(v)),
                        bar(
                            pctOf(v, Math.max(f.income, f.expenses)),
                            k === 'Expenses' ? 'warn' : '',
                        ),
                    ),
                ),
                f.categories.length
                    ? h(
                          'p',
                          { class: 'muted small' },
                          `Top costs: ${f.categories
                              .slice(0, 3)
                              .map((c) => `${c.category} ${eur(c.amount)}`)
                              .join(', ')}`,
                      )
                    : null,
                f.accounts.length
                    ? h(
                          'div',
                          { class: 'chips' },
                          f.accounts.map((a) =>
                              h('span', { class: 'pill mono' }, `${a.name} ${eur(a.current)}`),
                          ),
                      )
                    : h('p', { class: 'muted' }, 'Add accounts under Finance.'),
                h(
                    'div',
                    { class: 'outlook' },
                    h(
                        'div',
                        { class: 'muted small' },
                        `12-month outlook: ${eur(totals[0])} to ${eur(totals.at(-1))}`,
                    ),
                    spark(totals, 300, 46),
                ),
                d.outlook.warnings.length
                    ? h(
                          'p',
                          { class: 'tag warn' },
                          `${d.outlook.warnings[0].account} runs below zero in ${d.outlook.warnings[0].month}`,
                      )
                    : null,
            ),
            h(
                'section',
                { class: 'card dcard' },
                h('div', { class: 'eyebrow' }, 'Shopping'),
                s.items.length || s.trimmed.length
                    ? [
                          h(
                              'p',
                              {},
                              `Trip around ${s.date}: `,
                              h('strong', { class: 'mono' }, `${eur(s.total)} of ${eur(s.budget)}`),
                              h(
                                  'span',
                                  { class: `tag ${s.withinBudget ? 'good' : 'warn'}` },
                                  s.withinBudget ? 'within budget' : 'over budget',
                              ),
                          ),
                          bar(pctOf(s.total, s.budget), over ? 'warn' : ''),
                          h(
                              'ul',
                              {},
                              s.items.map((i) =>
                                  h(
                                      'li',
                                      {},
                                      `${i.name}: ${qty(i.quantity, dimOf(i.base_unit))} (${eur(i.cost)})`,
                                      i.partial
                                          ? h(
                                                'span',
                                                { class: 'tag warn' },
                                                `reduced from ${qty(i.wanted, dimOf(i.base_unit))}`,
                                            )
                                          : null,
                                  ),
                              ),
                          ),
                          s.trimmed.length
                              ? h(
                                    'p',
                                    { class: 'muted small' },
                                    `No budget left for: ${s.trimmed.map((i) => i.name).join(', ')}`,
                                )
                              : null,
                          s.fullCost > s.total + 0.005
                              ? h(
                                    'p',
                                    { class: 'muted small' },
                                    `Full plan would cost ${eur(s.fullCost)}.`,
                                )
                              : null,
                      ]
                    : h('p', { class: 'muted' }, 'Nothing is running low.'),
            ),
        ),
    );
}
