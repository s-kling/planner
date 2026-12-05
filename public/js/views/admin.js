import { api } from '../api.js';
import { h, form, openForm } from '../ui.js';
import { remove } from '../editors.js';

export async function render(root, refresh) {
    const users = await api.get('/admin/users');
    root.append(
        h('h2', {}, 'Accounts'),
        h(
            'p',
            { class: 'muted' },
            'Everyone has a separate database: goals, pantry, finances and settings are never shared between accounts.',
        ),
        h(
            'div',
            { class: 'card' },
            h(
                'table',
                {},
                h(
                    'tr',
                    {},
                    ['Username', 'Role', 'Created', ''].map((t) => h('th', {}, t)),
                ),
                users.map((u) =>
                    h(
                        'tr',
                        {},
                        h('td', {}, u.username, u.me ? h('span', { class: 'tag' }, 'you') : ''),
                        h('td', {}, u.is_admin ? 'administrator' : 'user'),
                        h('td', {}, new Date(u.created).toLocaleDateString('en-GB')),
                        h(
                            'td',
                            { class: 'row' },
                            h(
                                'button',
                                {
                                    class: 'small ghost',
                                    onclick: () =>
                                        openForm(
                                            `New password for ${u.username}`,
                                            [
                                                {
                                                    name: 'password',
                                                    label: 'New password (at least 10 characters)',
                                                    type: 'password',
                                                    required: true,
                                                    autocomplete: 'new-password',
                                                    minlength: 10,
                                                },
                                            ],
                                            'Set password',
                                            (d) => api.post(`/admin/users/${u.id}/password`, d),
                                            refresh,
                                        ),
                                },
                                'Reset password',
                            ),
                            u.me
                                ? null
                                : h(
                                      'button',
                                      {
                                          class: 'small ghost',
                                          onclick: () =>
                                              remove(
                                                  `/admin/users/${u.id}`,
                                                  `the account "${u.username}" and ALL of its data`,
                                                  refresh,
                                              ),
                                      },
                                      'Delete',
                                  ),
                        ),
                    ),
                ),
            ),
            h(
                'p',
                { class: 'muted small' },
                'Resetting a password logs that person out everywhere. Deleting an account deletes its database for good.',
            ),
        ),
        h('h3', {}, 'New account'),
        form(
            [
                { name: 'username', label: 'Username', required: true, autocomplete: 'off' },
                {
                    name: 'password',
                    label: 'Password (at least 10 characters)',
                    type: 'password',
                    required: true,
                    autocomplete: 'new-password',
                    minlength: 10,
                },
                {
                    name: 'is_admin',
                    label: 'Administrator (can manage accounts)',
                    type: 'checkbox',
                },
            ],
            'Create account',
            async (d) => {
                await api.post('/admin/users', d);
                refresh();
            },
        ),
    );
}
