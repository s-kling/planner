import { api } from './api.js';
import { h } from './ui.js';
import { changePassword } from './account.js';
import { renderAuth } from './views/login.js';
import * as dashboard from './views/dashboard.js';
import * as goals from './views/goals.js';
import * as calendar from './views/calendar.js';
import * as pantry from './views/pantry.js';
import * as finance from './views/finance.js';
import * as admin from './views/admin.js';

const routes = { dashboard, goals, calendar, pantry, finance, admin };
const labels = {
    dashboard: 'Dashboard',
    goals: 'Goals',
    calendar: 'Calendar',
    pantry: 'Pantry',
    finance: 'Finance',
    admin: 'Accounts',
};
const nav = () => document.getElementById('nav'),
    bar = () => document.getElementById('userbar'),
    root = () => document.getElementById('view');
let user = null;

async function show() {
    const allowed = Object.keys(routes).filter((r) => r !== 'admin' || user.is_admin);
    const name = allowed.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'dashboard';
    nav().replaceChildren(
        ...allowed.map((r) =>
            h('a', { href: '#' + r, class: r === name ? 'active' : '' }, labels[r]),
        ),
    );
    root().replaceChildren();
    try {
        await routes[name].render(root(), show);
    } catch (e) {
        if (e.message !== 'Please log in') root().append(h('p', { class: 'err' }, e.message));
    }
}

/** Decides what to show: first-run setup, the login form, or the app. */
async function boot() {
    const status = await api.get('/auth/status');
    user = status.user;
    if (!user) {
        nav().replaceChildren();
        bar().replaceChildren();
        return renderAuth(root(), status.setup ? 'setup' : 'login', boot);
    }
    bar().replaceChildren(
        h('span', { class: 'muted' }, user.username),
        h('button', { class: 'small ghost', onclick: changePassword }, 'Password'),
        h(
            'button',
            {
                class: 'small ghost',
                onclick: async () => {
                    await api.post('/auth/logout');
                    boot();
                },
            },
            'Log out',
        ),
    );
    return show();
}
window.addEventListener('hashchange', () => {
    if (user) show();
});
window.addEventListener('auth-required', () => {
    user = null;
    boot();
});
boot();
