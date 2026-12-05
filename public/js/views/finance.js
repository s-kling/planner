import { h } from '../ui.js';
import * as overview from './finance/overview.js';
import * as accounts from './finance/accounts.js';
import * as planned from './finance/planned.js';
import * as transactions from './finance/transactions.js';
import * as forecast from './finance/forecast.js';
import * as savings from './finance/savings.js';
import * as receipts from './finance/receipts.js';
import * as stores from './finance/stores.js';
import * as history from './finance/history.js';
import * as settings from './finance/settings.js';

const TABS = [
    ['overview', 'Overview', overview],
    ['accounts', 'Accounts', accounts],
    ['planned', 'Income & expenses', planned],
    ['transactions', 'Transactions', transactions],
    ['receipts', 'Receipts', receipts],
    ['prices', 'Store prices', stores],
    ['savings', 'Savings goals', savings],
    ['history', 'History', history],
    ['forecast', 'Forecast', forecast],
    ['settings', 'Settings', settings],
];
let tab = 'overview';
export const setTab = (name) => {
    tab = name;
};

export async function render(root, refresh) {
    const body = h('div', { class: 'stack' });
    root.append(
        h('h2', {}, 'Finance'),
        h(
            'div',
            { class: 'row tabs', role: 'tablist' },
            TABS.map(([k, t]) =>
                h(
                    'button',
                    {
                        'role': 'tab',
                        'aria-selected': String(k === tab),
                        'class': k === tab ? '' : 'ghost',
                        'onclick': () => {
                            tab = k;
                            refresh();
                        },
                    },
                    t,
                ),
            ),
        ),
        body,
    );
    await TABS.find((t) => t[0] === tab)[2].render(body, refresh);
}
