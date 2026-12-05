import { api } from '../../api.js';
import { h, eur } from '../../ui.js';
import { lineChart, colour } from '../../chart.js';
import { th, money } from './shared.js';

let months = 24;
export async function render(root, refresh) {
  const [p, accounts] = await Promise.all([api.get(`/finance/projection?months=${months}`), api.get('/accounts')]);
  const pick = h('select', { onchange: (e) => { months = Number(e.target.value); refresh(); } },
    [[12, '1 year'], [24, '2 years'], [60, '5 years'], [120, '10 years'], [240, '20 years']].map(([v, t]) => h('option', { value: v, ...(v === months ? { selected: '' } : {}) }, t)));
  if (!accounts.length) return root.append(h('p', { class: 'muted' }, 'Add at least one account on the Accounts tab to see how your money develops.'));

  const series = [...accounts.map((a, i) => ({ name: a.name, color: colour(i + 1), points: [{ date: p.today, value: a.current }, ...p.months.map((m) => ({ date: m.date, value: m.accounts[a.id] }))] })),
    ...(accounts.length > 1 ? [{ name: 'Total', color: '#1d2a2a', points: [{ date: p.today, value: p.start }, ...p.months.map((m) => ({ date: m.date, value: m.total }))] }] : [])];
  const last = p.months.at(-1), interest = p.months.reduce((s, m) => s + m.interest, 0);
  const years = {};
  p.months.forEach((m) => { const y = (years[m.month.slice(0, 4)] ||= { income: 0, expenses: 0, interest: 0 }); y.income += m.income; y.expenses += m.expenses; y.interest += m.interest; y.total = m.total; });

  root.append(h('div', { class: 'row' }, h('label', {}, 'Forecast for', pick)),
    p.payouts.length ? h('div', { class: 'card' }, h('h3', {}, 'Savings accounts ending'), h('ul', {}, p.payouts.map((x) => h('li', {}, `${x.account} ends on ${x.date} and pays ${eur(x.amount)} to ${x.to || 'no account'}, interest included.`)))) : null,
    p.warnings.length ? h('div', { class: 'card' }, h('h3', {}, 'Warnings'), h('ul', {}, p.warnings.map((w) => h('li', {}, `${w.account} would go below zero in ${w.month} (${eur(w.balance)}). Plan a transfer or lower spending.`)))) : null,
    h('div', { class: 'card' }, lineChart(series, { yLabel: 'Balance in €', fmt: (v) => Math.round(v).toLocaleString('de-DE') }),
      h('div', { class: 'row' }, series.map((s) => h('span', {}, h('span', { class: 'swatch', style: `background:${s.color}` }), s.name)))),
    h('div', { class: 'grid' },
      h('section', { class: 'card' }, h('h3', {}, `In ${months >= 12 && months % 12 === 0 ? `${months / 12} year${months > 12 ? 's' : ''}` : `${months} months`}`),
        h('p', { class: 'big' }, money(last.total)), h('p', { class: 'muted' }, `from ${eur(p.start)} today, with ${eur(interest)} interest earned`)),
      h('section', { class: 'card' }, h('h3', {}, 'Assumptions'), h('ul', {}, h('li', {}, 'Planned items and logged future transactions happen on their dates.'),
        h('li', {}, `Groceries cost ${eur(p.shopping)} per month (average of the last 90 days).`), h('li', {}, 'Interest accrues daily (annual rate / 365) and is paid once per interval of each account (monthly, quarterly, yearly or at maturity); paid interest earns interest from then on.'),
        h('li', {}, 'Event costs are included on their dates.'), h('li', {}, 'A savings account with an end date pays out on that day and then disappears.')))),
    h('div', { class: 'card scroll' }, h('h3', {}, 'By year'), h('table', {}, th(['Year', 'Income', 'Expenses', 'Interest', 'Balance at year end']),
      Object.entries(years).map(([y, v]) => h('tr', {}, h('td', {}, y), h('td', { class: 'num' }, eur(v.income)), h('td', { class: 'num' }, eur(v.expenses)), h('td', { class: 'num' }, eur(v.interest)), h('td', { class: 'num' }, money(v.total)))))),
    h('div', { class: 'card scroll' }, h('h3', {}, 'By month'), h('table', {}, th(['Month', 'Income', 'Expenses', 'Interest', 'Net', ...accounts.map((a) => a.name), ...(accounts.length > 1 ? ['Total'] : [])]),
      p.months.map((m) => h('tr', {}, h('td', {}, m.month), h('td', { class: 'num' }, eur(m.income)), h('td', { class: 'num' }, eur(m.expenses)), h('td', { class: 'num' }, eur(m.interest)), h('td', { class: 'num' }, money(m.net)),
        accounts.map((a) => h('td', { class: 'num' }, money(m.accounts[a.id]))), accounts.length > 1 ? h('td', { class: 'num' }, money(m.total)) : null)))));
}
