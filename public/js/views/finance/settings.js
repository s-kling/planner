import { api } from '../../api.js';
import { h, form } from '../../ui.js';
import { accountOptions } from './shared.js';

export async function render(root, refresh) {
    const [{ settings: c }, accounts] = await Promise.all([
        api.get('/finance'),
        api.get('/accounts'),
    ]);
    const num = (name, label) => ({ name, label, type: 'number', value: c[name] });
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const generalFields = [
        ...(accounts.length
            ? [
                  {
                      name: 'default_account_id',
                      label: 'Pays groceries and event costs',
                      options: accountOptions(accounts, '(first account)'),
                      value: c.default_account_id || '',
                  },
              ]
            : []),
        num('trip_cost', 'Cost of an extra shop visit (€)'),
        num('lead_days', 'Warn when stock lasts this many days'),
        num('horizon_days', 'Shopping covers this many days'),
        num('decay', 'Weight of older batches (0 to 1)'),
    ];
    const generalForm = form(generalFields, 'Save shopping settings', async (data) => {
        await api.put('/settings', data);
        refresh();
    });

    const manual = h('input', { id: 'settings-target-manual', type: 'checkbox' });
    manual.checked = !!c.target_surplus_manual;
    const targetAmount = h('input', {
        id: 'settings-target-value',
        type: 'number',
        min: '0',
        step: '0.01',
        value: c.target_surplus_manual ? c.target_surplus : '',
    });
    targetAmount.required = manual.checked;
    const targetLabel = h(
        'label',
        { class: 'settings-conditional', for: 'settings-target-value' },
        'Monthly target (€)',
        targetAmount,
    );
    targetLabel.hidden = !manual.checked;
    const targetHint = h(
        'p',
        { class: 'muted settings-help' },
        manual.checked
            ? 'Your shopping plan will use the monthly target you set.'
            : 'The target is calculated from your active savings goals.',
    );
    const targetError = h('p', { class: 'err', role: 'alert' });
    const targetForm = h(
        'form',
        { class: 'card form settings-card settings-target' },
        h(
            'label',
            { class: 'settings-toggle', for: 'settings-target-manual' },
            manual,
            h('span', {}, 'Set a monthly target manually'),
        ),
        targetHint,
        targetLabel,
        h('button', {}, 'Save target'),
        targetError,
    );
    manual.addEventListener('change', () => {
        targetLabel.hidden = !manual.checked;
        targetAmount.required = manual.checked;
        targetHint.textContent = manual.checked
            ? 'Your shopping plan will use the monthly target you set.'
            : 'The target is calculated from your active savings goals.';
    });
    targetForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        targetError.textContent = '';
        try {
            await api.put('/settings', {
                target_surplus: manual.checked ? Number(targetAmount.value) : '',
            });
            refresh();
        } catch (error) {
            targetError.textContent = error.message;
        }
    });

    const availabilityForm = form(
        days.map((day) => {
            const key = `plan_hours_${day.toLowerCase()}`;
            return {
                name: key,
                label: `${day} (hours, 0–24)`,
                type: 'number',
                value: c[key],
            };
        }),
        'Save availability',
        async (data) => {
            await api.put('/settings', data);
            refresh();
        },
    );
    const availabilityInputs = [...availabilityForm.querySelectorAll('input[type="number"]')];
    availabilityInputs.forEach((input) => {
        input.min = '0';
        input.max = '24';
    });
    const availabilitySummary = h('p', { class: 'muted settings-summary', 'aria-live': 'polite' });
    const updateAvailability = () => {
        const values = availabilityInputs.map((input) => Number(input.value) || 0);
        const activeDays = values.filter((hours) => hours > 0).length;
        const hours = values.reduce((total, value) => total + value, 0);
        availabilityInputs.forEach((input, index) => {
            input.parentElement.classList.toggle('is-active', values[index] > 0);
        });
        availabilitySummary.textContent =
            `${hours.toLocaleString(undefined, { maximumFractionDigits: 1 })} hours across ` +
            `${activeDays} active day${activeDays === 1 ? '' : 's'} each week`;
    };
    availabilityInputs.forEach((input) => input.addEventListener('input', updateAvailability));
    updateAvailability();

    root.append(
        h(
            'div',
            { class: 'settings-heading' },
            h('h3', {}, 'Make it yours'),
            h(
                'p',
                { class: 'muted' },
                'Tune your shopping suggestions, monthly target and weekly planning time.',
            ),
        ),
        h(
            'div',
            { class: 'settings-layout' },
            h(
                'section',
                { class: 'settings-section' },
                h('h3', {}, 'Shopping preferences'),
                h(
                    'p',
                    { class: 'muted settings-help' },
                    accounts.length
                        ? 'Choose how pantry alerts and shopping suggestions work.'
                        : 'Add a finance account to choose where grocery and event costs are recorded.',
                ),
                generalForm,
            ),
            h(
                'section',
                { class: 'settings-section' },
                h('h3', {}, 'Monthly surplus'),
                h(
                    'p',
                    { class: 'muted settings-help' },
                    'Use a savings-goal estimate or set the monthly amount your shopping plan should aim for.',
                ),
                targetForm,
            ),
            h(
                'section',
                { class: 'settings-section settings-wide' },
                h('h3', {}, 'Weekly availability'),
                h(
                    'p',
                    { class: 'muted settings-help' },
                    'Set how much time you can spend on planned goals each day. Weekly goal amounts are ' +
                        'apportioned by these weights; whole-number amounts are rounded to the closest ' +
                        'practical split. Keep at least one day above 0.',
                ),
                availabilitySummary,
                availabilityForm,
            ),
            h(
                'section',
                { class: 'settings-section settings-wide' },
                h('h3', {}, 'Backup'),
                h('p', { class: 'muted settings-help' }, 'Export a copy of your data or restore from a backup file.'),
                h(
                    'div',
                    { class: 'card settings-card settings-backup' },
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
                        { class: 'settings-import' },
                        'Import JSON (replaces all data)',
                        h('input', {
                            type: 'file',
                            accept: 'application/json',
                            onchange: async (event) => {
                                const file = event.target.files[0];
                                if (!file || !confirm('Replace all current data with this file?')) return;
                                await api.post('/import', JSON.parse(await file.text()));
                                refresh();
                            },
                        }),
                    ),
                ),
            ),
        ),
    );
}
