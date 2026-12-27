import { api } from '../../api.js';
import { h, modal, eur, today, qty } from '../../ui.js';
import { remove, unitOptions } from '../../editors.js';
import { th } from './shared.js';

const discount = (base, type, value) => { const v = Number(value); return !type || !(v > 0) ? 0 : Math.min(base, type === 'percent' ? base * v / 100 : v); };
const DISC = [{ value: 'percent', label: '%' }, { value: 'amount', label: '€' }];

/** A receipt as you would read it: store and date, then items with amount and price, discounts per item or on the whole receipt. */
export function receiptForm(ctx, receipt, done) {
  const baseId = (dim) => (ctx.units.find((u) => u.name === ({ mass: 'g', volume: 'ml', count: 'piece' })[dim]) || ctx.units[0]).id;
  const blank = () => ({ name: '', quantity: '', unit_id: ctx.units[0].id, price: '', disc_type: 'percent', disc_value: '', one_time: false, storage: false, consume_by: '' });
  const s = receipt ? { date: receipt.date, store: receipt.store, note: receipt.note || '', account_id: receipt.account_id ?? '', disc_type: receipt.disc_type || 'percent', disc_value: receipt.disc_value ?? '',
    lines: receipt.lines.map((l) => ({ name: l.name, quantity: l.quantity, unit_id: baseId(l.dimension), price: l.gross, disc_type: l.disc_type || 'percent', disc_value: l.disc_value ?? '', one_time: !!l.one_time, storage: !!l.storage, consume_by: l.consume_by || '' })) }
    : { date: today(), store: '', note: '', account_id: '', disc_type: 'percent', disc_value: '', lines: [blank(), blank(), blank()] };
  const master = h('input', { type: 'checkbox', 'aria-label': 'Everything on this receipt is a one-time purchase', onchange: (e) => { s.lines.forEach((l) => { l.one_time = e.target.checked; }); draw(); } });
  const err = h('p', { class: 'err', role: 'alert' }), totals = h('p', { class: 'mono' }), body = h('tbody');

  const sum = () => {
    const parts = s.lines.filter((l) => l.name.trim()).map((l) => { const g = Number(l.price) || 0; return { g, d: discount(g, l.disc_type, l.disc_value) }; });
    const sub = parts.reduce((t, p) => t + p.g - p.d, 0), rd = discount(sub, s.disc_type, s.disc_value);
    totals.textContent = `Items ${eur(parts.reduce((t, p) => t + p.g, 0))}, item discounts −${eur(parts.reduce((t, p) => t + p.d, 0))}, receipt discount −${eur(rd)}, total ${eur(sub - rd)}`;
  };
  const input = (obj, key, attrs = {}) => h('input', { value: obj[key], ...attrs, oninput: (e) => { obj[key] = e.target.value; sum(); } });
  const pick = (obj, key, options) => h('select', { onchange: (e) => { obj[key] = e.target.value; sum(); } },
    options.map((o) => h('option', { value: o.value, ...(String(o.value) === String(obj[key]) ? { selected: '' } : {}) }, o.label)));
  const discountBox = (obj) => h('div', { class: 'disc' }, input(obj, 'disc_value', { type: 'number', step: 'any', min: '0', placeholder: 'none', 'aria-label': 'Discount' }), pick(obj, 'disc_type', DISC));

  const row = (l) => {
    const unitSel = h('select', { 'aria-label': 'Unit', disabled: l.one_time ? '' : null, onchange: (e) => { l.unit_id = Number(e.target.value); } }, unitOptions(ctx.units).map((o) => h('option', { value: o.value, ...(o.value === l.unit_id ? { selected: '' } : {}) }, o.label)));
    const quantity = input(l, 'quantity', { type: 'number', step: 'any', min: '0', 'aria-label': 'Amount', disabled: l.one_time ? '' : null });
    const storage = h('input', { type: 'checkbox', checked: l.storage ? '' : null, disabled: l.one_time ? '' : null, 'aria-label': 'Long storage', onchange: (e) => { l.storage = e.target.checked; } });
    const consumeBy = input(l, 'consume_by', { type: 'date', 'aria-label': 'Use by', disabled: l.one_time ? '' : null });
    unitSel.hidden = quantity.hidden = storage.hidden = consumeBy.hidden = l.one_time;
    return h('tr', {},
      h('td', {}, input(l, 'name', { list: 'rc-items', placeholder: 'Item', 'aria-label': 'Item', onchange: (e) => {
        const known = ctx.items.find((i) => i.name.toLowerCase() === e.target.value.trim().toLowerCase());     // a known item brings its own unit
        const cur = ctx.units.find((u) => u.id === l.unit_id);
        if (known && cur.dimension !== known.dimension) { l.unit_id = baseId(known.dimension); unitSel.value = l.unit_id; }
      } })),
      h('td', {}, l.one_time ? h('span', { class: 'muted small' }, '—') : quantity), h('td', {}, l.one_time ? h('span', { class: 'muted small' }, '—') : unitSel),
      h('td', {}, input(l, 'price', { type: 'number', step: 'any', min: '0', 'aria-label': 'Price before discount' })), h('td', {}, discountBox(l)),
      h('td', {}, h('input', { type: 'checkbox', checked: l.one_time ? '' : null, 'aria-label': 'One-time purchase', title: 'One-time purchase: not added to the pantry', onchange: (e) => { l.one_time = e.target.checked; draw(); } })),
      h('td', {}, l.one_time ? h('span', { class: 'muted small' }, '—') : storage),
      h('td', {}, l.one_time ? h('span', { class: 'muted small' }, '—') : consumeBy),
      h('td', {}, h('button', { type: 'button', class: 'small ghost', title: 'Remove item', onclick: () => { s.lines.splice(s.lines.indexOf(l), 1); draw(); } }, 'Remove')));
  };
  const draw = () => { body.replaceChildren(...s.lines.map(row)); master.checked = s.lines.length > 0 && s.lines.every((l) => l.one_time); sum(); };

  const f = h('form', { class: 'card receipt' },
    h('datalist', { id: 'rc-items' }, ctx.items.map((i) => h('option', { value: i.name }))), h('datalist', { id: 'rc-stores' }, ctx.stores.map((x) => h('option', { value: x.store }))),
    h('div', { class: 'form' }, h('label', {}, 'Store', input(s, 'store', { list: 'rc-stores', required: '', placeholder: 'e.g. Lidl' })), h('label', {}, 'Date', input(s, 'date', { type: 'date', required: '' })),
      h('label', {}, 'Paid from', pick(s, 'account_id', [{ value: '', label: '(default account)' }, ...ctx.accounts.map((a) => ({ value: a.id, label: a.name }))])),
      h('label', {}, 'Note (optional)', input(s, 'note'))),
    h('div', { class: 'scroll' }, h('table', { class: 'rc-table' }, h('thead', {}, th(['Item', 'Amount', 'Unit', 'Price €', 'Item discount', 'One-time', 'Storage', 'Use by', ''])), body)),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'ghost small', onclick: () => { s.lines.push(blank()); draw(); } }, 'Add item'),
      h('label', { class: 'row' }, 'Discount on the whole receipt', discountBox(s)),
      h('label', { class: 'row' }, master, 'Everything is a one-time purchase')),
    totals, h('div', { class: 'row' }, h('button', {}, 'Save receipt'), err),
    h('p', { class: 'muted small' }, 'Type any item, even a new one, and give the price you saw before the discount. Storage items have no use-by date; for the rest it is predicted from how fast you eat them. A one-time purchase (a tool, a gift) only costs money: it is not added to your pantry, shopping list or price statistics.'));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      err.textContent = '';
      await api[receipt ? 'put' : 'post'](receipt ? `/receipts/${receipt.id}` : '/receipts', { date: s.date, store: s.store, note: s.note, account_id: s.account_id === '' ? null : Number(s.account_id),
        disc_type: s.disc_value === '' ? null : s.disc_type, disc_value: s.disc_value === '' ? null : Number(s.disc_value),
        lines: s.lines.filter((l) => l.name.trim()).map((l) => ({ name: l.name.trim(), quantity: Number(l.quantity), unit_id: Number(l.unit_id), price: l.price === '' ? '' : Number(l.price),
          disc_type: l.disc_value === '' ? null : l.disc_type, disc_value: l.disc_value === '' ? null : Number(l.disc_value), one_time: l.one_time, storage: l.storage && !l.one_time, consume_by: l.consume_by || null })) });
      done();
    } catch (x) { err.textContent = x.message; }
  });
  draw();
  return f;
}

export async function render(root, refresh) {
  const [items, units, stores, receipts, accounts] = await Promise.all([api.get('/pantry'), api.get('/units'), api.get('/stores'), api.get('/receipts?limit=50'), api.get('/accounts')]);
  const ctx = { items, units, stores, accounts }, accName = (id) => (accounts.find((a) => a.id === id) || {}).name, month = today().slice(0, 7), thisMonth = receipts.filter((r) => r.date.startsWith(month));
  const edit = (r) => { let d; const f = receiptForm(ctx, r, () => { d.close(); refresh(); }); d = modal(`Edit receipt: ${r.store}, ${r.date}`, f); };
  root.append(h('p', { class: 'muted' }, `Groceries paid this month: ${eur(thisMonth.reduce((t, r) => t + r.total, 0))} on ${thisMonth.length} receipt${thisMonth.length === 1 ? '' : 's'}. Each receipt adds to your pantry, your price history and your finances.`),
    h('h3', {}, 'New receipt'), receiptForm(ctx, null, refresh),
    h('h3', {}, 'Recent receipts'),
    h('div', { class: 'card' }, receipts.length ? h('table', {}, th(['Date', 'Store', 'Items', 'Before discount', 'Discount', 'Paid', '']),
      receipts.map((r) => h('tr', {}, h('td', {}, r.date), h('td', {}, r.store, accName(r.account_id) ? h('div', { class: 'muted small' }, `from ${accName(r.account_id)}`) : ''),
        h('td', {}, h('details', {}, h('summary', {}, `${r.lines.length} item${r.lines.length === 1 ? '' : 's'}: ${r.lines.slice(0, 3).map((l) => l.name).join(', ')}${r.lines.length > 3 ? ' ...' : ''}`),
          h('ul', { class: 'small' }, r.lines.map((l) => h('li', {}, `${l.name}${l.one_time ? ' (one-time)' : `, ${qty(l.quantity, l.dimension)}`}: ${eur(l.gross)}${l.net !== l.gross ? ` paid ${eur(l.net)}` : ''}${l.disc_value ? ` (−${l.disc_value}${l.disc_type === 'percent' ? ' %' : ' €'})` : ''}`)))),
        ), h('td', { class: 'num' }, eur(r.gross)), h('td', { class: 'num' }, r.discount ? `−${eur(r.discount)}` : ''), h('td', { class: 'num' }, eur(r.total)),
        h('td', { class: 'row' }, h('button', { class: 'small ghost', onclick: () => edit(r) }, 'Edit'),
          h('button', { class: 'small ghost', onclick: () => remove(`/receipts/${r.id}`, `the receipt from ${r.store}`, refresh) }, 'Delete')))))
      : h('p', { class: 'muted' }, 'No receipts yet. Enter your first one above.')));
}
