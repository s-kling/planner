import { api } from '../../api.js';
import { h, form } from '../../ui.js';
import { accountOptions } from './shared.js';

export async function render(root, refresh) {
    const [{ settings: c }, accounts] = await Promise.all([
        api.get('/finance'),
        api.get('/accounts'),
    ]);
    const num = (name, label) => ({ name, label, type: 'number', value: c[name] });
    root.append(
        form(
            [
                {
                    name: 'default_account_id',
                    label: 'Pays groceries and event costs',
                    options: accountOptions(accounts, '(first account)'),
                    value: c.default_account_id || '',
                },
                {
                    name: 'target_surplus',
                    label: 'Target surplus per month € (empty = calculate from savings goals)',
                    type: 'number',
                    value: c.target_surplus_manual ? c.target_surplus : '',
                },
                num('trip_cost', 'Cost of one extra shop visit € (time, travel)'),
                num('lead_days', 'Warn when stock lasts this many days'),
                num('horizon_days', 'Shopping covers this many days'),
                num('decay', 'Weight of older batches (0 to 1)'),
            ],
            'Save settings',
            async (d) => {
                await api.put('/settings', d);
                refresh();
            },
        ),
        h('h3', {}, 'Backup'),
        h(
            'div',
            { class: 'row' },
            h(
                'button',
                {
                    class: 'ghost',
                    onclick: async () => {
                        const blob = new Blob([JSON.stringify(await api.get('/export'), null, 2)], {
                            type: 'application/json',
                        });
                        h('a', {
                            href: URL.createObjectURL(blob),
                            download: 'ledger-backup.json',
                        }).click();
                    },
                },
                'Export JSON',
            ),
            h(
                'label',
                {},
                'Import JSON (replaces all data)',
                h('input', {
                    type: 'file',
                    accept: 'application/json',
                    onchange: async (e) => {
                        if (!confirm('Replace all current data with this file?')) return;
                        await api.post('/import', JSON.parse(await e.target.files[0].text()));
                        refresh();
                    },
                }),
            ),
        ),
    );
}
