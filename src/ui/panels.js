// 배선도 아래의 결과 영역: 핵심 수치, 경고, 물량표, 수배전반·피더, 비교, 스윕, 케이블 DB, 계산 가정

import { CABLE_CATEGORIES, CABLE_FAMILIES, familyOf, unitPrice } from '../engine/index.js';
import { stackedColumns, stackedRows, thinSplit } from './charts.js';
import { add, auto, clear, eok, h, num, put, toCsv } from './dom.js';
import { stationName } from './mapview.js';
import { METRIC_VIEWS, SERIES, SWEEP_AXES, SWEEP_SERIES } from './schema.js';

const catLabel = (cat) => CABLE_CATEGORIES[cat].label;

// ── 핵심 수치 ─────────────────────────────────────────────────────
export function renderKpis(root, r) {
  const s = r.stat;
  const colCat = r.collector;
  const colName = colCat === 'dcMain' ? 'DC 간선' : '저압';
  const km = (m) => m / 1000;
  const lenParts = [
    { series: 'dc', value: s.dcString.cableLen },
    { series: 'col', value: s[colCat].cableLen },
    { series: 'mv', value: s.mv.cableLen },
  ];
  const costParts = [
    { series: 'dc', value: s.dcString.cost },
    { series: 'col', value: s[colCat].cost },
    { series: 'mv', value: s.mv.cost },
  ];
  const cableNames = ['DC', colName, '22.9kV'];
  const keyed = (parts, fmt, names = cableNames) =>
    h(
      'ul',
      { class: 'kpi-keys' },
      parts.map((q, i) => h('li', null, h('i', { class: 'sw', style: { background: `var(${SERIES[q.series].color})` } }), h('span', { class: 'k', text: names[i] }), h('span', { class: 'v', text: fmt(q.value) }))),
    );
  const metalParts = [
    { series: 'cu', value: r.totals.cuKg / 1000 },
    { series: 'al', value: r.totals.alKg / 1000 },
  ];
  const tile = (label, value, unit, ...rest) => h('div', { class: 'kpi' }, h('div', { class: 'kpi-l', text: label }), h('div', { class: 'kpi-v' }, value, unit ? h('span', { class: 'kpi-u', text: unit }) : null), ...rest);
  const note = (text) => h('p', { class: 'kpi-n', text });

  put(root, 
    tile('케이블 총연장', num(km(r.totals.cableLen), 0), 'km', thinSplit(lenParts), keyed(lenParts, (v) => `${auto(km(v))} km`)),
    tile('케이블비', num(eok(r.cost.cable), 1), '억원', thinSplit(costParts), keyed(costParts, (v) => `${auto(eok(v))} 억원`)),
    tile('도체 중량', num((r.totals.cuKg + r.totals.alKg) / 1000, 0), 't', thinSplit(metalParts), keyed(metalParts, (v) => `${auto(v)} t`, ['동 (중성선 포함)', '알루미늄'])),
    tile('트렌치 연장', num(km(r.trench.total), 1), 'km', note(`${colName} ${num(km(r.trench.lv), 1)} km · 22.9kV ${num(km(r.trench.mv), 1)} km · 공용 ${num(km(r.trench.shared), 1)} km`), note(`한 트렌치 최대 ${colName} ${num(r.trench.maxLv)}회선${r.atStation ? ` · DC ${num(r.trench.maxDc)}회로` : ''}`)),
    tile('피크 손실', num(r.totals.lossW / 1000, 0), 'kW', note(`AC 정격의 ${num(r.totals.lossPct, 2)} % · 연 ${num(r.totals.lossMWhYr, 0)} MWh`), note(`현재가치 ${num(eok(r.cost.loss), 1)} 억원`)),
    tile('최대 전압강하 (경로 합)', num(r.totals.vdWorst, 2), '%', note(`DC ${num(s.dcString.vdMax, 2)} · ${colName} ${num(s[colCat].vdMax, 2)} · 22.9kV ${num(s.mv.vdMax, 2)} %`)),
  );
}

export function renderWarnings(root, r) {
  clear(root);
  root.hidden = r.warnings.length === 0;
  for (const w of r.warnings) {
    const crit = w.level === 'error';
    add(root, h('div', { class: `warn ${crit ? 'crit' : ''}` }, h('span', { class: 'warn-i', 'aria-hidden': 'true', text: crit ? '✕' : '!' }), h('strong', { text: crit ? '확인 필요' : '주의' }), h('span', { text: w.text })));
  }
}

// ── 물량표 ────────────────────────────────────────────────────────
export function boqRows(r) {
  const rows = [['구분', '케이블', '굵기(㎟)', '병렬(조)', '회로 수', '회로 연장(km)', '케이블 연장(km)', '단가(원/m)', '금액(억원)', '동(t)', '알루미늄(t)']];
  for (const b of r.boq) {
    rows.push([catLabel(b.cat), b.label, b.size, b.parallel, b.circuits, (b.circuitLen / 1000).toFixed(3), (b.cableLen / 1000).toFixed(3), Math.round(b.unitPrice), (b.cost / 1e8).toFixed(3), (b.cuKg / 1000).toFixed(2), (b.alKg / 1000).toFixed(2)]);
  }
  return rows;
}

export function renderBoq(root, r, ui) {
  clear(root);
  const head = ['구분', '케이블', '굵기', '병렬', '회로 수', '회로 연장', '케이블 연장', '단가', '금액', '동', '알루미늄'];
  const units = ['', '', '㎟', '조', '', 'km', 'km', '원/m', '억원', 't', 't'];
  const tbl = h('table', { class: 'tbl' });
  tbl.append(h('thead', null, h('tr', null, head.map((t, i) => h('th', { class: i >= 2 ? 'r' : '' }, t, units[i] ? h('span', { class: 'th-u', text: units[i] }) : null)))));
  const body = h('tbody');
  let lastCat = '';
  const sum = { circuits: 0, circuitLen: 0, cableLen: 0, cost: 0, cu: 0, al: 0 };
  const catSum = {};
  for (const b of r.boq) {
    const cs = (catSum[b.cat] ||= { circuits: 0, circuitLen: 0, cableLen: 0, cost: 0, cu: 0, al: 0, rows: 0 });
    cs.circuits += b.circuits;
    cs.circuitLen += b.circuitLen;
    cs.cableLen += b.cableLen;
    cs.cost += b.cost;
    cs.cu += b.cuKg;
    cs.al += b.alKg;
    cs.rows++;
  }
  const flush = (cat) => {
    const cs = catSum[cat];
    if (!cs || cs.rows < 2) return;
    body.append(
      h('tr', { class: 'sub' }, h('td', null), h('td', { text: `${catLabel(cat)} 소계` }), h('td'), h('td'), h('td', { class: 'r', text: num(cs.circuits) }), h('td', { class: 'r', text: num(cs.circuitLen / 1000, 2) }), h('td', { class: 'r', text: num(cs.cableLen / 1000, 2) }), h('td'), h('td', { class: 'r', text: num(eok(cs.cost), 2) }), h('td', { class: 'r', text: num(cs.cu / 1000, 1) }), h('td', { class: 'r', text: num(cs.al / 1000, 1) })),
    );
  };
  for (const b of r.boq) {
    if (b.cat !== lastCat && lastCat) flush(lastCat);
    const first = b.cat !== lastCat;
    lastCat = b.cat;
    const seriesKey = b.cat === 'dcString' ? 'dc' : b.cat === 'mv' ? 'mv' : 'col';
    body.append(
      h(
        'tr',
        null,
        h('td', null, first ? h('span', { class: 'cat' }, h('i', { class: 'sw', style: { background: `var(${SERIES[seriesKey].color})` } }), catLabel(b.cat)) : null),
        h('td', { text: b.label }),
        h('td', { class: 'r', text: num(b.size) }),
        h('td', { class: 'r', text: num(b.parallel) }),
        h('td', { class: 'r', text: num(b.circuits) }),
        h('td', { class: 'r', text: num(b.circuitLen / 1000, 2) }),
        h('td', { class: 'r', text: num(b.cableLen / 1000, 2) }),
        h('td', { class: 'r', text: num(b.unitPrice) }),
        h('td', { class: 'r', text: num(eok(b.cost), 2) }),
        h('td', { class: 'r', text: b.cuKg > 0 ? num(b.cuKg / 1000, 1) : '' }),
        h('td', { class: 'r', text: b.alKg > 0 ? num(b.alKg / 1000, 1) : '' }),
      ),
    );
    sum.circuits += b.circuits;
    sum.circuitLen += b.circuitLen;
    sum.cableLen += b.cableLen;
    sum.cost += b.cost;
    sum.cu += b.cuKg;
    sum.al += b.alKg;
  }
  if (lastCat) flush(lastCat);
  tbl.append(body);
  tbl.append(
    h('tfoot', null, h('tr', null, h('td'), h('td', { text: '합계' }), h('td'), h('td'), h('td', { class: 'r', text: num(sum.circuits) }), h('td', { class: 'r', text: num(sum.circuitLen / 1000, 1) }), h('td', { class: 'r', text: num(sum.cableLen / 1000, 1) }), h('td'), h('td', { class: 'r', text: num(eok(sum.cost), 2) }), h('td', { class: 'r', text: num(sum.cu / 1000, 1) }), h('td', { class: 'r', text: num(sum.al / 1000, 1) }))),
  );
  add(root, 
    h('div', { class: 'panel-head' }, h('p', { class: 'panel-lede', text: '케이블 연장 = 도체 수(DC 2, 3상 3) × 병렬 조수 × 회로 길이. 회로 길이에는 경로 여유율과 단말 여유가 들어 있습니다. 접지선·통신선은 포함하지 않습니다.' }), ui.exportButtons('물량표', () => toCsv(boqRows(r)))),
    h('div', { class: 'tbl-wrap' }, tbl),
  );
}

// ── 수배전반 · 피더 ───────────────────────────────────────────────
export function renderStations(root, r, ui) {
  clear(root);
  const colName = r.collector === 'dcMain' ? 'DC 간선' : '저압';
  const devName = r.collector === 'dcMain' ? '접속반' : '인버터';
  const selStation = ui.sel && ui.sel.type === 'station' ? ui.sel.id : -1;
  const selFeeder = ui.sel && ui.sel.type === 'feeder' ? ui.sel.id : -1;

  const ft = h('table', { class: 'tbl' });
  ft.append(h('thead', null, h('tr', null, ['피더', '경로', '용량', '구간', '굵기', '설계 전류', '경로 길이', '전압강하'].map((t, i) => h('th', { class: i >= 2 && i !== 3 && i !== 4 ? 'r' : '', text: t })))));
  const fb = h('tbody');
  for (const f of r.feeders) {
    const segs = r.mvSegs.filter((g) => g.feeder === f.id);
    const path = ['S/S', ...f.stations.map(stationName)].join(' → ') + (r.params.mv.topology === 'loop' ? ' → S/S' : '');
    segs.forEach((g, i) => {
      const from = g.from < 0 ? 'S/S' : stationName(g.from);
      const to = g.to < 0 ? 'S/S' : stationName(g.to);
      const tr = h(
        'tr',
        { class: `pick${f.id === selFeeder ? ' on' : ''}${i === 0 ? ' first' : ''}`, tabindex: '0' },
        h('td', { text: i === 0 ? `F${f.id + 1}` : '' }),
        h('td', { class: 'path', text: i === 0 ? path : '' }),
        h('td', { class: 'r', text: i === 0 ? `${num(f.kva / 1000, 1)} MVA` : '' }),
        h('td', { text: `${from} → ${to}` }),
        h('td', { text: `${num(g.size)}㎟ × ${num(g.parallel)}조` }),
        h('td', { class: 'r', text: `${num(g.Idesign, 0)} A` }),
        h('td', { class: 'r', text: `${num(g.route, 0)} m` }),
        h('td', { class: 'r', text: `${num(g.vdPct, 3)} %` }),
      );
      const pick = () => ui.select({ type: 'feeder', id: f.id });
      tr.addEventListener('click', pick);
      tr.addEventListener('keydown', (e) => e.key === 'Enter' && pick());
      fb.append(tr);
    });
  }
  ft.append(fb);

  const st = h('table', { class: 'tbl' });
  st.append(h('thead', null, h('tr', null, ['수배전반', `${devName} 수`, '스트링', '용량', `${colName} 회로 길이 합`, '피더', '순서', '22.9kV 전압강하', '위치 (x, y)'].map((t, i) => h('th', { class: i >= 1 ? 'r' : '', text: t })))));
  const sb = h('tbody');
  for (const S of r.stations) {
    const tr = h(
      'tr',
      { class: `pick${S.id === selStation ? ' on' : ''}`, tabindex: '0' },
      h('td', null, stationName(S.id), S.manual ? h('span', { class: 'tag', text: '수동' }) : null),
      h('td', { class: 'r', text: num(S.devs.length) }),
      h('td', { class: 'r', text: num(S.strings) }),
      h('td', { class: 'r', text: `${num(S.kva / 1000, 2)} MVA` }),
      h('td', { class: 'r', text: S.colLen > 0 ? `${num(S.colLen / 1000, 2)} km` : '–' }),
      h('td', { class: 'r', text: S.feeder >= 0 ? `F${S.feeder + 1}` : '–' }),
      h('td', { class: 'r', text: S.order >= 0 ? num(S.order + 1) : '–' }),
      h('td', { class: 'r', text: `${num(S.vdMv, 2)} %` }),
      h('td', { class: 'r', text: `${num(S.x, 0)}, ${num(S.y, 0)}` }),
    );
    const pick = () => ui.select({ type: 'station', id: S.id });
    tr.addEventListener('click', pick);
    tr.addEventListener('keydown', (e) => e.key === 'Enter' && pick());
    sb.append(tr);
  }
  st.append(sb);

  add(root, 
    h('div', { class: 'panel-head' }, h('p', { class: 'panel-lede', text: '행을 누르면 배선도에서 해당 피더나 수배전반 구역이 강조됩니다.' })),
    h('h3', { class: 'h3', text: `22.9kV 피더 ${num(r.feeders.length)}회선` }),
    h('div', { class: 'tbl-wrap' }, ft),
    h('h3', { class: 'h3', text: `수배전반 ${num(r.stations.length)}대` }),
    h('div', { class: 'tbl-wrap' }, st),
  );
}

// ── 시나리오 비교 ─────────────────────────────────────────────────
const COMPARE_ROWS = [
  { group: '구성' },
  { label: 'DC 용량', unit: 'MWp', key: 'dcMWp', d: 1, plain: true },
  { label: 'AC 용량', unit: 'MW', key: 'acMW', d: 1, plain: true },
  { label: '현장 기기', unit: '대', key: 'nDevices', d: 0, plain: true },
  { label: '수배전반', unit: '대', key: 'nStations', d: 0, plain: true },
  { label: '22.9kV 피더', unit: '회선', key: 'nFeeders', d: 0, plain: true },
  { group: '케이블 연장' },
  { label: 'DC 스트링', unit: 'km', key: 'kmDcString', d: 1 },
  { label: '집전 (저압 AC · DC 간선)', unit: 'km', key: 'kmCollector', d: 1 },
  { label: '22.9kV', unit: 'km', key: 'kmMv', d: 1 },
  { label: '합계', unit: 'km', key: 'kmTotal', d: 0, strong: true },
  { group: '케이블비' },
  { label: 'DC 스트링', unit: '억원', key: 'costDcString', d: 1, scale: 1e-8 },
  { label: '집전', unit: '억원', key: 'costCollector', d: 1, scale: 1e-8 },
  { label: '22.9kV', unit: '억원', key: 'costMv', d: 1, scale: 1e-8 },
  { label: '합계', unit: '억원', key: 'costCable', d: 1, scale: 1e-8, strong: true },
  { group: '물량 · 손실' },
  { label: '동', unit: 't', key: 'cuTon', d: 0 },
  { label: '알루미늄', unit: 't', key: 'alTon', d: 0 },
  { label: '트렌치 연장', unit: 'km', key: 'kmTrench', d: 1 },
  { label: '피크 손실', unit: 'kW', key: 'lossKw', d: 0 },
  { label: '손실 현재가치', unit: '억원', key: 'costLoss', d: 1, scale: 1e-8 },
  { label: '최대 전압강하 (경로 합)', unit: '%', key: 'vdWorst', d: 2 },
  { group: '총비용' },
  { label: '케이블 + 손실 + 부대', unit: '억원', key: 'costTotal', d: 1, scale: 1e-8, strong: true },
];

export function renderCompare(root, items, ui) {
  clear(root);
  const view = METRIC_VIEWS.find((v) => v.id === ui.state.compareView) || METRIC_VIEWS[0];
  const viewSel = h('select', { id: 'compare-view', 'aria-label': '차트 지표' }, METRIC_VIEWS.map((v) => h('option', { value: v.id, text: v.label, selected: v.id === view.id })));
  viewSel.addEventListener('change', () => ui.setState({ compareView: viewSel.value }));

  const ready = items.filter((it) => it.summary);
  const cols = ready.map((it) => {
    const parts = view.parts.map((q) => ({ series: q.series, value: (it.summary[q.key] || 0) * view.scale }));
    return { label: it.name, parts, current: it.active, onPick: () => ui.activate(it.id) };
  });
  if (cols.length > 1) {
    const totals = cols.map((c) => c.parts.reduce((sum, q) => sum + q.value, 0));
    const min = Math.min(...totals);
    cols.forEach((c, i) => {
      if (totals[i] === min) c.mark = '최소';
    });
  }

  const tbl = h('table', { class: 'tbl cmp' });
  tbl.append(
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        h('th', { text: '항목' }),
        ready.map((it, i) =>
          h('th', { class: `r${it.active ? ' on' : ''}` }, h('button', { type: 'button', class: 'linkish', text: it.name, onClick: () => ui.activate(it.id) }), i === 0 && ready.length > 1 ? h('span', { class: 'th-u', text: '기준' }) : null),
        ),
      ),
    ),
  );
  const body = h('tbody');
  for (const row of COMPARE_ROWS) {
    if (row.group) {
      body.append(h('tr', { class: 'grp' }, h('th', { colspan: String(ready.length + 1), scope: 'colgroup', text: row.group })));
      continue;
    }
    const vals = ready.map((it) => (it.summary[row.key] || 0) * (row.scale || 1));
    const min = Math.min(...vals);
    const distinct = new Set(vals.map((v) => v.toFixed(row.d))).size > 1;
    body.append(
      h(
        'tr',
        { class: row.strong ? 'strong' : '' },
        h('th', { scope: 'row' }, row.label, h('span', { class: 'th-u', text: row.unit })),
        vals.map((v, i) => {
          const base = vals[0];
          const delta = i > 0 && !row.plain && base > 0 ? ((v - base) / base) * 100 : null;
          return h(
            'td',
            { class: `r${ready[i].active ? ' on' : ''}` },
            !row.plain && distinct && v === min && ready.length > 1 ? h('span', { class: 'best', text: '최소' }) : null,
            num(v, row.d),
            delta !== null && Math.abs(delta) >= 0.05 ? h('span', { class: 'delta', text: `${delta > 0 ? '+' : '−'}${num(Math.abs(delta), 1)}%` }) : null,
          );
        }),
      ),
    );
  }
  tbl.append(body);

  add(root, 
    h('div', { class: 'panel-head' }, h('p', { class: 'panel-lede', text: '위쪽 탭의 시나리오를 모두 같은 기준으로 계산해 나란히 놓았습니다. 첫 번째 시나리오가 증감률의 기준입니다. 이름이나 막대를 누르면 그 시나리오로 바뀝니다.' }), h('div', { class: 'filters' }, h('label', { class: 'filter', for: 'compare-view' }, '차트 지표', viewSel), ui.exportButtons('비교표', () => toCsv(compareCsv(ready))))),
    ready.length ? stackedRows({ rows: cols, unit: view.unit }) : h('p', { class: 'empty', text: '계산 중입니다…' }),
    h('h3', { class: 'h3', text: '배선도 나란히 보기' }),
    h(
      'div',
      { class: 'minimaps' },
      ready.slice(0, 8).map((it) => {
        const box = h('div', { class: 'map mini' });
        const card = h(
          'button',
          { type: 'button', class: `minimap${it.active ? ' on' : ''}`, title: '이 시나리오로 바꾸기', onClick: () => ui.activate(it.id) },
          h('span', { class: 'minimap-h' }, h('strong', { text: it.name }), h('span', { text: `${num(it.summary.kmTotal, 0)} km · ${num(eok(it.summary.costCable), 1)} 억원 · 수배전반 ${num(it.summary.nStations)}대` })),
          box,
        );
        if (it.result) ui.miniMap(box, it.result, it.name);
        return card;
      }),
    ),
    h('h3', { class: 'h3', text: '항목별 비교' }),
    h('div', { class: 'tbl-wrap' }, tbl),
  );
}

function compareCsv(items) {
  const rows = [['항목', '단위', ...items.map((it) => it.name)]];
  for (const row of COMPARE_ROWS) {
    if (row.group) continue;
    rows.push([row.label, row.unit, ...items.map((it) => ((it.summary[row.key] || 0) * (row.scale || 1)).toFixed(Math.max(row.d, 2)))]);
  }
  return rows;
}

// ── 스윕 분석 ─────────────────────────────────────────────────────
export function renderSweep(root, ui) {
  clear(root);
  const st = ui.state.sweep;
  const axis = SWEEP_AXES.find((a) => a.id === st.axis) || SWEEP_AXES[0];
  const series = SWEEP_SERIES.find((a) => a.id === st.series) || SWEEP_SERIES[0];
  const view = METRIC_VIEWS.find((v) => v.id === st.view) || METRIC_VIEWS[0];

  const axisSel = h('select', { id: 'sweep-axis' }, SWEEP_AXES.map((a) => h('option', { value: a.id, text: a.label, selected: a.id === axis.id })));
  const valInput = h('input', { id: 'sweep-values', type: 'text', value: st.values[axis.id] || axis.defaults, spellcheck: 'false', autocomplete: 'off' });
  const seriesSel = h('select', { id: 'sweep-series' }, SWEEP_SERIES.map((a) => h('option', { value: a.id, text: a.label, selected: a.id === series.id })));
  const viewSel = h('select', { id: 'sweep-view' }, METRIC_VIEWS.map((v) => h('option', { value: v.id, text: v.label, selected: v.id === view.id })));
  const run = h('button', { type: 'button', class: 'btn primary', id: 'sweep-run', text: ui.sweepBusy ? '계산 중…' : '스윕 실행', disabled: ui.sweepBusy });
  const status = h('span', { class: 'status', id: 'sweep-status', role: 'status', text: ui.sweepStatus || '' });

  axisSel.addEventListener('change', () => ui.setSweep({ axis: axisSel.value }));
  seriesSel.addEventListener('change', () => ui.setSweep({ series: seriesSel.value }));
  viewSel.addEventListener('change', () => ui.setSweep({ view: viewSel.value }));
  valInput.addEventListener('change', () => ui.setSweep({ values: { ...st.values, [axis.id]: valInput.value } }, true));
  valInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      ui.setSweep({ values: { ...st.values, [axis.id]: valInput.value } }, true);
      ui.runSweep();
    }
  });
  run.addEventListener('click', () => {
    ui.setSweep({ values: { ...st.values, [axis.id]: valInput.value } }, true);
    ui.runSweep();
  });

  add(root, 
    h(
      'div',
      { class: 'panel-head' },
      h('p', { class: 'panel-lede', text: '현재 시나리오에서 변수 하나를 여러 값으로 바꿔 가며 계산합니다. 나눠 보기를 고르면 그 조건별로 같은 눈금의 차트가 나란히 놓입니다.' }),
      h(
        'div',
        { class: 'filters' },
        h('label', { class: 'filter', for: 'sweep-axis' }, '가로축 변수', axisSel),
        h('label', { class: 'filter grow', for: 'sweep-values' }, '값 (쉼표로 구분)', valInput),
        h('label', { class: 'filter', for: 'sweep-series' }, '나눠 보기', seriesSel),
        h('label', { class: 'filter', for: 'sweep-view' }, '지표', viewSel),
        run,
        status,
      ),
    ),
  );

  const res = ui.sweepResult;
  if (!res) {
    add(root, h('p', { class: 'empty', text: '‘스윕 실행’을 누르면 결과가 여기에 표시됩니다.' }));
    return;
  }
  const resAxis = SWEEP_AXES.find((a) => a.id === res.axisId) || axis;
  const resSeries = SWEEP_SERIES.find((a) => a.id === res.seriesId) || SWEEP_SERIES[0];
  const groups = new Map();
  for (const row of res.rows) {
    const key = row.s === null ? '' : String(row.s);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const panels = [];
  for (const [key, rows] of groups) {
    const cols = rows.map((row) => ({
      label: String(row.x),
      parts: view.parts.map((q) => ({ series: q.series, value: (row.summary[q.key] || 0) * view.scale })),
      current: res.currentX != null && Number(row.x) === Number(res.currentX) && (row.s === null || row.s === res.currentS),
    }));
    const totals = cols.map((c) => c.parts.reduce((sum, q) => sum + q.value, 0));
    const min = Math.min(...totals);
    cols[totals.indexOf(min)].mark = `최소 ${auto(min)}`;
    panels.push({ title: key === '' ? '' : (resSeries.names && resSeries.names[key]) || key, cols });
  }
  add(root, stackedColumns({ panels, unit: view.unit, xTitle: resAxis.label, xUnit: resAxis.unit, height: 250 }));

  const colName = '집전';
  const tbl = h('table', { class: 'tbl' });
  const heads = [resAxis.label, ...(res.seriesId !== 'none' ? [resSeries.label] : []), '수배전반', 'DC 스트링', colName, '22.9kV', '케이블 합계', '케이블비', '손실 현재가치', '총비용', '전압강하', ''];
  const hu = ['', ...(res.seriesId !== 'none' ? [''] : []), '대 × MVA', 'km', 'km', 'km', 'km', '억원', '억원', '억원', '%', ''];
  tbl.append(h('thead', null, h('tr', null, heads.map((t, i) => h('th', { class: i === 0 || (res.seriesId !== 'none' && i === 1) ? '' : 'r' }, t, hu[i] ? h('span', { class: 'th-u', text: hu[i] }) : null)))));
  const body = h('tbody');
  const minTotal = Math.min(...res.rows.map((x) => x.summary.costTotal));
  for (const row of res.rows) {
    const sm = row.summary;
    const name = row.s === null ? '' : (resSeries.names && resSeries.names[String(row.s)]) || String(row.s);
    const btn = h('button', { type: 'button', class: 'btn small', text: '시나리오로 추가' });
    btn.addEventListener('click', () => ui.addScenarioFrom(row.params, `${resAxis.label.replace(/\s*\(.*\)$/, '')} ${row.x}${name ? ` · ${name}` : ''}`));
    body.append(
      h(
        'tr',
        null,
        h('td', { text: `${row.x}${resAxis.unit ? ` ${resAxis.unit}` : ''}` }),
        res.seriesId !== 'none' ? h('td', { text: name }) : null,
        h('td', { class: 'r', text: `${num(sm.nStations)} × ${num(sm.stationMva, 2)}` }),
        h('td', { class: 'r', text: num(sm.kmDcString, 1) }),
        h('td', { class: 'r', text: num(sm.kmCollector, 1) }),
        h('td', { class: 'r', text: num(sm.kmMv, 1) }),
        h('td', { class: 'r', text: num(sm.kmTotal, 0) }),
        h('td', { class: 'r', text: num(eok(sm.costCable), 1) }),
        h('td', { class: 'r', text: num(eok(sm.costLoss), 1) }),
        h('td', { class: 'r' }, sm.costTotal === minTotal ? h('span', { class: 'best', text: '최소' }) : null, num(eok(sm.costTotal), 1)),
        h('td', { class: 'r' }, num(sm.vdWorst, 2), sm.errors ? h('span', { class: 'tag crit', text: '확인 필요' }) : null),
        h('td', { class: 'r' }, btn),
      ),
    );
  }
  tbl.append(body);
  add(root, h('div', { class: 'panel-head' }, h('span'), ui.exportButtons('스윕 결과', () => toCsv(sweepCsv(res, resAxis, resSeries)))), h('div', { class: 'tbl-wrap' }, tbl));
}

function sweepCsv(res, axis, series) {
  const rows = [[axis.label, series.id === 'none' ? '' : series.label, '수배전반 수', '수배전반 MVA', 'DC 스트링 km', '집전 km', '22.9kV km', '케이블 합계 km', '동 t', '알루미늄 t', '트렌치 km', '케이블비 억원', '손실 현재가치 억원', '총비용 억원', '최대 전압강하 %']];
  for (const row of res.rows) {
    const sm = row.summary;
    rows.push([row.x, row.s === null ? '' : (series.names && series.names[String(row.s)]) || row.s, sm.nStations, sm.stationMva.toFixed(3), sm.kmDcString.toFixed(2), sm.kmCollector.toFixed(2), sm.kmMv.toFixed(2), sm.kmTotal.toFixed(2), sm.cuTon.toFixed(1), sm.alTon.toFixed(1), sm.kmTrench.toFixed(2), (sm.costCable / 1e8).toFixed(3), (sm.costLoss / 1e8).toFixed(3), (sm.costTotal / 1e8).toFixed(3), sm.vdWorst.toFixed(3)]);
  }
  return rows;
}

// ── 케이블 DB ─────────────────────────────────────────────────────
export function renderCableDb(root, r, ui) {
  clear(root);
  const p = r.params;
  add(root, 
    h('div', { class: 'panel-head' }, h('p', { class: 'panel-lede', text: '굵기 선정에 쓰는 대표값입니다. 허용전류는 1회선 기준이며 시나리오의 저감계수가 곱해집니다. 단가는 금속 단가로 추정한 값이고, 견적 단가가 있으면 오른쪽 칸에 넣으면 그 값을 씁니다.' })),
  );
  const inUse = new Set(r.boq.map((b) => `${b.family}|${b.size}`));
  for (const fam of Object.values(CABLE_FAMILIES)) {
    const installs = Object.entries(fam.installs);
    const tbl = h('table', { class: 'tbl db' });
    tbl.append(
      h(
        'thead',
        null,
        h('tr', null, h('th', { class: 'r' }, '굵기', h('span', { class: 'th-u', text: '㎟' })), installs.map(([, label]) => h('th', { class: 'r' }, label, h('span', { class: 'th-u', text: 'A' }))), h('th', { class: 'r' }, '도체저항 20℃', h('span', { class: 'th-u', text: 'Ω/km' })), h('th', { class: 'r' }, '추정 단가', h('span', { class: 'th-u', text: '원/m' })), h('th', { class: 'r' }, '단가 직접 입력', h('span', { class: 'th-u', text: '원/m' }))),
      ),
    );
    const body = h('tbody');
    for (const z of fam.sizes) {
      const key = `${fam.id}|${z.s}`;
      const est = unitPrice(fam, z.s, p.econ, {});
      const ov = p.cables.priceOverrides[key];
      const input = h('input', { type: 'number', id: `price-${fam.id}-${z.s}`, min: '0', step: '100', placeholder: num(est), value: ov == null ? '' : String(ov), 'aria-label': `${fam.short} ${z.s}㎟ 단가` });
      input.addEventListener('change', () => ui.setPrice(key, input.value));
      body.append(
        h(
          'tr',
          { class: inUse.has(key) ? 'used' : '' },
          h('td', { class: 'r' }, num(z.s), !z.std ? h('span', { class: 'tag', text: '표준 외' }) : null, inUse.has(key) ? h('span', { class: 'tag on', text: '사용 중' }) : null),
          installs.map(([k]) => h('td', { class: 'r' }, num(z.amp[k]), z.est ? h('span', { class: 'approx', title: '추정·외삽값', text: '≈' }) : null)),
          h('td', { class: 'r', text: String(z.r20) }),
          h('td', { class: 'r', text: num(est) }),
          h('td', { class: 'r' }, input),
        ),
      );
    }
    tbl.append(body);
    add(root, h('h3', { class: 'h3', text: fam.label }), h('p', { class: 'db-ref', text: `기준: ${fam.ref}. ${fam.note}` }), h('div', { class: 'tbl-wrap' }, tbl));
  }
  add(root, h('p', { class: 'db-ref', text: '≈ 표시는 공개 자료로 확인하지 못해 추정하거나 외삽한 허용전류입니다. 실제 설계에는 제조사 자료로 확인하세요.' }));
}

// ── 계산 가정 ─────────────────────────────────────────────────────
const NOTES = [
  ['이 도구의 용도', ['개념설계 단계에서 설계안끼리 케이블 물량과 경로를 비교하는 용도입니다. 상세설계 도면이나 내역서를 대신하지 않습니다.', '같은 가정을 모든 안에 똑같이 적용하므로, 절대값보다 안 사이의 차이를 보는 데 적합합니다.']],
  [
    '배치',
    ['구조물은 동서로 길게 놓이고 남북으로 일정한 행 간격을 둡니다. 남북 도로와 동서 도로가 격자를 이루며, 외곽 도로는 부지 경계선을 따라 있다고 봅니다.', '지형 고저차, 음영, 배수로, 기존 지장물은 반영하지 않습니다. 부지 경계는 ‘부지 편집’으로 고칠 수 있습니다.', '스트링은 가까운 것끼리 묶습니다. 밴드를 구조물 몇 개 폭의 세로 띠로 나눠 띠를 따라가며 인버터(또는 접속반) 용량만큼씩 끊습니다.'],
  ],
  [
    '케이블 경로와 길이',
    [
      'DC 스트링: 구조물을 따라 동서로 간 뒤 인버터 위치에서 남북으로 꺾는 ㄱ자 경로. 인버터를 수배전반 옆에 모으면 행 끝 도로로 나와 도로망을 따라 수배전반까지 갑니다.',
      '저압 AC·DC 간선·22.9kV: 도로망(남북·동서 도로와 외곽)을 따라가는 최단경로. 인버터가 어레이 내부에 있으면 행 사이 통로를 따라 가까운 도로로 나옵니다.',
      '회로 길이 = 경로 길이 × 여유율 + 단말 여유. 케이블 연장 = 도체 수(DC 2, 3상 3) × 병렬 조수 × 회로 길이.',
      '접지선, 중성선, 통신·제어 케이블, 모듈 간 연결선은 포함하지 않습니다.',
      '트렌치 연장은 케이블이 지나는 도로망 구간 길이의 합입니다. 어레이 내부 인버터의 행 통로 구간도 포함합니다.',
    ],
  ],
  [
    '굵기 선정',
    [
      '허용전류: 기준 허용전류 × 저감계수 × 병렬 저감(2조 0.90, 3조 0.80, 4조 0.75, 5조 이상 0.70 이하) ≥ 설계전류.',
      '설계전류: DC 스트링 1.25 × Isc, DC 간선 1.25 × Isc × 스트링 수, 저압 AC 인버터 최대 피상전력 기준 전류 × 여유율, 22.9kV 하류 수배전반 용량 합 기준 전류 × 여유율.',
      '전압강하: DC 2선식 2·I·R·L, 3상 √3·I·(R·cosφ + X·sinφ)·L. 도체 온도 20℃ 에서는 KEC 간이식(35.6·30.8)과 3% 안쪽으로 맞습니다.',
      '22.9kV 는 피더 끝까지의 누적 전압강하가 한도 안에 들도록 구간별로 한도를 나눠 줍니다. 루프는 모든 구간을 피더 전체 부하로 선정합니다.',
      '병렬 포설은 동 50㎟, 알루미늄 70㎟ 이상에서만 씁니다(KEC 123).',
      '단락 전류에 대한 열적 강도, 보호 협조, 차단기 정격은 검토하지 않습니다.',
    ],
  ],
  [
    '수배전반과 피더',
    ['수배전반 위치는 소속 기기까지의 도로망 거리 합이 가장 작은 도로 위 지점입니다. 전압강하 때문에 굵어지는 긴 회로에는 벌점을 줍니다.', '용량 편차 허용 범위 안에서 기기를 수배전반에 나눕니다. 발견적 해법이라 수학적 최적을 보장하지는 않으며, 배선도에서 수배전반을 끌어 직접 고칠 수 있습니다.', '22.9kV 피더는 피더 한도 안에서 경로 길이가 줄어드는 방향으로 수배전반을 묶고 순서를 정합니다.', '수배전반 1대의 저압 모선 전류가 6,300 A 를 넘으면 경고합니다. 변압기 임피던스, 단락용량은 검토하지 않습니다.'],
  ],
  ['손실과 비용', ['손실은 설계 운전전류(DC 는 Imp, AC 는 인버터 최대 출력)에서의 I²R 입니다. 연간 손실량 = 피크 손실 × 손실 등가시간.', '손실 현재가치 = 연간 손실량 × 전력 판매 단가 × 연금현가계수(평가 기간, 할인율).', '케이블 단가는 금속 질량 × 금속 단가에 가공비와 절연 재료비를 얹은 추정식입니다. 시세 변동이 크므로 견적 단가를 넣어 쓰는 것을 권합니다.', '트렌치 공사비와 수배전반 설비비는 ‘단가 · 손실’에서 켰을 때만 총비용에 들어갑니다.']],
  ['케이블 데이터 출처', ['저압: IEC 60364-5-52 표 B.52.5·B.52.12·B.52.13 (XLPE 90℃). 400㎟ 이상 지중값은 외삽.', '22.9kV 동: 국내 제조사 공개 자료(관로 1공 3조 삼각배열, 지중 25℃, 1.0 K·m/W). 직매는 관로의 1.1배로 추정.', '22.9kV 알루미늄(TR-CNCE-W/AL): 허용전류 공개 자료를 찾지 못해 동 도체 값에서 추정.', 'PV DC: EN 50618 표 A.3 (주위 60℃). 도체저항: IEC 60228.']],
];

export function renderNotes(root) {
  clear(root);
  add(root, h('div', { class: 'notes' }, NOTES.map(([title, items]) => h('section', null, h('h3', { class: 'h3', text: title }), h('ul', null, items.map((t) => h('li', { text: t })))))));
}

export { familyOf };
