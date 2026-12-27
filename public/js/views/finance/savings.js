import { api } from '../../api.js';
import { h, form, openForm, eur, today } from '../../ui.js';
import { remove } from '../../editors.js';
import { th, accountOptions } from './shared.js';

const fields = (accounts, g = {}) => [
    { name: 'name', label: 'Goal (a car, a trip ...)', required: true, value: g.name, wide: true },
    { name: 'amount', label: 'Amount to reach €', type: 'number', required: true, value: g.amount },
    { name: 'deadline', label: 'By', type: 'date', required: true, value: g.deadline },
    {
        name: 'account_id',
        label: 'Saved in',
        options: accountOptions(accounts, '(my total net worth)'),
        value: g.account_id ?? '',
    },
];

export async function render(root, refresh) {
    const [goals, accounts, { summary: s }] = await Promise.all([
        api.get('/saving-goals'),
        api.get('/accounts'),
        api.get('/finance'),
    ]);
    const note = {
        goals: `Target surplus: ${eur(s.target_surplus)} per month, calculated from your goals. Enter your own under Settings to override it.`,
        manual: `Target surplus: ${eur(s.target_surplus)} per month (entered by you). Your goals need ${eur(s.goals_required)} per month on top of what is already planned.`,
        none: 'Add a goal and the monthly surplus you should aim for is calculated from it.',
    }[s.target_source];
    root.append(
        h(
            'p',
            { class: 'muted' },
            'A goal says how much you want by when. The forecast shows where you will be without extra effort, and the gap is spread over the months left (interest of the chosen account helps).',
        ),
        h(
            'div',
            { class: 'card' },
            goals.length
                ? h(
                      'table',
                      {},
                      th(['Goal', 'Saved', 'By', 'Forecast then', 'Save per month', '']),
                      goals.map((g) =>
                          h(
                              'tr',
                              {},
                              h(
                                  'td',
                                  {},
                                  g.name,
                                  g.warning ? h('div', { class: 'tag warn' }, g.warning) : '',
                              ),
                              h(
                                  'td',
                                  {},
                                  `${eur(g.saved)} of ${eur(g.amount)}`,
                                  h(
                                      'div',
                                      { class: 'bar' },
                                      h('span', { style: `width:${g.progress}%` }),
                                  ),
                              ),
                              h(
                                  'td',
                                  {},
                                  g.deadline,
                                  h(
                                      'div',
                                      { class: 'muted small' },
                                      `${g.months_left} month${g.months_left > 1 ? 's' : ''} left`,
                                  ),
                              ),
                              h(
                                  'td',
                                  { class: 'num' },
                                  eur(g.projected),
                                  h(
                                      'div',
                                      {},
                                      h(
                                          'span',
                                          { class: `tag ${g.on_track ? 'good' : 'warn'}` },
                                          g.on_track ? 'on track' : `${eur(g.gap)} short`,
                                      ),
                                  ),
                              ),
                              h(
                                  'td',
                                  { class: 'num' },
                                  g.on_track ? eur(0) : eur(g.required_monthly),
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
                                                  `Edit: ${g.name}`,
                                                  fields(accounts, g),
                                                  'Save changes',
                                                  (d) => api.put(`/saving-goals/${g.id}`, d),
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
                                                  `/saving-goals/${g.id}`,
                                                  `"${g.name}"`,
                                                  refresh,
                                              ),
                                      },
                                      'Delete',
                                  ),
                              ),
                          ),
                      ),
                  )
                : h('p', { class: 'muted' }, 'No savings goals yet.'),
            h('p', {}, note),
        ),
        h('h3', {}, 'New savings goal'),
        form(fields(accounts, { deadline: today() }), 'Add goal', async (d) => {
            await api.post('/saving-goals', d);
            refresh();
        }),
    );
}
