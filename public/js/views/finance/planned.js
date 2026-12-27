import { api } from '../../api.js';
import { h, form, openForm, eur, today } from '../../ui.js';
import { remove } from '../../editors.js';
import { th, money, kindTag, accountOptions, accountName, KINDS, PERIODS } from './shared.js';

const fields = (accounts, f = {}) => [
    { name: 'name', label: 'Name (rent, salary, magazine ...)', required: true, value: f.name, wide: true },
    { name: 'kind', label: 'Type', options: KINDS, value: f.kind || 'expense' },
    { name: 'amount', label: 'Amount €', type: 'number', required: true, value: f.amount },
    { name: 'period', label: 'Repeats', options: PERIODS, value: f.period || 'monthly' },
    { name: 'start', label: 'First date', type: 'date', required: true, value: f.start || today() },
    { name: 'end', label: 'Ends (optional)', type: 'date', value: f.end },
    {
        name: 'account_id',
        label: 'Account (from)',
        options: accountOptions(accounts, '(default account)'),
        value: f.account_id ?? '',
    },
    {
        name: 'to_account_id',
        label: 'To account (transfers only)',
        options: accountOptions(accounts, '(none)'),
        value: f.to_account_id ?? '',
        showWhen: { field: 'kind', value: 'transfer' },
    },
    {
        name: 'category',
        label: 'Category',
        value: f.category,
        showWhen: { field: 'kind', values: ['income', 'expense'] },
    },
];

export async function render(root, refresh) {
    const [flows, accounts] = await Promise.all([api.get('/flows'), api.get('/accounts')]);
    const sum = (k) => flows.filter((f) => f.kind === k).reduce((s, f) => s + f.monthly, 0);
    root.append(
        h(
            'div',
            { class: 'card' },
            flows.length
                ? h(
                      'table',
                      {},
                      th([
                          'Name',
                          'Type',
                          'Amount',
                          'Repeats',
                          'Next',
                          'Account',
                          'Category',
                          'Per month',
                          '',
                      ]),
                      flows
                          .sort((a, b) => a.kind.localeCompare(b.kind))
                          .map((f) =>
                              h(
                                  'tr',
                                  {},
                                  h(
                                      'td',
                                      {},
                                      f.name,
                                      f.end ? h('div', { class: 'muted' }, `until ${f.end}`) : '',
                                  ),
                                  h('td', {}, kindTag(f.kind)),
                                  h('td', { class: 'num' }, eur(f.amount)),
                                  h('td', {}, f.period),
                                  h('td', {}, f.next || 'finished'),
                                  h(
                                      'td',
                                      {},
                                      f.kind === 'transfer'
                                          ? `${accountName(accounts, f.account_id)} to ${accountName(accounts, f.to_account_id)}`
                                          : accountName(accounts, f.account_id) || 'default',
                                  ),
                                  h('td', {}, f.category || ''),
                                  h(
                                      'td',
                                      { class: 'num' },
                                      f.kind === 'transfer' ? '' : eur(f.monthly),
                                  ),
                                  h(
                                      'td',
                                      { class: 'row' },
                                      h(
                                          'button',
                                          {
                                              class: 'small ghost',
                                              onclick: () =>
                                                  openForm(
                                                      `Edit: ${f.name}`,
                                                      fields(accounts, f),
                                                      'Save changes',
                                                      (d) => api.put(`/flows/${f.id}`, d),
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
                                                  remove(`/flows/${f.id}`, `"${f.name}"`, refresh),
                                          },
                                          'Delete',
                                      ),
                                  ),
                              ),
                          ),
                  )
                : h(
                      'p',
                      { class: 'muted' },
                      'Nothing planned yet. Add your salary, rent, insurance, subscriptions and savings transfers below.',
                  ),
            h(
                'p',
                {},
                `Average per month: income ${eur(sum('income'))}, expenses ${eur(sum('expense'))}, difference `,
                money(sum('income') - sum('expense')),
            ),
            h(
                'p',
                { class: 'muted' },
                'Items pay out on their real dates (a yearly magazine in its own month), so the monthly budget and forecast show the true cash flow. One-off items use Repeats = once. Transfers move money between your accounts, for example into savings.',
            ),
        ),
        h('h3', {}, 'New planned item'),
        form(fields(accounts), 'Add item', async (d) => {
            await api.post('/flows', d);
            refresh();
        }),
    );
}
