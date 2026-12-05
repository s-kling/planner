const crypto = require('crypto');
const { addDays } = require('../dates');

const esc = (s) =>
    String(s ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\r?\n/g, '\\n');
const ymd = (d) => d.replace(/-/g, '');
/** RFC 5545: lines are at most 75 octets; continuation lines start with a space. */
function fold(line) {
    const out = [];
    let cur = '',
        bytes = 0;
    for (const ch of line) {
        const b = Buffer.byteLength(ch);
        if (bytes + b > (out.length ? 74 : 75)) {
            out.push(cur);
            cur = '';
            bytes = 0;
        }
        cur += ch;
        bytes += b;
    }
    out.push(cur);
    return out.join('\r\n ');
}

/** A read-only iCalendar (.ics) feed made of all-day events. */
class IcsFeed {
    constructor(name = 'Ledger plan') {
        this.name = name;
        this.items = [];
    }
    add(item) {
        this.items.push(item);
        return this;
    }
    render(at = new Date()) {
        const stamp = at.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
        const lines = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Ledger//Planner//EN',
            'CALSCALE:GREGORIAN',
            'METHOD:PUBLISH',
            `X-WR-CALNAME:${esc(this.name)}`,
            'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
            'X-PUBLISHED-TTL:PT6H',
        ];
        for (const it of this.items) {
            lines.push(
                'BEGIN:VEVENT',
                `UID:${it.uid}@ledger`,
                `DTSTAMP:${stamp}`,
                `DTSTART;VALUE=DATE:${ymd(it.date)}`,
                `DTEND;VALUE=DATE:${ymd(addDays(it.date, 1))}`,
                `SUMMARY:${esc(it.summary)}`,
                ...(it.description ? [`DESCRIPTION:${esc(it.description)}`] : []),
                ...(it.category ? [`CATEGORIES:${esc(it.category)}`] : []),
                'TRANSP:TRANSPARENT',
                'END:VEVENT',
            );
        }
        lines.push('END:VCALENDAR');
        return `${lines.map(fold).join('\r\n')}\r\n`;
    }
}

/** What goes into the feed: planned work per day, deadlines, goal starts, events and the suggested shopping trip. */
function buildFeed({ goals, daily, events, shop, now, until }) {
    const feed = new IcsFeed('Ledger plan');
    for (const [date, tasks] of Object.entries(daily).sort()) {
        if (date < now || date > until) continue;
        const list = [...tasks].sort((a, b) => b.priority - a.priority);
        feed.add({
            uid: `work-${date}`,
            date,
            summary: `To do: ${list.map((t) => `${t.name} ${t.amount}`).join(', ')}`,
            description: list.map((t) => `- ${t.name}: ${t.amount}`).join('\n'),
            category: 'Plan',
        });
    }
    for (const g of goals.filter((x) => !x.done)) {
        if (g.deadline >= now && g.deadline <= until)
            feed.add({
                uid: `deadline-${g.id}`,
                date: g.deadline,
                summary: `Deadline: ${g.name}`,
                description: g.type === 'checkmark' ? g.notes : `Target: ${g.target}`,
                category: 'Goal',
            });
        if (g.start && g.start >= now && g.start <= until)
            feed.add({
                uid: `start-${g.id}`,
                date: g.start,
                summary: `Starts: ${g.name}`,
                description: g.notes,
                category: 'Goal',
            });
    }
    for (const e of events)
        feed.add({
            uid: `event-${e.id}`,
            date: e.date,
            summary: e.title,
            description: [e.notes, e.cost ? `Cost: ${e.cost} EUR` : ''].filter(Boolean).join('\n'),
            category: 'Event',
        });
    if (shop && shop.date && shop.items.length) {
        feed.add({
            uid: `shop-${shop.date < now ? now : shop.date}`,
            date: shop.date < now ? now : shop.date,
            summary: 'Shopping trip (suggested)',
            description: `Running low: ${shop.items.map((i) => i.name).join(', ')}`,
            category: 'Shopping',
        });
    }
    return feed.render();
}

/** The feed address contains a secret token, because calendar apps cannot log in. */
class FeedService {
    constructor(db) {
        this.db = db;
    }
    token() {
        const r = this.db.get("SELECT value FROM settings WHERE key='feed_token'");
        return r ? r.value : this.regenerate();
    }
    regenerate() {
        const t = crypto.randomBytes(16).toString('hex');
        this.db.run(
            "INSERT INTO settings(key,value) VALUES('feed_token',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            t,
        );
        return t;
    }
    valid(t) {
        const a = Buffer.from(String(t || '')),
            b = Buffer.from(this.token());
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    }
}
module.exports = { IcsFeed, buildFeed, FeedService, fold, esc };
