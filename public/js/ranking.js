import { api } from './api.js';
import { h, modal } from './ui.js';

const num = (n) => +Number(n).toFixed(2);

/** Adds a goal after comparing it with existing goals, so priorities stay relative to each other. */
export async function addWithRanking(goal, refresh) {
    const answers = [];
    const first = await api.post('/goals/priority', { goal, answers }); // also validates the goal before any question is asked
    if (first.reason === 'first') {
        await api.post('/goals', goal);
        refresh();
        return;
    }

    let cur, d;
    const box = h('div'),
        err = h('p', { class: 'err', role: 'alert' });
    const run = (fn) => async () => {
        try {
            err.textContent = '';
            await fn();
        } catch (e) {
            err.textContent = e.message;
        }
    };
    const ask = async () => show(await api.post('/goals/priority', { goal, answers }));
    const pick = (a) =>
        run(async () => {
            answers.push({ level: cur.question.level, answer: a });
            await ask();
        });
    const back = () =>
        answers.length
            ? h(
                  'button',
                  {
                      class: 'ghost small',
                      onclick: run(async () => {
                          answers.pop();
                          await ask();
                      }),
                  },
                  'Back',
              )
            : null;
    const finish = (body) =>
        run(async () => {
            await api.post('/goals', body);
            d.close();
            refresh();
        });

    function show(res) {
        cur = res;
        if (res.question) {
            const [x, ...same] = res.question.goals;
            box.replaceChildren(
                h('p', { class: 'muted small' }, `Question ${answers.length + 1}`),
                h(
                    'p',
                    { class: 'big2' },
                    `Is "${goal.name}" more or less important than "${x.name}"?`,
                ),
                h(
                    'p',
                    { class: 'muted' },
                    `${x.name} has priority ${num(x.priority)} and is due ${x.deadline}.${same.length ? ` Same level: ${same.map((g) => g.name).join(', ')}.` : ''}`,
                ),
                h(
                    'div',
                    { class: 'row' },
                    h('button', { onclick: pick('more') }, 'More important'),
                    h('button', { class: 'ghost', onclick: pick('equal') }, 'Equally important'),
                    h('button', { onclick: pick('less') }, 'Less important'),
                ),
                h(
                    'div',
                    { class: 'row' },
                    back(),
                    h(
                        'button',
                        { class: 'ghost small', onclick: finish(goal) },
                        `Keep my own number (${goal.priority})`,
                    ),
                ),
                err,
            );
        } else {
            box.replaceChildren(
                h('p', { class: 'big2' }, `"${goal.name}" gets priority ${num(res.priority)}.`),
                res.shifts.length
                    ? [
                          h('p', {}, 'To keep all priorities relative, these goals change:'),
                          h(
                              'ul',
                              {},
                              res.shifts.map((s) =>
                                  h('li', {}, `${s.name}: ${num(s.from)} to ${num(s.to)}`),
                              ),
                          ),
                      ]
                    : h('p', { class: 'muted' }, 'No other priorities need to change.'),
                h(
                    'div',
                    { class: 'row' },
                    h('button', { onclick: finish({ ...goal, placement: answers }) }, 'Add goal'),
                    back(),
                ),
                err,
            );
        }
    }
    d = modal('Set the priority by comparing', box);
    show(first);
}
