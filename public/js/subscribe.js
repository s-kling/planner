import { api } from './api.js';
import { h, modal } from './ui.js';

/** Shows the private feed address for Google / Apple Calendar. The feed is read-only and one-way. */
export async function subscribe() {
    const { path } = await api.get('/feed');
    const https = location.origin + path,
        webcal = https.replace(/^https?:/, 'webcal:');
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    const copy = h(
        'button',
        {
            onclick: async () => {
                try {
                    await navigator.clipboard.writeText(https);
                    copy.textContent = 'Copied';
                } catch {
                    field.select();
                }
            },
        },
        'Copy link',
    );
    const field = h('input', {
        'value': https,
        'readonly': '',
        'aria-label': 'Calendar feed address',
        'onfocus': (e) => e.target.select(),
    });
    let d;
    d = modal(
        'Subscribe in Google or Apple Calendar',
        h(
            'p',
            {},
            'A read-only calendar with your planned work per day, deadlines, goal starts, events and the suggested shopping trip for the next 90 days. Nothing you change in Google or Apple is sent back.',
        ),
        h('div', { class: 'copyrow' }, field, copy),
        h(
            'div',
            { class: 'row' },
            h('a', { class: 'btnlink', href: webcal }, 'Open in calendar app'),
            h(
                'a',
                { class: 'btnlink', href: path, download: 'ledger.ics' },
                'Download .ics (one-time import)',
            ),
        ),
        h('h3', {}, 'How to add it'),
        h(
            'ul',
            {},
            h('li', {}, 'Google Calendar (web): Other calendars, plus, From URL, paste the link.'),
            h(
                'li',
                {},
                'Apple Calendar on Mac: File, New Calendar Subscription. On iPhone: Settings, Calendar, Accounts, Add Account, Other, Add Subscribed Calendar.',
            ),
        ),
        local
            ? h(
                  'p',
                  { class: 'tag warn' },
                  'This address only works on this computer. Google and iCloud need a link reachable from the internet (host the app, or use a tunnel such as Cloudflare Tunnel or Tailscale Funnel).',
              )
            : h(
                  'p',
                  { class: 'muted' },
                  'Google needs an https address that it can reach from the internet.',
              ),
        h(
            'p',
            { class: 'muted' },
            'Anyone with this link can read your plan, so keep it private. Calendar apps refresh it every few hours.',
        ),
        h(
            'button',
            {
                class: 'ghost small',
                onclick: async () => {
                    if (
                        !confirm(
                            'Create a new link? The old one stops working and you must subscribe again.',
                        )
                    )
                        return;
                    await api.post('/feed/regenerate');
                    d.close();
                    subscribe();
                },
            },
            'Create a new link',
        ),
    );
}
