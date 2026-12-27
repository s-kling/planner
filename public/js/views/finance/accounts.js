import { api } from '../../api.js';
import { h, form, openForm, modal, eur, today } from '../../ui.js';
import { remove } from '../../editors.js';
import { th, money, TYPES } from './shared.js';

const INTERVALS = [['monthly', 'every month'], ['quarterly', 'every quarter'], ['semiannual', 'twice a year'], ['yearly', 'once a year'], ['maturity', 'at maturity (fixed deposit)']].map(([value, label]) => ({ value, label }));
const intervalLabel = (v) => (INTERVALS.find((i) => i.value === v) || {}).label || v;
const SOURCE = { planned: 'planned', transaction: 'transaction', receipt: 'receipt', event: 'event', interest: 'interest', balance: 'balance' };

const fields = (a = {}) => [{ name: 'name', label: 'Account name', required: true, value: a.name, wide: true }, { name: 'type', label: 'Type', options: TYPES, value: a.type || 'checking' },
  { name: 'balance', label: 'Balance €', type: 'number', required: true, value: a.current != null ? +a.current.toFixed(2) : null },
  { name: 'as_of', label: 'Balance as of', type: 'date', value: today() },
  { name: 'interest_rate', label: 'Interest % per year', type: 'number', value: a.interest_rate ?? 0 },
  { name: 'interest_interval', label: 'Interest is paid', options: INTERVALS, value: a.interest_interval || 'monthly' },
  { name: 'ends', label: 'Ends on (savings only; needed for a fixed deposit)', type: 'date', value: a.ends, showWhen: { field: 'type', value: 'savings' } }];

/** Everything that happened on one account: planned items, transactions, transfers, receipts, interest, with the balance after each. */
async function showLedger(acct) {
  let days = 120;
  const box = h('div', { class: 'scroll' });
  const dlg = modal(`Transactions: ${acct.name}`, h('label', {}, 'Show', h('select', { onchange: async (e) => { days = Number(e.target.value); await load(); } },
    [[30, 'last 30 days'], [120, 'last 4 months'], [365, 'last year'], [0, 'everything']].map(([v, t]) => h('option', { value: v, ...(v === days ? { selected: '' } : {}) }, t)))), box);
  dlg.style.width = 'min(920px, 96vw)';
  async function load() {
    const l = await api.get(`/accounts/${acct.id}/ledger?days=${days}`);
    box.replaceChildren(
      l.account.interest_rate ? h('p', { class: 'muted' }, `Interest ${l.account.interest_rate} % per year, paid ${intervalLabel(l.account.interest_interval)}${l.accrued > 0.005 ? `. Accrued, not yet paid: ${eur(l.accrued)}` : ''}.`) : null,
      l.entries.length ? h('table', {}, th(['Date', 'What', 'Type', 'Amount', 'Balance after']), l.entries.map((e) => h('tr', {},
        h('td', {}, e.date),
        h('td', {}, e.detail ? h('details', {}, h('summary', {}, e.label, h('span', { class: 'muted small' }, ` ${e.detail.length} item${e.detail.length === 1 ? '' : 's'}`)),
          h('ul', { class: 'small' }, e.detail.map((d) => h('li', {}, `${d.name}: ${eur(d.net)}`)))) : e.label, e.category && e.source !== 'receipt' ? h('div', { class: 'muted small' }, e.category) : null),
        h('td', {}, h('span', { class: 'tag' }, SOURCE[e.source] || e.source)),
        h('td', { class: 'num' }, e.amount ? money(e.amount) : ''), h('td', { class: 'num' }, eur(e.balance)))))
        : h('p', { class: 'muted' }, 'Nothing in this period.'),
      l.opening != null ? h('p', { class: 'muted small' }, `Balance before this period: ${eur(l.opening)}`) : null,
      h('p', { class: 'muted small' }, 'Planned items count from the day after the balance was set; entries you make later the same day count too. Receipts show as one line each; open one to see its items.'));
  }
  await load();
}

export async function render(root, refresh) {
  const [accounts, closed] = await Promise.all([api.get('/accounts'), api.get('/accounts/closed')]);
  const total = accounts.reduce((s, a) => s + a.current, 0), accruedAll = accounts.reduce((s, a) => s + a.accrued, 0);
  root.append(h('div', { class: 'card' }, accounts.length ? h('table', {}, th(['Account', 'Type', 'Balance now', 'Interest', 'Ends', '']),
    accounts.map((a) => h('tr', {}, h('td', {}, a.name), h('td', {}, a.type), h('td', { class: 'num' }, money(a.current)),
      h('td', {}, a.interest_rate ? `${a.interest_rate} %, ${intervalLabel(a.interest_interval)}` : '',
        a.accrued > 0.005 ? h('div', { class: 'muted small' }, `${eur(a.accrued)} accrued, paid ${a.next_interest || 'at the end date'}`) : ''),
      h('td', {}, a.ends ? `${a.ends}, paid to default account` : ''),
      h('td', { class: 'row' },
        h('button', { class: 'small', onclick: () => showLedger(a) }, 'Transactions'),
        h('button', { class: 'small ghost', onclick: () => openForm(`Set balance: ${a.name}`, [{ name: 'balance', label: 'Actual balance today €', type: 'number', required: true, value: +a.current.toFixed(2) }],
          'Save', (d) => api.put(`/accounts/${a.id}`, { balance: d.balance, as_of: today() }), refresh) }, 'Set balance'),
        h('button', { class: 'small ghost', onclick: () => openForm(`Edit account: ${a.name}`, fields(a), 'Save changes', (d) => {
          const { balance, as_of: asOf, ...rest } = d, same = Math.abs(balance - a.current) < 0.005 && asOf === today();   // balance untouched: do not reset the interest counter
          return api.put(`/accounts/${a.id}`, same ? rest : d);
        }, refresh) }, 'Edit'),
        h('button', { class: 'small ghost', onclick: () => remove(`/accounts/${a.id}`, `account "${a.name}"`, refresh) }, 'Delete')))),
    h('tr', {}, h('th', {}, 'Total'), h('th', {}), h('th', { class: 'num' }, money(total)), h('th', {}, accruedAll > 0.005 ? `${eur(accruedAll)} accrued` : ''), h('th', {}), h('th', {})))
    : h('p', { class: 'muted' }, 'No accounts yet. Add a checking account, savings accounts and so on below.'),
  h('p', { class: 'muted' }, 'Balances update by themselves from your planned items, transactions, receipts and event costs. Use Set balance after checking your bank to correct drift. Interest accrues every day and is paid once per interval you choose (monthly, quarterly, twice a year, yearly) or only at the end date of a fixed deposit; until it is paid it is shown as accrued and the balance stays as the bank shows it. A savings account with an end date pays everything, accrued interest included, to your default account on that day and is then closed.'),
  closed.length ? h('div', {}, h('h3', {}, 'Closed accounts'), h('table', {}, closed.map((c) => h('tr', {}, h('td', {}, c.name), h('td', { class: 'muted' }, `paid out ${c.closed_on}`),
    h('td', {}, h('button', { class: 'small ghost', onclick: () => showLedger(c) }, 'Transactions')))))) : null),
  h('h3', {}, 'New account'),
  form(fields(), 'Add account', async (d) => { await api.post('/accounts', d); refresh(); }));
}
