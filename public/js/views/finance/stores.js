import { api } from '../../api.js';
import { h, eur, qty, unitPrice } from '../../ui.js';
import { lineChart, colour } from '../../chart.js';
import { th } from './shared.js';

let itemId = '';
const pct = (v, plus = true) => (v == null ? '' : `${plus && v > 0 ? '+' : ''}${v.toFixed(1)} %`);
const tag = (v) =>
    v == null ? '' : h('span', { class: `tag ${v > 0.5 ? 'warn' : 'good'}` }, pct(v));

function recommendation(r, tripCost) {
    if (!r.plans.length)
        return h(
            'p',
            { class: 'muted' },
            'Enter a few receipts from your stores and this will tell you where to buy what.',
        );
    const rec = r.plans[r.recommended];
    return h(
        'div',
        {},
        h(
            'p',
            {},
            `For ${r.basis} (${r.items} item${r.items === 1 ? '' : 's'}). Every extra store visit is counted as ${eur(r.tripCost)} (change it under Settings).`,
        ),
        h(
            'table',
            {},
            th(['Visits', 'Stores', 'Groceries', 'With visit costs', '']),
            r.plans.map((p, i) =>
                h(
                    'tr',
                    {},
                    h('td', {}, p.trips),
                    h('td', {}, p.stores.map((s) => s.store).join(' + ')),
                    h('td', { class: 'num' }, eur(p.total)),
                    h('td', { class: 'num' }, eur(p.net)),
                    h(
                        'td',
                        {},
                        i === r.recommended ? h('span', { class: 'tag good' }, 'recommended') : '',
                    ),
                ),
            ),
        ),
        h(
            'h3',
            {},
            rec.trips === 1 ? `Do one trip to ${rec.stores[0].store}` : `Do ${rec.trips} trips`,
        ),
        rec.stores.map((s) =>
            h(
                'div',
                {},
                h('strong', {}, `${s.store}, about ${eur(s.subtotal)}`),
                h(
                    'ul',
                    {},
                    s.items.map((i) =>
                        h(
                            'li',
                            {},
                            `${i.name}: ${qty(i.quantity, i.dimension)} at ${unitPrice(i.unit_price, i.dimension)} = ${eur(i.cost)}${i.estimated ? ' (estimated, never bought here)' : ''}`,
                        ),
                    ),
                ),
            ),
        ),
        r.saving > 0.005
            ? h(
                  'p',
                  { class: 'tag good' },
                  `${eur(r.saving)} cheaper than buying everything at ${r.usual.store}, where you shop most (${eur(r.usual.total)}).`,
              )
            : h(
                  'p',
                  { class: 'muted' },
                  `Shopping only at ${r.usual.store}, where you shop most, is already the best choice.`,
              ),
        rec.estimated
            ? h(
                  'p',
                  { class: 'muted small' },
                  `${rec.estimated} price${rec.estimated > 1 ? 's are' : ' is'} estimated at the dearest known price, so no saving is promised where nothing is known.`,
              )
            : null,
        r.unpriced.length
            ? h('p', { class: 'muted small' }, `No price known yet for: ${r.unpriced.join(', ')}.`)
            : null,
    );
}

export async function render(root, refresh) {
    const [s, rec] = await Promise.all([
        api.get('/grocery/stats'),
        api.get('/grocery/recommendation'),
    ]);
    if (!s.receipts)
        return root.append(
            h(
                'p',
                { class: 'muted' },
                'Enter receipts (with the store name) to see price development per store, inflation and shopping recommendations.',
            ),
        );
    const inf = s.inflation,
        withData = s.items.filter((i) => i.purchases > 0),
        cur =
            withData.find((i) => String(i.id) === itemId) ||
            withData.sort((a, b) => b.stores - a.stores)[0];
    const detail = await api.get(`/grocery/items/${cur.id}`),
        k = cur.dimension === 'count' ? 1 : 1000;
    const unit = cur.dimension === 'count' ? 'piece' : cur.dimension === 'mass' ? 'kg' : 'l';

    root.append(
        h(
            'div',
            { class: 'grid' },
            h(
                'section',
                { class: 'card' },
                h('h3', {}, 'Average inflation'),
                h(
                    'p',
                    { class: 'big' },
                    inf.annual == null ? 'not yet' : pct(inf.annual) + ' / year',
                ),
                h(
                    'p',
                    { class: 'muted' },
                    inf.annual == null
                        ? `Needs at least 3 months of receipts (you have ${inf.months}).`
                        : 'Price changes of the same item at the same store, averaged over everything you buy.',
                ),
            ),
            h(
                'section',
                { class: 'card' },
                h('h3', {}, 'Since your first receipt'),
                h('p', { class: 'big' }, inf.since_start == null ? '–' : pct(inf.since_start)),
                h(
                    'p',
                    { class: 'muted' },
                    inf.last12 == null
                        ? 'A last-12-months figure appears after a year.'
                        : `Last 12 months: ${pct(inf.last12)}`,
                ),
            ),
            h(
                'section',
                { class: 'card' },
                h('h3', {}, 'Groceries'),
                h('p', { class: 'big' }, eur(s.spent)),
                h(
                    'p',
                    { class: 'muted' },
                    `${s.receipts} receipt${s.receipts > 1 ? 's' : ''}, ${s.stores.length} store${s.stores.length > 1 ? 's' : ''}`,
                ),
            ),
        ),
        inf.index.length > 1
            ? h(
                  'div',
                  { class: 'card' },
                  h('h3', {}, 'Grocery price index'),
                  lineChart(
                      [
                          {
                              name: 'Price index',
                              color: colour(0),
                              points: inf.index.map((p) => ({
                                  date: `${p.month}-01`,
                                  value: p.value,
                              })),
                          },
                      ],
                      { yLabel: 'Index (first month = 100)', fmt: (v) => v.toFixed(1) },
                  ),
              )
            : null,

        h('section', { class: 'card' }, h('h3', {}, 'Where to shop'), recommendation(rec)),

        h(
            'div',
            { class: 'card scroll' },
            h('h3', {}, 'Stores'),
            h(
                'table',
                {},
                th([
                    'Store',
                    'Visits',
                    'Spent',
                    'Per visit',
                    'Last visit',
                    'Prices vs cheapest',
                    'Compared on',
                ]),
                s.stores.map((x) =>
                    h(
                        'tr',
                        {},
                        h('td', {}, x.store),
                        h('td', {}, x.visits),
                        h('td', { class: 'num' }, eur(x.spent)),
                        h('td', { class: 'num' }, eur(x.avg_visit)),
                        h('td', {}, x.last_visit),
                        h(
                            'td',
                            {},
                            x.level == null
                                ? h('span', { class: 'muted' }, 'no shared items yet')
                                : x.level < 0.05
                                  ? h('span', { class: 'tag good' }, 'cheapest')
                                  : tag(x.level),
                        ),
                        h(
                            'td',
                            {},
                            x.compared ? `${x.compared} item${x.compared > 1 ? 's' : ''}` : '',
                        ),
                    ),
                ),
            ),
            h(
                'p',
                { class: 'muted small' },
                'Prices vs cheapest: for items bought in more than one store, how much dearer the store is than the best one (recent prices, discounts included).',
            ),
        ),

        h(
            'div',
            { class: 'card' },
            h(
                'div',
                { class: 'row' },
                h('h3', {}, 'Price development per store'),
                h(
                    'select',
                    {
                        'aria-label': 'Item',
                        'onchange': (e) => {
                            itemId = e.target.value;
                            refresh();
                        },
                    },
                    withData
                        .sort((a, b) => a.name.localeCompare(b.name))
                        .map((i) =>
                            h(
                                'option',
                                { value: i.id, ...(i.id === cur.id ? { selected: '' } : {}) },
                                i.name,
                            ),
                        ),
                ),
            ),
            lineChart(
                detail.stores.map((st, i) => ({
                    name: st.store,
                    color: colour(i),
                    points: st.points.map((p) => ({ date: p.date, value: p.price * k })),
                })),
                { yLabel: `€ per ${unit}, discounts included` },
            ),
            h(
                'div',
                { class: 'row' },
                detail.stores.map((st, i) =>
                    h(
                        'span',
                        {},
                        h('span', { class: 'swatch', style: `background:${colour(i)}` }),
                        st.store,
                    ),
                ),
            ),
            h(
                'table',
                {},
                th(['Store', 'Bought', 'Latest', 'Average', 'Change', '']),
                detail.stores.map((st) =>
                    h(
                        'tr',
                        {},
                        h('td', {}, st.store),
                        h('td', {}, st.purchases),
                        h('td', { class: 'num' }, unitPrice(st.latest, cur.dimension)),
                        h('td', { class: 'num' }, unitPrice(st.average, cur.dimension)),
                        h('td', {}, tag(st.change_pct)),
                        h('td', {}, st.best ? h('span', { class: 'tag good' }, 'best price') : ''),
                    ),
                ),
            ),
        ),

        h(
            'div',
            { class: 'card scroll' },
            h('h3', {}, 'Price change per item'),
            h(
                'table',
                {},
                th(['Item', 'Bought', 'Stores', 'Latest', 'Since first', 'Per year']),
                [...s.items]
                    .sort(
                        (a, b) =>
                            (b.annual_pct ?? b.change_pct ?? -1e9) -
                            (a.annual_pct ?? a.change_pct ?? -1e9),
                    )
                    .map((i) =>
                        h(
                            'tr',
                            {},
                            h('td', {}, i.name),
                            h('td', {}, i.purchases),
                            h('td', {}, i.stores),
                            h('td', { class: 'num' }, unitPrice(i.latest, i.dimension)),
                            h('td', {}, tag(i.change_pct)),
                            h(
                                'td',
                                {},
                                i.annual_pct == null
                                    ? h('span', { class: 'muted' }, 'needs 3+ months')
                                    : tag(i.annual_pct),
                            ),
                        ),
                    ),
            ),
        ),
    );
}
