import { api } from '../api.js';
import { h, form, modal, openForm, today } from '../ui.js';
import { goalFields, editGoal, logProgress, statusTag, remove } from '../editors.js';
import { addWithRanking } from '../ranking.js';

async function history(g, refresh) {
    const rows = await api.get(`/goals/${g.id}/progress`);
    const d = modal(
        `Progress entries: ${g.name}`,
        rows.length
            ? h(
                  'table',
                  {},
                  h(
                      'tr',
                      {},
                      ['Date', 'Amount', ''].map((t) => h('th', {}, t)),
                  ),
                  rows.map((r) =>
                      h(
                          'tr',
                          {},
                          h('td', {}, r.date),
                          h('td', {}, r.amount),
                          h(
                              'td',
                              { class: 'row' },
                              h(
                                  'button',
                                  {
                                      class: 'small',
                                      onclick: () => {
                                          d.close();
                                          openForm(
                                              'Edit entry',
                                              [
                                                  {
                                                      name: 'date',
                                                      label: 'Date',
                                                      type: 'date',
                                                      value: r.date,
                                                      required: true,
                                                  },
                                                  {
                                                      name: 'amount',
                                                      label: 'Amount',
                                                      type: 'number',
                                                      value: r.amount,
                                                      required: true,
                                                  },
                                              ],
                                              'Save changes',
                                              (x) => api.put(`/progress/${r.id}`, x),
                                              refresh,
                                          );
                                      },
                                  },
                                  'Edit',
                              ),
                              h(
                                  'button',
                                  {
                                      class: 'small ghost',
                                      onclick: () => {
                                          d.close();
                                          remove(`/progress/${r.id}`, 'this entry', refresh);
                                      },
                                  },
                                  'Delete',
                              ),
                          ),
                      ),
                  ),
              )
            : h('p', { class: 'muted' }, 'Nothing logged yet.'),
    );
}

export async function render(root, refresh) {
    const goals = await api.get('/goals');
    root.append(
        h('h2', {}, 'Goals'),
        form(
            goalFields().map((f) =>
                f.name === 'priority'
                    ? { ...f, label: 'Rough priority (10 = highest), refined next' }
                    : f,
            ),
            'Add goal',
            (d) => addWithRanking(d, refresh),
        ),
        h(
            'div',
            { class: 'card' },
            goals.length
                ? h(
                      'table',
                      {},
                      h(
                          'tr',
                          {},
                          ['Goal', 'Progress', 'Plan', 'Priority', 'Left', 'Index', ''].map((t) =>
                              h('th', {}, t),
                          ),
                      ),
                      goals.map((g) =>
                          h(
                              'tr',
                              {},
                              h(
                                  'td',
                                  {},
                                  g.name,
                                  h(
                                      'div',
                                      { class: 'muted' },
                                      g.type + (g.notes ? `, ${g.notes}` : ''),
                                  ),
                              ),
                              h(
                                  'td',
                                  {},
                                  g.type === 'checkmark'
                                      ? g.done
                                          ? 'done'
                                          : 'open'
                                      : [
                                            `${+g.progress.toFixed(1)} / ${g.target}`,
                                            h(
                                                'div',
                                                { class: 'bar' },
                                                h('span', {
                                                    style: `width:${Math.min(100, (g.progress / g.target) * 100)}%`,
                                                }),
                                            ),
                                        ],
                              ),
                              h(
                                  'td',
                                  {},
                                  g.perWeek != null ? `${+g.perWeek.toFixed(1)} / week ` : '',
                                  statusTag(g, refresh),
                                  g.atRisk ? h('span', { class: 'tag warn' }, 'at risk') : '',
                              ),
                              h('td', {}, g.priority),
                              h(
                                  'td',
                                  {},
                                  g.upcoming
                                      ? h('span', { class: 'tag' }, `starts in ${g.startsIn} d`)
                                      : g.overdue
                                        ? h('span', { class: 'tag bad' }, 'overdue')
                                        : `${g.daysLeft} d`,
                              ),
                              h('td', {}, g.index == null ? '–' : g.index.toFixed(3)),
                              h(
                                  'td',
                                  { class: 'row' },
                                  g.done
                                      ? null
                                      : g.type === 'checkmark'
                                        ? h(
                                              'button',
                                              {
                                                  class: 'small',
                                                  onclick: async () => {
                                                      await api.put(`/goals/${g.id}`, {
                                                          done: true,
                                                      });
                                                      refresh();
                                                  },
                                              },
                                              'Mark done',
                                          )
                                        : h(
                                              'button',
                                              {
                                                  class: 'small',
                                                  onclick: () => logProgress(g, refresh),
                                              },
                                              'Log progress',
                                          ),
                                  h(
                                      'button',
                                      { class: 'small ghost', onclick: () => editGoal(g, refresh) },
                                      'Edit',
                                  ),
                                  g.type === 'checkmark'
                                      ? null
                                      : h(
                                            'button',
                                            {
                                                class: 'small ghost',
                                                onclick: () => history(g, refresh),
                                            },
                                            'Entries',
                                        ),
                                  h(
                                      'button',
                                      {
                                          class: 'small ghost',
                                          onclick: () =>
                                              remove(`/goals/${g.id}`, `"${g.name}"`, refresh),
                                      },
                                      'Delete',
                                  ),
                              ),
                          ),
                      ),
                  )
                : h('p', { class: 'muted' }, 'No goals yet. Add your first one above.'),
        ),
    );
}
