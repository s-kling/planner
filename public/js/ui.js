export const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue; // absent attributes (a null `checked` must not tick a box)
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v);
    }
    el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
    return el;
};
export const eur = (n) =>
    n == null
        ? '–'
        : new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(n);
export const today = () => new Date().toISOString().slice(0, 10);
/** Shows base units (g, ml, piece) as kg / l once they exceed 1000. */
export const qty = (base, dim) => {
    if (base == null) return '–';
    if (dim === 'count') return `${+base.toFixed(2)} pc`;
    const [big, small] = dim === 'mass' ? ['kg', 'g'] : ['l', 'ml'];
    return base >= 1000 ? `${+(base / 1000).toFixed(2)} ${big}` : `${+base.toFixed(1)} ${small}`;
};
export const unitPrice = (p, dim) =>
    p == null
        ? '–'
        : dim === 'count'
          ? `${eur(p)}/piece`
          : `${eur(p * 1000)}/${dim === 'mass' ? 'kg' : 'l'}`;

/** Fields can use showWhen:{field,value|values} to reveal dependent inputs. */
export function form(fields, label, onSubmit) {
    const inputs = {},
        labels = {},
        err = h('p', { class: 'err', role: 'alert' });
    const f = h('form', { class: 'card form' });
    for (const fd of fields) {
        const el = fd.options
            ? h(
                  'select',
                  {},
                  fd.options.map((o) => h('option', { value: o.value }, o.label)),
              )
            : h('input', {
                  type: fd.type || 'text',
                  step: fd.step || 'any',
                  autocomplete: fd.autocomplete,
                  minlength: fd.minlength,
                  min: fd.min,
                  max: fd.max,
                  placeholder: fd.placeholder,
              });
        if (fd.value != null) {
            if (fd.type === 'checkbox') el.checked = fd.value;
            else el.value = fd.value;
        }
        if (fd.required) el.required = true;
        inputs[fd.name] = el;
        const labelClasses = [
            fd.type === 'checkbox' ? 'check-field' : '',
            fd.wide ? 'field-wide' : '',
        ]
            .filter(Boolean)
            .join(' ');
        labels[fd.name] = h('label', { class: labelClasses || null }, fd.label, el);
        f.append(labels[fd.name]);
    }
    const updateVisibility = () => {
        for (const fd of fields) {
            if (!fd.showWhen) continue;
            const dependency = inputs[fd.showWhen.field];
            const expected = fd.showWhen.values || [fd.showWhen.value];
            const actual = dependency.type === 'checkbox' ? dependency.checked : dependency.value;
            const visible = expected.some((value) => String(value) === String(actual));
            labels[fd.name].hidden = !visible;
            inputs[fd.name].disabled = !visible;
        }
    };
    for (const fd of fields) {
        if (!fd.showWhen) continue;
        const dependency = inputs[fd.showWhen.field];
        if (!dependency)
            throw new Error(`Conditional field "${fd.name}" depends on unknown field "${fd.showWhen.field}"`);
        dependency.addEventListener('change', updateVisibility);
        dependency.addEventListener('input', updateVisibility);
    }
    updateVisibility();
    f.append(h('button', {}, label), err);
    f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const data = {};
        for (const fd of fields) {
            const el = inputs[fd.name];
            data[fd.name] = labels[fd.name].hidden
                ? fd.type === 'checkbox'
                    ? false
                    : ''
                : fd.type === 'checkbox'
                  ? el.checked
                  : fd.type === 'number' && el.value !== ''
                    ? Number(el.value)
                    : fd.options && !isNaN(el.value) && el.value !== ''
                      ? Number(el.value)
                      : el.value;
        }
        try {
            err.textContent = '';
            await onSubmit(data);
        } catch (x) {
            err.textContent = x.message;
        }
    });
    return f;
}

/** Modal dialog; returns the <dialog> so callers can close it. */
export function modal(title, ...content) {
    const d = h(
        'dialog',
        {},
        h('h3', {}, title),
        ...content,
        h(
            'div',
            { class: 'row end' },
            h('button', { class: 'ghost small', onclick: () => d.close() }, 'Close'),
        ),
    );
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
    return d;
}
/** Opens a prefilled form in a dialog; closes and refreshes after a successful save. */
export function openForm(title, fields, label, save, refresh) {
    let d;
    const f = form(fields, label, async (data) => {
        await save(data);
        d.close();
        if (refresh) refresh();
    });
    d = modal(title, f);
    return d;
}
export async function remove(url, what, refresh) {
    if (!confirm(`Delete ${what}?`)) return;
    try {
        await api().del(url);
        refresh();
    } catch (e) {
        alert(e.message);
    }
}
import { api as apiRef } from './api.js';
const api = () => apiRef;
export const days = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 864e5;
};
export const isoDay = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
