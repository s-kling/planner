import { h, eur } from '../../ui.js';
const opts = (list) => list.map((v) => ({ value: v, label: v }));
export const TYPES = opts(['checking', 'savings', 'cash', 'investment', 'credit']);
export const KINDS = opts(['income', 'expense', 'transfer']);
export const PERIODS = opts([
    'once',
    'weekly',
    'biweekly',
    'monthly',
    'bimonthly',
    'quarterly',
    'yearly',
]);
export const accountOptions = (accounts, blank) => [
    ...(blank ? [{ value: '', label: blank }] : []),
    ...accounts.map((a) => ({ value: a.id, label: a.name })),
];
export const th = (cols) =>
    h(
        'tr',
        {},
        cols.map((c) => h('th', {}, c)),
    );
export const money = (n) => h('span', { class: n < 0 ? 'neg' : '' }, eur(n));
export const kindTag = (k) =>
    h('span', { class: `tag ${k === 'income' ? 'good' : k === 'expense' ? 'warn' : ''}` }, k);
export const accountName = (accounts, id) => (accounts.find((a) => a.id === id) || {}).name || '';
