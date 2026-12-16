// 스키마로부터 입력 패널을 만들고, 시나리오 값과 양방향으로 맞춘다.

import { getPath } from '../engine/index.js';
import { h } from './dom.js';

const idOf = (path) => `f-${path.replace(/[.|]/g, '-')}`;
// 숫자 칸에 보여 줄 글자: 계산에서 나온 긴 소수는 넷째 자리까지만
const shown = (v) => String(typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : v);

/**
 * @param root 패널을 넣을 요소
 * @param sections 스키마
 * @param ctx {{ params:()=>object, result:()=>object, set:(path:string, value:any)=>void, custom:Record<string,(ctx)=>{el:HTMLElement, sync:()=>void}>, isOpen:(id:string)=>boolean, setOpen:(id:string, open:boolean)=>void, locked?:(path:string)=>string }}
 *   locked 는 그 값을 여기서 고칠 수 없을 때 이유를 돌려준다(고칠 수 있으면 빈 문자열)
 */
export function buildForm(root, sections, ctx) {
  const syncers = [];

  for (const sec of sections) {
    const summary = h('span', { class: 'sec-sum' });
    const body = h('div', { class: 'sec-body' });
    const advBody = h('div', { class: 'sec-adv-body' });
    const advFields = sec.fields.filter((f) => f.adv);
    const title = h('span', { class: 'sec-title', text: typeof sec.title === 'function' ? '' : sec.title });
    const details = h('details', { class: 'sec', id: `sec-${sec.id}`, open: ctx.isOpen(sec.id) }, h('summary', { class: 'sec-head' }, title, summary), body);
    details.addEventListener('toggle', () => ctx.setOpen(sec.id, details.open));
    for (const f of sec.fields) (f.adv ? advBody : body).append(makeField(f));
    if (advFields.length) {
      const adv = h(
        'details',
        { class: 'sec-adv', id: `adv-${sec.id}`, open: ctx.isOpen(`adv-${sec.id}`) },
        h('summary', { text: '세부 설정' }),
        advBody,
      );
      adv.addEventListener('toggle', () => ctx.setOpen(`adv-${sec.id}`, adv.open));
      body.append(adv);
    }
    syncers.push(() => {
      const r = ctx.result();
      if (typeof sec.title === 'function') title.textContent = safe(() => sec.title(ctx.params()));
      summary.textContent = r && sec.summary ? safe(() => sec.summary(ctx.params(), r)) : '';
    });
    root.append(details);
  }

  function makeField(f) {
    if (f.type === 'custom') {
      const c = ctx.custom[f.id](ctx);
      if (!f.show) {
        syncers.push(c.sync);
        return c.el;
      }
      // 보일 조건이 있는 특수 항목: 항목이 스스로 숨기도 하므로(hidden) 겉에 한 겹을 씌워 그 겹을 숨긴다
      const box = h('div', { class: 'f-custom' }, c.el);
      syncers.push(() => {
        box.hidden = !f.show(ctx.params(), ctx.result());
        c.sync();
      });
      return box;
    }
    if (f.type === 'group') {
      const el = h('div', { class: 'f-group', text: typeof f.label === 'function' ? '' : f.label });
      if (f.show || typeof f.label === 'function') {
        syncers.push(() => {
          if (typeof f.label === 'function') el.textContent = safe(() => f.label(ctx.params()));
          if (f.show) el.hidden = !f.show(ctx.params(), ctx.result());
        });
      }
      return el;
    }
    if (f.type === 'readout') {
      const el = h('p', { class: 'f-readout' });
      syncers.push(() => {
        const r = ctx.result();
        el.textContent = r ? safe(() => f.text(ctx.params(), r)) : '';
        if (f.show) el.hidden = !f.show(ctx.params(), ctx.result());
      });
      return el;
    }
    const id = idOf(f.path);
    const labelEl = h('span', { class: 'f-l' });
    const setLabel = () => {
      labelEl.textContent = typeof f.label === 'function' ? f.label(ctx.params()) : f.label;
    };
    if (f.hint) labelEl.title = f.hint;
    let wrap;
    let sync;

    if (f.type === 'check') {
      const input = h('input', { type: 'checkbox', id });
      input.addEventListener('change', () => ctx.set(f.path, input.checked));
      wrap = h('label', { class: 'f f-check', for: id }, input, labelEl);
      sync = () => {
        input.checked = !!getPath(ctx.params(), f.path);
      };
    } else if (f.type === 'seg') {
      const group = h('div', { class: 'seg', role: 'radiogroup', id });
      let optKey = '';
      const render = () => {
        const opts = typeof f.options === 'function' ? f.options(ctx.params()) : f.options;
        const key = JSON.stringify(opts);
        const cur = getPath(ctx.params(), f.path);
        if (key !== optKey) {
          optKey = key;
          group.replaceChildren(
            ...opts.map((o) => {
              const b = h('button', { type: 'button', class: 'seg-b', role: 'radio', dataset: { v: String(o.v) }, text: o.label });
              b.addEventListener('click', () => ctx.set(f.path, o.v));
              return b;
            }),
          );
        }
        for (const b of group.children) {
          const on = b.dataset.v === String(cur);
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        }
      };
      wrap = h('div', { class: 'f f-seg' }, labelEl, group);
      sync = render;
    } else if (f.type === 'select') {
      const input = h('select', { id });
      let optKey = '';
      input.addEventListener('change', () => ctx.set(f.path, f.numeric ? Number(input.value) : input.value));
      wrap = h('label', { class: `f${f.wide ? ' f-wide' : ''}`, for: id }, labelEl, h('span', { class: 'f-c' }, input));
      sync = () => {
        const opts = typeof f.options === 'function' ? f.options(ctx.params()) : f.options;
        const key = JSON.stringify(opts);
        if (key !== optKey) {
          optKey = key;
          input.replaceChildren(...opts.map((o) => h('option', { value: String(o.v), text: o.label })));
        }
        const cur = String(getPath(ctx.params(), f.path));
        if (input.value !== cur) input.value = cur;
        // 목록에 없는 값이면(계열을 바꿔 굵기 체계가 달라진 경우) 가장 가까운 값으로 보여 준다
        if (input.value !== cur && f.numeric && opts.length) {
          const want = Number(cur);
          const near = opts.reduce((a, b) => (Math.abs(b.v - want) < Math.abs(a.v - want) ? b : a));
          input.value = String(near.v);
        }
      };
    } else {
      const input = h('input', { type: 'number', id, step: f.step == null ? 'any' : String(f.step), inputmode: 'decimal' });
      const commit = () => {
        const v = Number(input.value);
        if (input.value !== '' && Number.isFinite(v)) ctx.set(f.path, v);
      };
      input.addEventListener('input', commit);
      input.addEventListener('blur', () => {
        // 범위를 벗어나 잘린 값이 있으면 실제 적용된 값으로 되돌려 보여 준다
        input.value = shown(getPath(ctx.result() ? ctx.result().params : ctx.params(), f.path));
      });
      const control = h('span', { class: 'f-c' }, input, f.unit ? h('span', { class: 'f-u', text: f.unit }) : null);
      wrap = h('label', { class: 'f', for: id }, labelEl, control);
      let range = null;
      if (f.range) {
        range = h('input', { type: 'range', id: `${id}-range`, min: String(f.range[0]), max: String(f.range[1]), step: String(f.step || 1), 'aria-label': typeof f.label === 'string' ? f.label : '' });
        range.addEventListener('input', () => {
          input.value = range.value;
          ctx.set(f.path, Number(range.value));
        });
        wrap = h('div', { class: 'f-with-range' }, wrap, range);
      }
      sync = () => {
        const v = getPath(ctx.params(), f.path);
        if (document.activeElement !== input) input.value = shown(v);
        if (range && document.activeElement !== range) range.value = String(v);
      };
    }
    let lockMsg = null;
    syncers.push(() => {
      setLabel();
      if (f.show) wrap.hidden = !f.show(ctx.params(), ctx.result());
      sync();
      // 바깥에서 정하는 값이면 입력을 잠그고 이유를 보여 준다
      const msg = ctx.locked ? ctx.locked(f.path) || '' : '';
      if (msg !== lockMsg || msg) {
        lockMsg = msg;
        wrap.classList.toggle('locked', !!msg);
        for (const c of wrap.querySelectorAll('input, select, button')) c.disabled = !!msg;
        if (msg) wrap.title = msg;
        else wrap.removeAttribute('title');
      }
    });
    return wrap;
  }

  return {
    sync() {
      for (const fn of syncers) fn();
    },
  };
}

function safe(fn) {
  try {
    return fn();
  } catch {
    return '';
  }
}
