import { h, modal, days, isoDay, today } from './ui.js';

const LANE = 1.5; // rem per lane

/** Gantt-style overview. Goals with the same name share one row; overlapping ones stack in lanes inside that row. */
export function timeline(goals, events, onGoal) {
    const open = goals.filter((g) => !g.done),
        now = days(today());
    if (!open.length) return h('p', { class: 'muted' }, 'Add goals to see the timeline.');
    const start = Math.min(now, ...open.map((g) => days(g.begin))),
        end = Math.max(now + 30, ...open.map((g) => days(g.deadline)));
    const span = end - start,
        pct = (n) => `${Math.min(100, Math.max(0, ((n - start) / span) * 100))}%`;
    const ticks = [],
        first = new Date(start * 864e5),
        long = span > 800;
    for (
        let y = first.getUTCFullYear(), m = long ? 0 : first.getUTCMonth();
        ;
        long ? y++ : ((m = (m + 1) % 12), m === 0 && y++)
    ) {
        const t = Date.UTC(y, m, 1) / 864e5;
        if (t > end || ticks.length > 60) break;
        if (t >= start)
            ticks.push({
                t,
                label: long
                    ? String(y)
                    : new Date(t * 864e5).toLocaleString('en', {
                          month: 'short',
                          year: m === 0 ? 'numeric' : undefined,
                          timeZone: 'UTC',
                      }),
            });
    }
    const track = (rem, ...kids) =>
        h(
            'div',
            { class: 'tl-track', style: `height:${rem}rem` },
            ticks.map((k) => h('span', { class: 'tl-tick', style: `left:${pct(k.t)}` })),
            kids,
            h('span', { class: 'tl-today', style: `left:${pct(now)}`, title: 'Today' }),
        );

    const groups = new Map();
    open.forEach((g) => {
        const k = g.name.trim().toLowerCase();
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(g);
    });
    const rows = [...groups.values()]
        .sort(
            (a, b) =>
                Math.min(...a.map((g) => days(g.deadline))) -
                Math.min(...b.map((g) => days(g.deadline))),
        )
        .map((list) => {
            const laneEnd = [];
            const marks = list
                .sort((a, b) => a.begin.localeCompare(b.begin))
                .map((g) => {
                    const point = g.type === 'checkmark',
                        from = point ? days(g.deadline) : days(g.begin),
                        to = days(g.deadline);
                    let lane = laneEnd.findIndex((e) => e < from); // first lane that is free by this goal's start
                    if (lane < 0) lane = laneEnd.length;
                    laneEnd[lane] = to;
                    const bad = g.overdue ? ' bad' : '',
                        top = lane * LANE;
                    const mark = point
                        ? h('span', {
                              class: `tl-diamond${bad}`,
                              style: `left:${pct(to)};top:${top + 0.35}rem`,
                              title: `${g.name}, due ${g.deadline}`,
                          })
                        : h(
                              'span',
                              {
                                  class: `tl-bar${bad}`,
                                  style: `left:${pct(from)};width:calc(${pct(to)} - ${pct(from)});top:${top + 0.3}rem;opacity:${0.35 + g.priority * 0.065}`,
                                  title: `${g.name}: ${g.begin} to ${g.deadline}`,
                              },
                              g.type === 'quantitative'
                                  ? h('span', {
                                        style: `width:${Math.min(100, (g.progress / g.target) * 100)}%`,
                                    })
                                  : null,
                          );
                    mark.addEventListener('click', () => onGoal(g));
                    return mark;
                });
            const pick = () => {
                const d = modal(
                    `${list[0].name}: ${list.length} goals`,
                    h(
                        'ul',
                        { class: 'daylist' },
                        list.map((g) =>
                            h(
                                'li',
                                {},
                                h(
                                    'button',
                                    {
                                        class: 'chip goal',
                                        onclick: () => {
                                            d.close();
                                            onGoal(g);
                                        },
                                    },
                                    `${g.begin} to ${g.deadline}, priority ${g.priority}`,
                                ),
                            ),
                        ),
                    ),
                );
            };
            const label = h(
                'button',
                {
                    class: 'tl-label ghost small',
                    onclick: () => (list.length > 1 ? pick() : onGoal(list[0])),
                },
                list.length > 1
                    ? `${list[0].name} ×${list.length}`
                    : `${list[0].name} (${list[0].priority})`,
            );
            return h('div', { class: 'tl-row' }, label, track(laneEnd.length * LANE, marks));
        });
    const evRow = events.length
        ? h(
              'div',
              { class: 'tl-row' },
              h('span', { class: 'muted' }, 'Events'),
              track(
                  LANE,
                  events.map((e) =>
                      h('span', {
                          class: 'tl-event',
                          style: `left:${pct(days(e.date))}`,
                          title: `${e.date}: ${e.title}`,
                      }),
                  ),
              ),
          )
        : null;
    const axis = h(
        'div',
        { class: 'tl-row' },
        h('span'),
        h(
            'div',
            { class: 'tl-track tl-axis' },
            ticks.map((k) =>
                h('span', { class: 'tl-ticklabel', style: `left:${pct(k.t)}` }, k.label),
            ),
        ),
    );
    return h(
        'div',
        { 'class': 'tl', 'role': 'group', 'aria-label': 'Goal timeline' },
        axis,
        rows,
        evRow,
        h(
            'p',
            { class: 'muted' },
            `${isoDay(start)} to ${isoDay(end)}. Goals with the same name share a row, and overlapping ones stack inside it. Bar shade is priority, the fill is progress, diamonds are checkmark goals. Click a bar to edit it.`,
        ),
    );
}
