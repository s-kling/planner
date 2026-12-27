import { api } from '../../api.js';
import { h, form, openForm, eur, today } from '../../ui.js';
import { remove } from '../../editors.js';
import { th, kindTag, accountOptions, accountName, KINDS } from './shared.js';

const fields = (accounts, t = {}) => [
    { name: 'date', label: 'Date', type: 'date', required: true, value: t.date || today() },
    { name: 'kind', label: 'Type', options: KINDS, value: t.kind || 'expense' },
    { name: 'amount', label: 'Amount €', type: 'number', required: true, value: t.amount },
    {
        name: 'account_id',
        label: 'Account (from)',
        options: accountOptions(accounts, '(default account)'),
        value: t.account_id ?? '',
    },
    {
        name: 'to_account_id',
        label: 'To account (transfers only)',
        options: accountOptions(accounts, '(none)'),
        value: t.to_account_id ?? '',
        showWhen: { field: 'kind', value: 'transfer' },
    },
    {
        name: 'category',
        label: 'Category',
        value: t.category,
        showWhen: { field: 'kind', values: ['income', 'expense'] },
    },
    { name: 'note', label: 'Note', value: t.note, wide: true },
];

export async function render(root, refresh) {
    const [list, accounts] = await Promise.all([
        api.get('/transactions?limit=100'),
        api.get('/accounts'),
    ]);
    root.append(
        h(
            'p',
            { class: 'muted' },
            'Log one-off money movements here (a gift, a repair, a refund, a transfer to savings). Groceries come from the Pantry and repeating items from Income & expenses, so do not enter those again.',
        ),
        form(fields(accounts), 'Add transaction', async (d) => {
            await api.post('/transactions', d);
            refresh();
        }),
        h(
            'div',
            { class: 'card' },
            list.length
                ? h(
                      'table',
                      {},
                      th(['Date', 'Type', 'Amount', 'Account', 'Category', 'Note', '']),
                      list.map((t) =>
                          h(
                              'tr',
                              {},
                              h('td', {}, t.date),
                              h('td', {}, kindTag(t.kind)),
                              h('td', { class: 'num' }, eur(t.amount)),
                              h(
                                  'td',
                                  {},
                                  t.kind === 'transfer'
                                      ? `${accountName(accounts, t.account_id)} to ${accountName(accounts, t.to_account_id)}`
                                      : accountName(accounts, t.account_id) || 'default',
                              ),
                              h('td', {}, t.category || ''),
                              h('td', {}, t.note || ''),
                              h(
                                  'td',
                                  { class: 'row' },
                                  h(
                                      'button',
                                      {
                                          class: 'small ghost',
                                          onclick: () =>
                                              openForm(
                                                  'Edit transaction',
                                                  fields(accounts, t),
                                                  'Save changes',
                                                  (d) => api.put(`/transactions/${t.id}`, d),
                                                  refresh,
                                              ),
                                      },
                                      'Edit',
                                  ),
                                  h(
                                      'button',
                                      {
                                          class: 'small ghost',
                                          onclick: () =>
                                              remove(
                                                  `/transactions/${t.id}`,
                                                  'this transaction',
                                                  refresh,
                                              ),
                                      },
                                      'Delete',
                                  ),
                              ),
                          ),
                      ),
                  )
                : h('p', { class: 'muted' }, 'No transactions yet.'),
        ),
    );
}
