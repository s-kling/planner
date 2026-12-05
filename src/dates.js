// Date helpers on 'YYYY-MM-DD' strings (UTC based, weeks start Monday).
const DAY = 86400000;
const parse = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
};
const fmt = (t) => new Date(t).toISOString().slice(0, 10);
module.exports = {
    today: () => fmt(Date.now()),
    daysBetween: (a, b) => Math.round((parse(b) - parse(a)) / DAY),
    addDays: (s, n) => fmt(parse(s) + n * DAY),
    weekStart: (s) => fmt(parse(s) - ((new Date(parse(s)).getUTCDay() + 6) % 7) * DAY),
    monthEnd: (s) => {
        const [y, m] = s.split('-').map(Number);
        return fmt(Date.UTC(y, m, 0));
    },
    isDate: (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || ''),
};
