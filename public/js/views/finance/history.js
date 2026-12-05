import { api } from '../../api.js';
import { h, eur, days, isoDay, today } from '../../ui.js';
import { lineChart, colour } from '../../chart.js';
import { th, money } from './shared.js';

let range = 365;
const RANGES = [
    [90, '3 months'],
    [365, '1 year'],
    [1825, '5 years'],
    [0, 'Everything'],
];

export async function render(root, refresh) {
    const from = range ? isoDay(days(today()) - range) : '';
    const hst = await api.get(`/finance/history?from=${from}`);
    const pick = h(
        'select',
        {
            onchange: (e) => {
                range = Number(e.target.value);
                refresh();
            },
        },
        RANGES.map(([v, t]) =>
            h('option', { value: v, ...(v === range ? { selected: '' } : {}) }, t),
        ),
    );
    if (hst.dates.length < 2)
        return root.append(
            h('div', { class: 'row' }, h('label', {}, 'Show', pick)),
            h(
                'p',
                { class: 'muted' },
                'History starts when you add an account and grows from there. Come back after a few days, or add an account on the Accounts tab.',
            ),
        );

    const pts = (values) =>
        values.map((v, i) => (v == null ? null : { date: hst.dates[i], value: v })).filter(Boolean);
    const series = [
        ...hst.accounts
            .map((a, i) => ({
                name: a.closed ? `${a.name} (closed)` : a.name,
                color: colour(i + 1),
                points: pts(a.points),
            }))
            .filter((s) => s.points.length),
        ...(hst.accounts.length > 1
            ? [{ name: 'Net worth', color: '#1d2a2a', points: pts(hst.total) }]
            : []),
    ];
    const first = hst.total[0],
        last = hst.total.at(-1),
        change = last - first;
    const rows = hst.dates.map((d, i) => ({ d, i })).reverse();

    root.append(
        h('div', { class: 'row' }, h('label', {}, 'Show', pick)),
        h(
            'div',
            { class: 'grid' },
            h(
                'section',
                { class: 'card' },
                h('h3', {}, 'Net worth now'),
                h('p', { class: 'big' }, money(last)),
                h('p', { class: 'muted' }, `${hst.dates[0]}: ${eur(first)}`),
            ),
            h(
                'section',
                { class: 'card' },
                h('h3', {}, 'Development'),
                h('p', { class: 'big' }, money(change)),
                h(
                    'p',
                    { class: 'muted' },
                    first
                        ? `${change >= 0 ? '+' : ''}${((change / Math.abs(first)) * 100).toFixed(1)} % since ${hst.dates[0]}`
                        : 'since the start',
                ),
            ),
        ),
        h(
            'div',
            { class: 'card' },
            lineChart(series, {
                yLabel: 'Balance in €',
                fmt: (v) => Math.round(v).toLocaleString('de-DE'),
            }),
            h(
                'div',
                { class: 'row' },
                series.map((s) =>
                    h(
                        'span',
                        {},
                        h('span', { class: 'swatch', style: `background:${s.color}` }),
                        s.name,
                    ),
                ),
            ),
        ),
        h(
            'div',
            { class: 'card scroll' },
            h(
                'table',
                {},
                th(['Date', ...hst.accounts.map((a) => a.name), 'Net worth', 'Change']),
                rows.map(({ d, i }) =>
                    h(
                        'tr',
                        {},
                        h('td', {}, d),
                        hst.accounts.map((a) =>
                            h(
                                'td',
                                { class: 'num' },
                                a.points[i] == null ? '' : money(a.points[i]),
                            ),
                        ),
                        h('td', { class: 'num' }, money(hst.total[i])),
                        h('td', { class: 'num' }, i ? money(hst.total[i] - hst.total[i - 1]) : ''),
                    ),
                ),
            ),
            h(
                'p',
                { class: 'muted' },
                'Balances come from the moments you added an account or set its balance, then follow your planned items, transactions, purchases and interest. Setting a balance corrects the line from that day on and keeps earlier points.',
            ),
        ),
    );
}
