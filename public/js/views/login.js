import { api } from '../api.js';
import { h, form } from '../ui.js';

/** First run: create the administrator. Otherwise: log in. */
export function renderAuth(root, mode, done) {
    const setup = mode === 'setup',
        pw = (name, label, auto) => ({
            name,
            label,
            type: 'password',
            required: true,
            autocomplete: auto,
            minlength: setup ? 10 : undefined,
        });
    root.replaceChildren(
        h(
            'div',
            { class: 'auth' },
            h('h2', {}, setup ? 'Welcome to Ledger' : 'Log in'),
            setup
                ? h(
                      'p',
                      { class: 'muted' },
                      'There is no account yet. Create the administrator account: it can create accounts for other people, and every account keeps its own separate data.',
                  )
                : null,
            form(
                [
                    {
                        name: 'username',
                        label: 'Username',
                        required: true,
                        autocomplete: 'username',
                    },
                    pw('password', 'Password', setup ? 'new-password' : 'current-password'),
                    ...(setup ? [pw('again', 'Repeat password', 'new-password')] : []),
                ],
                setup ? 'Create administrator account' : 'Log in',
                async (d) => {
                    if (setup && d.password !== d.again)
                        throw new Error('The two passwords are different');
                    await api.post(setup ? '/auth/setup' : '/auth/login', {
                        username: d.username,
                        password: d.password,
                    });
                    done();
                },
            ),
            setup
                ? h(
                      'p',
                      { class: 'muted small' },
                      'Username: 3 to 40 letters, digits, dot, dash or underscore. Password: at least 10 characters.',
                  )
                : null,
        ),
    );
}
