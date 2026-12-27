import { api } from './api.js';
import { h, form, modal, openForm, remove, today } from './ui.js';

const TYPES = ['quantitative', 'checkmark', 'recurring'].map((t) => ({ value: t, label: t }));
export const DIMS = ['mass', 'volume', 'count'].map((d) => ({ value: d, label: d }));
export const unitOptions = (units) =>
    units.map((u) => ({ value: u.id, label: `${u.name} (${u.dimension})` }));
const baseUnit = (units, name) => units.find((u) => u.name === name).id;

export const goalFields = (g = {}) => [
    { name: 'name', label: 'Goal', required: true, value: g.name, wide: true },
    { name: 'type', label: 'Type', options: TYPES, value: g.type },
    {
        name: 'target',
        label: 'Target (amount, or per week)',
        type: 'number',
        value: g.target,
        required: true,
        showWhen: { field: 'type', values: ['quantitative', 'recurring'] },
    },
    {
        name: 'priority',
        label: 'Priority (10 = highest)',
        type: 'number',
        value: g.priority ?? 5,
        required: true,
    },
    { name: 'deadline', label: 'Deadline', type: 'date', value: g.deadline, required: true },
    { name: 'start', label: 'Starts (optional, blank = now)', type: 'date', value: g.start },
    { name: 'notes', label: 'Notes', value: g.notes, wide: true },
];
export const editGoal = (g, refresh) =>
    openForm(
        `Edit goal: ${g.name}`,
        [
            ...goalFields(g),
            {
                name: 'done',
                label: 'Completed (checkmark and recurring goals)',
                type: 'checkbox',
                value: g.done,
            },
        ],
        'Save changes',
        (d) => api.put(`/goals/${g.id}`, d),
        refresh,
    );
export const editEvent = (e, refresh) =>
    openForm(
        'Edit event',
        [
            { name: 'title', label: 'Event', required: true, value: e.title, wide: true },
            { name: 'date', label: 'Date', type: 'date', required: true, value: e.date },
            { name: 'cost', label: 'Cost in €', type: 'number', value: e.cost },
            { name: 'notes', label: 'Notes', value: e.notes, wide: true },
        ],
        'Save changes',
        (d) => api.put(`/events/${e.id}`, d),
        refresh,
    );
export const editItem = (i, refresh) =>
    openForm(
        `Edit item: ${i.name}`,
        [
            { name: 'name', label: 'Name', required: true, value: i.name },
            { name: 'dimension', label: 'Measured in', options: DIMS, value: i.dimension },
            {
                name: 'priority',
                label: 'Shopping priority (10 = essential)',
                type: 'number',
                value: i.priority,
            },
            {
                name: 'weekly_target',
                label: 'Weekly use, base units (optional)',
                type: 'number',
                value: i.weekly_target,
            },
        ],
        'Save changes',
        (d) => api.put(`/items/${i.id}`, d),
        refresh,
    );
export const editUnit = (u, refresh) =>
    openForm(
        `Edit unit: ${u.name}`,
        [
            { name: 'name', label: 'Name', required: true, value: u.name },
            { name: 'dimension', label: 'Measured in', options: DIMS, value: u.dimension },
            {
                name: 'factor',
                label: 'Base units per 1 (g, ml, piece)',
                type: 'number',
                required: true,
                value: u.factor,
            },
        ],
        'Save changes',
        (d) => api.put(`/units/${u.id}`, d),
        refresh,
    );
export const editConsumption = (c, units, refresh) =>
    openForm(
        `Edit use: ${c.name}`,
        [
            { name: 'date', label: 'Date', type: 'date', required: true, value: c.date },
            {
                name: 'quantity',
                label: `Amount (${c.base_unit})`,
                type: 'number',
                required: true,
                value: Math.abs(c.quantity),
            },
            {
                name: 'unit_id',
                label: 'Unit',
                options: unitOptions(units.filter((u) => u.dimension === c.dimension)),
                value: baseUnit(units, c.base_unit),
            },
        ],
        'Save changes',
        (d) => api.put(`/consumption/${c.id}`, d),
        refresh,
    );
export const logProgress = (g, refresh) =>
    openForm(
        `Log progress: ${g.name}`,
        [
            { name: 'date', label: 'Date', type: 'date', value: today(), required: true },
            { name: 'amount', label: 'Amount', type: 'number', required: true },
        ],
        'Log',
        (d) => api.post(`/goals/${g.id}/progress`, d),
        refresh,
    );
const SCOPES = [
    ['today', 'Today'],
    ['week', 'Rest of this week'],
    ['nextweek', 'Next week'],
    ['month', 'Rest of this month'],
    ['nextmonth', 'Next month'],
    ['year', 'Rest of this year'],
    ['custom', 'Custom period (dates below)'],
].map(([value, label]) => ({ value, label }));

/** Popup for a goal that is behind: choose which plan the missed amount goes onto. */
export async function catchUp(g, refresh) {
    const f = await api.get(`/goals/${g.id}`);
    const active = f.catchups.filter((p) => p.left > 0 && p.end >= today());
    let d;
    const form_ =
        f.uncovered > 0
            ? form(
                  [
                      {
                          name: 'amount',
                          label: `Amount to make up (max ${f.uncovered})`,
                          type: 'number',
                          required: true,
                          value: f.uncovered,
                      },
                      { name: 'scope', label: 'Put it on', options: SCOPES, value: 'today' },
                      {
                          name: 'start',
                          label: 'Custom from',
                          type: 'date',
                          showWhen: { field: 'scope', value: 'custom' },
                      },
                      {
                          name: 'end',
                          label: 'Custom to',
                          type: 'date',
                          showWhen: { field: 'scope', value: 'custom' },
                      },
                  ],
                  'Distribute',
                  async (data) => {
                      await api.post(`/goals/${g.id}/catchup`, data);
                      d.close();
                      refresh();
                  },
              )
            : h(
                  'p',
                  { class: 'muted' },
                  'Everything you are behind is already assigned to a period.',
              );
    d = modal(
        `Catch up: ${f.name}`,
        h(
            'p',
            {},
            f.behindBy
                ? `You are ${f.behindBy} behind schedule (${+f.progress.toFixed(1)} done, ${f.expected} expected so far).`
                : 'You are on schedule.',
            ' Choose where the missed amount goes. Anything not assigned stays spread evenly over the rest of the plan.',
        ),
        active.length
            ? h(
                  'ul',
                  {},
                  active.map((p) =>
                      h(
                          'li',
                          {},
                          `${p.left} still to do between ${p.start} and ${p.end} `,
                          h(
                              'button',
                              {
                                  class: 'small ghost',
                                  onclick: async () => {
                                      await api.del(`/catchups/${p.id}`);
                                      d.close();
                                      refresh();
                                  },
                              },
                              'Cancel',
                          ),
                      ),
                  ),
              )
            : null,
        form_,
    );
}
/** Goal status as a tag. A goal that is behind (or catching up) opens the catch-up popup when clicked. */
export function statusTag(g, refresh) {
    if (!g || !g.status) return '';
    if (g.status === 'ahead') return h('span', { class: 'tag good' }, 'ahead');
    return h(
        'button',
        {
            class: 'tag warn',
            title: 'Click to choose when to make this up',
            onclick: () => catchUp(g, refresh),
        },
        g.status,
    );
}
export { remove };
