import { api } from './api.js';
import { openForm } from './ui.js';

export const changePassword = () =>
    openForm(
        'Change password',
        [
            {
                name: 'current',
                label: 'Current password',
                type: 'password',
                required: true,
                autocomplete: 'current-password',
            },
            {
                name: 'next',
                label: 'New password (at least 10 characters)',
                type: 'password',
                required: true,
                autocomplete: 'new-password',
                minlength: 10,
            },
            {
                name: 'again',
                label: 'Repeat new password',
                type: 'password',
                required: true,
                autocomplete: 'new-password',
            },
        ],
        'Change password',
        async (d) => {
            if (d.next !== d.again) throw new Error('The two new passwords are different');
            await api.post('/auth/password', { current: d.current, next: d.next });
            alert('Password changed. Your other sessions were logged out.');
        },
    );
