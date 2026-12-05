import { api } from '../../api.js';
import { h, eur } from '../../ui.js';
import { th, money } from './shared.js';

export async function render(root) {
    const [{ summary: s }, goals] = await Promise.all([
        api.get('/finance'),
        api.get('/saving-goals'),
    ]);
    const max = Math.max(1, ...s.categories.map((c) => c.amount));
    root.append(
        h(
            'div',
            { class: 'grid' },
            h(
                'section',
                { class: 'card' },
                h('h3', {}, 'Net worth'),
                h('p', { class: 'big' }, money(s.netWorth)),
                s.accounts.length
                    ? h(
                          'table',
                          {},
                          s.accounts.map((a) =>
                              h(
                                  'tr',
                                  {},
                                  h(
                                      'td',
                                      {},
                                      a.name,
                                      h(
                                          'div',
                                          { class: 'muted' },
                                          `${a.type}${a.interest_rate ? `, ${a.interest_rate} % interest` : ''}`,
                                      ),
                                  ),
                                  h('td', { class: 'num' }, money(a.current)),
                              ),
                          ),
                      )
                    : h(
                          'p',
                          { class: 'muted' },
                          'Add your accounts on the Accounts tab to get started.',
                      ),
            ),
            h(
                'section',
                { class: 'card' },
                h('h3', {}, `This month (${s.month})`),
                h(
                    'table',
                    {},
                    [
                        ['Income', s.income],
                        ['Expenses', -s.expenses],
                        ['Projected surplus', s.projectedSurplus],
                        ['Target surplus', s.target_surplus],
                    ].map(([k, v]) =>
                        h('tr', {}, h('td', {}, k), h('td', { class: 'num' }, money(v))),
                    ),
                ),
                h(
                    'p',
                    {},
                    h(
                        'span',
                        { class: `tag ${s.onTrack ? 'good' : 'warn'}` },
                        s.onTrack ? 'on track' : 'behind target',
                    ),
                ),
                h(
                    'p',
                    {},
                    h('span', { class: 'big' }, eur(s.weeklyBudget)),
                    ` weekly shopping budget, ${s.weeksLeft} week${s.weeksLeft > 1 ? 's' : ''} left`,
                ),
                h(
                    'p',
                    { class: 'muted' },
                    s.target_source === 'none'
                        ? 'Informational only. It does not change your goal plan. The shopping suggestion tries to stay within it.'
                        : `Target surplus ${eur(s.target_surplus)} a month, ${s.target_source === 'goals' ? 'calculated from your savings goals' : 'entered by you'}.`,
                ),
            ),
            goals.length
                ? h(
                      'section',
                      { class: 'card' },
                      h('h3', {}, 'Savings goals'),
                      goals.map((g) =>
                          h(
                              'div',
                              { class: 'trow' },
                              h(
                                  'div',
                                  { class: 'tname' },
                                  g.name,
                                  h(
                                      'div',
                                      { class: 'muted small' },
                                      `${eur(g.saved)} of ${eur(g.amount)} by ${g.deadline}`,
                                  ),
                              ),
                              h(
                                  'div',
                                  { class: 'mono' },
                                  g.on_track ? 'on track' : `${eur(g.required_monthly)} / mo`,
                              ),
                              h(
                                  'div',
                                  { class: 'bar', style: 'grid-column:1 / -1' },
                                  h('span', { style: `width:${g.progress}%` }),
                              ),
                          ),
                      ),
                  )
                : null,
            h(
                'section',
                { class: 'card' },
                h('h3', {}, 'Where the money goes this month'),
                s.categories.length
                    ? h(
                          'table',
                          {},
                          s.categories.map((c) =>
                              h(
                                  'tr',
                                  {},
                                  h('td', {}, c.category),
                                  h('td', { class: 'num' }, eur(c.amount)),
                                  h(
                                      'td',
                                      { style: 'width:40%' },
                                      h(
                                          'div',
                                          { class: 'bar' },
                                          h('span', { style: `width:${(c.amount / max) * 100}%` }),
                                      ),
                                  ),
                              ),
                          ),
                      )
                    : h('p', { class: 'muted' }, 'No expenses this month.'),
            ),
            h(
                'section',
                { class: 'card' },
                h('h3', {}, 'Last six months'),
                h(
                    'table',
                    {},
                    th(['Month', 'Income', 'Expenses', 'Net']),
                    s.history.map((m) =>
                        h(
                            'tr',
                            {},
                            h('td', {}, m.month),
                            h('td', { class: 'num' }, eur(m.income)),
                            h('td', { class: 'num' }, eur(m.expenses)),
                            h('td', { class: 'num' }, money(m.net)),
                        ),
                    ),
                ),
                h(
                    'p',
                    { class: 'muted' },
                    'Based on your planned items, transactions, grocery purchases and event costs.',
                ),
            ),
        ),
    );
}
