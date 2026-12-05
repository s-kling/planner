import { api } from '../api.js';
import { h, form, openForm, qty, unitPrice, today } from '../ui.js';
import { DIMS, unitOptions, editItem, editUnit, editConsumption, remove } from '../editors.js';
import { setTab } from './finance.js';

let filter = '';
export async function render(root, refresh) {
    const q = filter ? `?item_id=${filter}&limit=50` : '?limit=50';
    const [items, units, uses] = await Promise.all([
        api.get('/pantry'),
        api.get('/units'),
        api.get('/consumption' + q),
    ]);
    const itemOpts = items.map((i) => ({ value: i.id, label: i.name })),
        unitOpts = unitOptions(units);
    const done = (fn) => async (d) => {
        await fn(d);
        refresh();
    };
    const th = (cols) =>
        h(
            'tr',
            {},
            cols.map((t) => h('th', {}, t)),
        );

    root.append(
        h('h2', {}, 'Pantry'),
        h(
            'div',
            { class: 'row' },
            h(
                'p',
                { class: 'muted' },
                'What you have, what runs out, and what you used. Groceries you buy are entered as receipts, with the store and any discounts.',
            ),
            h(
                'button',
                {
                    class: 'small',
                    onclick: () => {
                        setTab('receipts');
                        location.hash = '#finance';
                    },
                },
                'Enter a receipt',
            ),
        ),
        h(
            'div',
            { class: 'card' },
            items.length
                ? h(
                      'table',
                      {},
                      th(['Item', 'In stock', 'Runs out', 'Latest price', 'Priority', '']),
                      items.map((i) =>
                          h(
                              'tr',
                              {},
                              h(
                                  'td',
                                  {},
                                  i.name,
                                  i.flagged ? h('span', { class: 'tag warn' }, 'running low') : '',
                              ),
                              h('td', {}, qty(i.stock, i.dimension)),
                              h('td', {}, i.stock <= 0 ? 'empty' : i.runOut || 'unknown'),
                              h('td', {}, unitPrice(i.price_per_base, i.dimension)),
                              h('td', {}, i.priority),
                              h(
                                  'td',
                                  { class: 'row' },
                                  h(
                                      'button',
                                      {
                                          class: 'small ghost',
                                          onclick: () =>
                                              openForm(
                                                  `Correct stock: ${i.name}`,
                                                  [
                                                      {
                                                          name: 'quantity',
                                                          label: 'Actual amount left',
                                                          type: 'number',
                                                          required: true,
                                                          value: +i.stock.toFixed(2),
                                                      },
                                                      {
                                                          name: 'unit_id',
                                                          label: 'Unit',
                                                          options: unitOptions(
                                                              units.filter(
                                                                  (u) =>
                                                                      u.dimension === i.dimension,
                                                              ),
                                                          ),
                                                          value: units.find(
                                                              (u) => u.name === i.base_unit,
                                                          ).id,
                                                      },
                                                  ],
                                                  'Save stock',
                                                  (d) =>
                                                      api.post('/stock', { ...d, item_id: i.id }),
                                                  refresh,
                                              ),
                                      },
                                      'Correct stock',
                                  ),
                                  h(
                                      'button',
                                      { class: 'small ghost', onclick: () => editItem(i, refresh) },
                                      'Edit',
                                  ),
                                  h(
                                      'button',
                                      {
                                          class: 'small ghost',
                                          onclick: () =>
                                              remove(
                                                  `/items/${i.id}`,
                                                  `${i.name} and all its history`,
                                                  refresh,
                                              ),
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
                      'The pantry is empty. Enter a receipt and its items appear here.',
                  ),
        ),
        h('h3', {}, 'Log consumption'),
        form(
            [
                { name: 'date', label: 'Date', type: 'date', value: today() },
                { name: 'item_id', label: 'Item', options: itemOpts },
                { name: 'quantity', label: 'Amount used', type: 'number', required: true },
                { name: 'unit_id', label: 'Unit', options: unitOpts },
            ],
            'Save consumption',
            done((d) => api.post('/consumption', d)),
        ),
        h('h3', {}, 'History'),
        h(
            'label',
            {},
            'Show entries for',
            h(
                'select',
                {
                    onchange: (e) => {
                        filter = e.target.value;
                        refresh();
                    },
                },
                h('option', { value: '' }, 'All items'),
                items.map((i) =>
                    h(
                        'option',
                        { value: i.id, ...(String(i.id) === filter ? { selected: '' } : {}) },
                        i.name,
                    ),
                ),
            ),
        ),
        h(
            'div',
            { class: 'card' },
            h('h3', {}, 'Consumption and corrections'),
            uses.length
                ? h(
                      'table',
                      {},
                      th(['Date', 'Item', 'Amount', '']),
                      uses.map((c) =>
                          h(
                              'tr',
                              {},
                              h('td', {}, c.date),
                              h('td', {}, c.name),
                              h(
                                  'td',
                                  {},
                                  c.quantity < 0
                                      ? `+${qty(-c.quantity, c.dimension)} (correction)`
                                      : qty(c.quantity, c.dimension),
                              ),
                              h(
                                  'td',
                                  { class: 'row' },
                                  h(
                                      'button',
                                      {
                                          class: 'small ghost',
                                          onclick: () => editConsumption(c, units, refresh),
                                      },
                                      'Edit',
                                  ),
                                  h(
                                      'button',
                                      {
                                          class: 'small ghost',
                                          onclick: () =>
                                              remove(`/consumption/${c.id}`, 'this entry', refresh),
                                      },
                                      'Delete',
                                  ),
                              ),
                          ),
                      ),
                  )
                : h('p', { class: 'muted' }, 'Nothing consumed yet.'),
        ),
        h(
            'div',
            { class: 'grid' },
            h(
                'div',
                {},
                h('h3', {}, 'New item'),
                form(
                    [
                        { name: 'name', label: 'Name', required: true },
                        { name: 'dimension', label: 'Measured in', options: DIMS },
                        {
                            name: 'priority',
                            label: 'Shopping priority (10 = essential)',
                            type: 'number',
                            value: 5,
                        },
                        {
                            name: 'weekly_target',
                            label: 'Weekly use, base units (optional)',
                            type: 'number',
                        },
                    ],
                    'Add item',
                    done((d) => api.post('/items', d)),
                ),
            ),
            h(
                'div',
                {},
                h('h3', {}, 'Units'),
                h(
                    'div',
                    { class: 'card' },
                    h(
                        'table',
                        {},
                        units.map((u) =>
                            h(
                                'tr',
                                {},
                                h('td', {}, u.name),
                                h('td', { class: 'muted' }, `${u.dimension}, ×${u.factor}`),
                                h(
                                    'td',
                                    { class: 'row' },
                                    h(
                                        'button',
                                        {
                                            class: 'small ghost',
                                            onclick: () => editUnit(u, refresh),
                                        },
                                        'Edit',
                                    ),
                                    h(
                                        'button',
                                        {
                                            class: 'small ghost',
                                            onclick: () =>
                                                remove(`/units/${u.id}`, `unit ${u.name}`, refresh),
                                        },
                                        'Delete',
                                    ),
                                ),
                            ),
                        ),
                    ),
                ),
                form(
                    [
                        { name: 'name', label: 'New unit', required: true },
                        { name: 'dimension', label: 'Measured in', options: DIMS },
                        {
                            name: 'factor',
                            label: 'Base units per 1 (g, ml, piece)',
                            type: 'number',
                            required: true,
                        },
                    ],
                    'Add unit',
                    done((d) => api.post('/units', d)),
                ),
            ),
        ),
    );
}
