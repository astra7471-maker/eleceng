// 누적 세로 막대 차트(패널 여러 개를 같은 눈금으로 나란히).
// 색은 계열(대상)에 고정이고, 값은 축·툴팁·옆의 표로 모두 읽을 수 있다.

import { auto, h, niceStep, num, s } from './dom.js';
import { SERIES } from './schema.js';

/**
 * @param o {{
 *   panels: { title?: string, cols: { label: string, parts: {series:string, value:number}[], mark?: string, current?: boolean, onPick?: ()=>void }[] }[],
 *   unit: string, xTitle?: string, height?: number
 * }}
 */
export function stackedColumns(o) {
  const root = h('div', { class: 'chart' });
  const used = [];
  for (const p of o.panels) for (const c of p.cols) for (const part of c.parts) if (part.value > 0 && !used.includes(part.series)) used.push(part.series);
  // 범례: 계열이 둘 이상이면 항상 보인다
  const order = Object.keys(SERIES).filter((k) => used.includes(k));
  if (order.length > 1) {
    root.append(
      h(
        'div',
        { class: 'legend' },
        order.map((k) => h('span', { class: 'legend-i' }, h('i', { class: 'sw', style: { background: `var(${SERIES[k].color})` } }), SERIES[k].label)),
      ),
    );
  }

  let yMax = 0;
  for (const p of o.panels) for (const c of p.cols) yMax = Math.max(yMax, c.parts.reduce((sum, q) => sum + Math.max(0, q.value), 0));
  const step = niceStep(yMax || 1, 4);
  const top = Math.max(step, Math.ceil((yMax * 1.02) / step) * step);
  const tickDigits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;

  const tip = h('div', { class: 'chart-tip', hidden: true });
  const wrap = h('div', { class: 'chart-panels' });
  const H = o.height || 220;
  const padT = 18;
  const padB = 38;
  const padL = 44;
  const plotH = H - padT - padB;

  o.panels.forEach((panel, pi) => {
    const n = panel.cols.length;
    const slot = Math.max(30, Math.min(64, 520 / Math.max(1, n)));
    const barW = Math.min(24, slot - 10);
    const left = pi === 0 ? padL : 12;
    const W = left + n * slot + 10;
    const svg = s('svg', { class: 'chart-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': panel.title || o.unit });
    const y = (v) => padT + plotH - (v / top) * plotH;
    for (let v = 0; v <= top + 1e-9; v += step) {
      svg.append(s('line', { x1: left, x2: W - 4, y1: y(v), y2: y(v), class: v === 0 ? 'axis' : 'grid' }));
      if (pi === 0) svg.append(s('text', { x: left - 6, y: y(v) + 3.5, class: 'tick', 'text-anchor': 'end', text: num(v, tickDigits) }));
    }
    if (pi === 0) svg.append(s('text', { x: 4, y: 10, class: 'tick', text: o.unit }));

    panel.cols.forEach((col, ci) => {
      const cx = left + ci * slot + slot / 2;
      const total = col.parts.reduce((sum, q) => sum + Math.max(0, q.value), 0);
      const g = s('g', { class: `col${col.current ? ' current' : ''}`, tabindex: '0', role: 'img', 'aria-label': `${col.label}: ${auto(total)} ${o.unit}` });
      let acc = 0;
      const live = col.parts.filter((q) => q.value > 0);
      live.forEach((q, qi) => {
        const y1 = y(acc + q.value);
        const y0 = y(acc);
        acc += q.value;
        const gap = qi === 0 ? 0 : 2; // 조각 사이 2px 틈
        const hh = Math.max(0, y0 - y1 - gap);
        if (hh <= 0) return;
        const isTop = qi === live.length - 1;
        const rx = isTop ? Math.min(4, hh / 2, barW / 2) : 0;
        g.append(s('path', { d: roundedTop(cx - barW / 2, y1, barW, hh, rx), fill: `var(${SERIES[q.series].color})` }));
      });
      if (col.mark) g.append(s('text', { x: cx, y: y(total) - 6, class: 'mark', 'text-anchor': 'middle', text: col.mark }));
      g.append(s('rect', { x: cx - slot / 2, y: padT, width: slot, height: plotH + 6, fill: 'transparent', class: 'hit' }));
      const label = s('text', { x: cx, y: H - padB + 16, class: `xlabel${col.current ? ' on' : ''}`, 'text-anchor': 'middle', text: col.label });
      svg.append(g, label);

      const show = () => {
        tip.replaceChildren(
          h('div', { class: 'tip-t', text: (panel.title ? `${panel.title} · ` : '') + col.label + (o.xUnit ? ` ${o.xUnit}` : '') }),
          ...col.parts
            .filter((q) => q.value > 0)
            .slice()
            .reverse()
            .map((q) =>
              h('div', { class: 'tip-row' }, h('i', { class: 'key', style: { background: `var(${SERIES[q.series].color})` } }), h('span', { class: 'tip-v', text: `${auto(q.value)} ${o.unit}` }), h('span', { class: 'tip-k', text: SERIES[q.series].label })),
            ),
          h('div', { class: 'tip-row total' }, h('span', { class: 'tip-v', text: `${auto(total)} ${o.unit}` }), h('span', { class: 'tip-k', text: '합계' })),
        );
        tip.hidden = false;
        const box = root.getBoundingClientRect();
        const gb = g.getBoundingClientRect();
        let tx = gb.left - box.left + gb.width / 2 + 10;
        if (tx + tip.offsetWidth > box.width - 4) tx = Math.max(4, gb.left - box.left + gb.width / 2 - tip.offsetWidth - 10);
        tip.style.left = `${tx}px`;
        tip.style.top = `${Math.max(4, gb.top - box.top + 8)}px`;
      };
      const hide = () => {
        tip.hidden = true;
      };
      g.addEventListener('pointerenter', show);
      g.addEventListener('pointerleave', hide);
      g.addEventListener('focus', show);
      g.addEventListener('blur', hide);
      if (col.onPick) {
        g.classList.add('pick');
        g.addEventListener('click', col.onPick);
        g.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            col.onPick();
          }
        });
      }
    });
    if (o.xTitle) svg.append(s('text', { x: left + (n * slot) / 2, y: H - 4, class: 'tick', 'text-anchor': 'middle', text: o.xTitle }));
    wrap.append(h('figure', { class: 'chart-panel' }, panel.title ? h('figcaption', { text: panel.title }) : null, svg));
  });
  root.append(h('div', { class: 'chart-scroll' }, wrap), tip);
  return root;
}

/**
 * 누적 가로 막대(이름이 긴 항목 비교용). 행마다 이름 · 막대 · 합계.
 * @param o {{ rows: { label:string, parts:{series:string,value:number}[], current?:boolean, mark?:string, onPick?:()=>void }[], unit:string }}
 */
export function stackedRows(o) {
  const root = h('div', { class: 'chart' });
  const used = [];
  for (const r of o.rows) for (const q of r.parts) if (q.value > 0 && !used.includes(q.series)) used.push(q.series);
  const order = Object.keys(SERIES).filter((k) => used.includes(k));
  if (order.length > 1) {
    root.append(
      h(
        'div',
        { class: 'legend' },
        order.map((k) => h('span', { class: 'legend-i' }, h('i', { class: 'sw', style: { background: `var(${SERIES[k].color})` } }), SERIES[k].label)),
      ),
    );
  }
  const totals = o.rows.map((r) => r.parts.reduce((sum, q) => sum + Math.max(0, q.value), 0));
  const max = Math.max(0, ...totals);
  const step = niceStep(max || 1, 4);
  const top = Math.max(step, Math.ceil((max * 1.001) / step) * step);
  const SPAN = 80; // 막대가 쓰는 폭(%). 나머지는 합계 표기 자리.
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const tip = h('div', { class: 'chart-tip', hidden: true });
  const grid = h('div', { class: 'hbar' });
  const lines = () => {
    const out = [];
    for (let v = 0; v <= top + 1e-9; v += step) out.push(h('i', { class: v === 0 ? 'hbar-axis' : 'hbar-grid', style: { left: `${(v / top) * SPAN}%` } }));
    return out;
  };
  o.rows.forEach((row, ri) => {
    const total = totals[ri];
    const live = row.parts.filter((q) => q.value > 0);
    const track = h(
      'div',
      { class: 'hbar-track' },
      lines(),
      live.map((q, i) => h('b', { class: i === live.length - 1 ? 'end' : '', style: { width: `calc(${(q.value / top) * SPAN}% - ${i ? 2 : 0}px)`, marginLeft: i ? '2px' : '0', background: `var(${SERIES[q.series].color})` } })),
      h('span', { class: 'hbar-v' }, `${auto(total)} ${o.unit}`, row.mark ? h('span', { class: 'best', text: row.mark }) : null),
    );
    const el = h('div', { class: `hbar-row${row.current ? ' current' : ''}${row.onPick ? ' pick' : ''}`, tabindex: '0', role: row.onPick ? 'button' : 'img', 'aria-label': `${row.label}: ${auto(total)} ${o.unit}` }, h('span', { class: 'hbar-l', text: row.label }), track);
    const show = () => {
      tip.replaceChildren(
        h('div', { class: 'tip-t', text: row.label }),
        ...live.map((q) => h('div', { class: 'tip-row' }, h('i', { class: 'key', style: { background: `var(${SERIES[q.series].color})` } }), h('span', { class: 'tip-v', text: `${auto(q.value)} ${o.unit}` }), h('span', { class: 'tip-k', text: SERIES[q.series].label }))),
        h('div', { class: 'tip-row total' }, h('span', { class: 'tip-v', text: `${auto(total)} ${o.unit}` }), h('span', { class: 'tip-k', text: '합계' })),
      );
      tip.hidden = false;
      const box = root.getBoundingClientRect();
      const tb = track.getBoundingClientRect();
      tip.style.left = `${Math.max(4, Math.min(box.width - tip.offsetWidth - 4, tb.left - box.left + 24))}px`;
      tip.style.top = `${tb.bottom - box.top + 4}px`;
    };
    const hide = () => {
      tip.hidden = true;
    };
    el.addEventListener('pointerenter', show);
    el.addEventListener('pointerleave', hide);
    el.addEventListener('focus', show);
    el.addEventListener('blur', hide);
    if (row.onPick) {
      el.addEventListener('click', row.onPick);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          row.onPick();
        }
      });
    }
    grid.append(el);
  });
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(h('span', { style: { left: `${(v / top) * SPAN}%` }, text: num(v, digits) }));
  grid.append(h('div', { class: 'hbar-row ticks', 'aria-hidden': 'true' }, h('span', { class: 'hbar-l', text: o.unit }), h('div', { class: 'hbar-ticks' }, ticks)));
  root.append(grid, tip);
  return root;
}

/** 위쪽 모서리만 둥근 사각형(막대 끝은 둥글게, 바닥은 반듯하게) */
function roundedTop(x, y, w, hgt, r) {
  if (r <= 0) return `M${x},${y}h${w}v${hgt}h${-w}z`;
  return `M${x},${y + hgt}v${-(hgt - r)}a${r},${r} 0 0 1 ${r},${-r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${hgt - r}z`;
}

/** 전체를 부분으로 나눈 얇은 띠(옆에 수치가 따로 있을 때 쓴다) */
export function thinSplit(parts) {
  const total = parts.reduce((sum, q) => sum + Math.max(0, q.value), 0);
  const bar = h('div', { class: 'split', role: 'img', 'aria-label': parts.filter((q) => q.value > 0).map((q) => `${SERIES[q.series].label} ${num((q.value / (total || 1)) * 100, 0)}%`).join(', ') });
  for (const q of parts) {
    if (!(q.value > 0)) continue;
    bar.append(h('i', { style: { flex: `${q.value / total} 1 0`, background: `var(${SERIES[q.series].color})` }, title: `${SERIES[q.series].label} ${num((q.value / total) * 100, 0)}%` }));
  }
  return bar;
}

/**
 * 선택지별 영향: 변수마다 그 값을 고정했을 때 얻을 수 있는 최선이 전체 최적보다 얼마나 나쁜지.
 * @param effects optimizeDesign 결과의 effects
 * @param best 전체 최적의 목적값
 */
export function penaltyBars(effects, best, unit) {
  const root = h('div', { class: 'chart effects' });
  let max = 0;
  for (const e of effects) for (const l of e.levels) if (l.best !== null) max = Math.max(max, l.best - best);
  if (!(max > 0)) max = 1;
  for (const e of effects) {
    root.append(
      h(
        'section',
        { class: 'eff' },
        h('h4', null, e.label, h('span', { class: 'th-u', text: `폭 ${auto(e.spread)} ${unit}` })),
        e.levels.map((l) => {
          const pen = l.best === null ? null : Math.max(0, l.best - best);
          const opt = pen !== null && pen < 1e-9;
          return h(
            'div',
            { class: `eff-row${opt ? ' opt' : ''}` },
            h('span', { class: 'eff-l', text: l.name }),
            h(
              'div',
              { class: 'eff-track' },
              pen === null ? h('span', { class: 'eff-v na', text: '가능한 조합 없음' }) : [h('b', { style: { width: `${(pen / max) * 72}%` } }), h('span', { class: 'eff-v', text: opt ? '최적' : `+${auto(pen)} ${unit}` })],
            ),
          );
        }),
      ),
    );
  }
  return root;
}

/**
 * 산점도. 가능한 모든 안은 회색 점, 파레토 경계는 잉크색 점과 선, 고른 안은 고리로 강조한다.
 * @param o {{ points: {x:number, y:number, pareto?:boolean, picked?:boolean, best?:boolean, title:string, rows:[string,string][], onPick?:()=>void}[],
 *             xLabel:string, yLabel:string, unit:string }}
 */
export function scatterPlot(o) {
  const root = h('div', { class: 'chart' });
  root.append(
    h(
      'div',
      { class: 'legend' },
      h('span', { class: 'legend-i' }, h('i', { class: 'dotk' }), '가능한 안'),
      h('span', { class: 'legend-i' }, h('i', { class: 'dotk par' }), '파레토 경계 (투자비와 손실을 함께 더 줄일 수 없는 안)'),
      h('span', { class: 'legend-i' }, h('i', { class: 'dotk pick' }), '선택한 안'),
    ),
  );
  const W = 620;
  const H = 300;
  const padL = 52;
  const padR = 18;
  const padT = 14;
  const padB = 42;
  const xs = o.points.map((q) => q.x);
  const ys = o.points.map((q) => q.y);
  const span = (vals) => {
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (!(hi > lo)) {
      lo -= 1;
      hi += 1;
    }
    const step = niceStep(hi - lo, 5);
    return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step };
  };
  const ax = span(xs);
  const ay = span(ys);
  const X = (v) => padL + ((v - ax.lo) / (ax.hi - ax.lo)) * (W - padL - padR);
  const Y = (v) => H - padB - ((v - ay.lo) / (ay.hi - ay.lo)) * (H - padT - padB);
  const digits = (step) => (step >= 1 ? 0 : step >= 0.1 ? 1 : 2);
  const svg = s('svg', { class: 'chart-svg scatter', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${o.xLabel} 대 ${o.yLabel} 산점도` });
  for (let v = ay.lo; v <= ay.hi + 1e-9; v += ay.step) {
    svg.append(s('line', { x1: padL, x2: W - padR, y1: Y(v), y2: Y(v), class: 'grid' }), s('text', { x: padL - 6, y: Y(v) + 3.5, class: 'tick', 'text-anchor': 'end', text: num(v, digits(ay.step)) }));
  }
  for (let v = ax.lo; v <= ax.hi + 1e-9; v += ax.step) {
    svg.append(s('line', { x1: X(v), x2: X(v), y1: padT, y2: H - padB, class: 'grid' }), s('text', { x: X(v), y: H - padB + 15, class: 'tick', 'text-anchor': 'middle', text: num(v, digits(ax.step)) }));
  }
  svg.append(
    s('line', { x1: padL, x2: W - padR, y1: H - padB, y2: H - padB, class: 'axis' }),
    s('line', { x1: padL, x2: padL, y1: padT, y2: H - padB, class: 'axis' }),
    s('text', { x: (padL + W - padR) / 2, y: H - 6, class: 'tick', 'text-anchor': 'middle', text: `${o.xLabel} (${o.unit})` }),
    s('text', { x: 12, y: (padT + H - padB) / 2, class: 'tick', 'text-anchor': 'middle', transform: `rotate(-90 12 ${(padT + H - padB) / 2})`, text: `${o.yLabel} (${o.unit})` }),
  );
  const front = o.points.filter((q) => q.pareto).sort((a, b) => a.x - b.x);
  if (front.length > 1) svg.append(s('polyline', { class: 'front', points: front.map((q) => `${X(q.x).toFixed(1)},${Y(q.y).toFixed(1)}`).join(' ') }));
  for (const q of o.points) if (!q.pareto) svg.append(s('circle', { cx: X(q.x), cy: Y(q.y), r: 3.5, class: 'pt' }));
  for (const q of front) svg.append(s('circle', { cx: X(q.x), cy: Y(q.y), r: 5, class: 'pt par' }));
  const ring = s('circle', { r: 9, class: 'ring', visibility: 'hidden' });
  const hover = s('circle', { r: 8, class: 'hover', visibility: 'hidden' });
  svg.append(ring, hover);
  const picked = o.points.find((q) => q.picked);
  if (picked) {
    ring.setAttribute('cx', X(picked.x));
    ring.setAttribute('cy', Y(picked.y));
    ring.setAttribute('visibility', 'visible');
    svg.append(s('text', { x: X(picked.x) + 12, y: Y(picked.y) - 8, class: 'mark', text: picked.best ? '최적' : '선택' }));
  }

  const tip = h('div', { class: 'chart-tip', hidden: true });
  const nearest = (e) => {
    const b = svg.getBoundingClientRect();
    const px = ((e.clientX - b.left) / b.width) * W;
    const py = ((e.clientY - b.top) / b.height) * H;
    let best = null;
    let bd = 26;
    for (const q of o.points) {
      const d = Math.hypot(X(q.x) - px, Y(q.y) - py) - (q.pareto ? 3 : 0); // 경계 위 점을 조금 우선한다
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  };
  const show = (q) => {
    hover.setAttribute('cx', X(q.x));
    hover.setAttribute('cy', Y(q.y));
    hover.setAttribute('visibility', 'visible');
    tip.replaceChildren(h('div', { class: 'tip-t', text: q.title }), ...q.rows.map(([k, v]) => h('div', { class: 'tip-row' }, h('span', { class: 'tip-v', text: v }), h('span', { class: 'tip-k', text: k }))), q.onPick ? h('div', { class: 'tip-n', text: '누르면 이 안을 자세히 봅니다' }) : null);
    tip.hidden = false;
    const box = root.getBoundingClientRect();
    const sb = svg.getBoundingClientRect();
    let tx = sb.left - box.left + (X(q.x) / W) * sb.width + 14;
    if (tx + tip.offsetWidth > box.width - 4) tx = Math.max(4, tx - tip.offsetWidth - 28);
    tip.style.left = `${tx}px`;
    tip.style.top = `${Math.max(4, sb.top - box.top + (Y(q.y) / H) * sb.height - 10)}px`;
  };
  const hide = () => {
    tip.hidden = true;
    hover.setAttribute('visibility', 'hidden');
  };
  svg.addEventListener('pointermove', (e) => {
    const q = nearest(e);
    if (q) show(q);
    else hide();
    svg.style.cursor = q && q.onPick ? 'pointer' : '';
  });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('click', (e) => {
    const q = nearest(e);
    if (q && q.onPick) q.onPick();
  });
  root.append(h('div', { class: 'chart-scroll' }, svg), tip);
  return root;
}
