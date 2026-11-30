// 배선도 아래의 결과 영역: 핵심 수치, 경고, 물량표, 수배전반·피더, 비교, 스윕, 케이블 DB, 계산 가정

import { CABLE_CATEGORIES, CABLE_FAMILIES, OBJECTIVES, OPT_DIMENSIONS, familyOf, mvName, priceBookEntry, unitPrice } from '../engine/index.js';
import { penaltyBars, scatterPlot, stackedColumns, stackedRows, thinSplit } from './charts.js';
import { scheduleRows } from './exporters.js';
import { add, auto, clear, eok, h, num, put, s as svgEl, toCsv } from './dom.js';
import { stationName } from './mapview.js';
import { METRIC_VIEWS, SERIES, SWEEP_AXES, SWEEP_SERIES } from './schema.js';

// 내부망은 그 시나리오의 실제 전압(22.9kV · 33kV)으로 부른다
const catLabel = (cat, r) => (cat === 'mv' && r ? r.mvName : CABLE_CATEGORIES[cat].label);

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
  const mv = r.mvName;
  const cableNames = ['DC', colName, mv];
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
    tile('도체 중량', num((r.totals.cuKg + r.totals.alKg) / 1000, 0), 't', thinSplit(metalParts), keyed(metalParts, (v) => `${auto(v)} t`, [r.mvKv > 25.8 ? '동 (차폐 포함)' : '동 (중성선 포함)', '알루미늄'])),
    tile(
      '트렌치 연장',
      num(km(r.trench.total), 1),
      'km',
      note(`노선 ${num(km(r.trench.route), 1)} km · 가장 붐비는 구간 ${num(r.trench.maxLines)}열`),
      note(`최대 ${colName} ${num(r.trench.maxLv)}회선 · ${mv} ${num(r.trench.maxMv)}회선${r.atStation ? ` · DC ${num(r.trench.maxDc)}회로` : ''}이 한 구간에`),
    ),
    tile(
      '손실 · 전압강하',
      num(r.totals.lossW / 1000, 0),
      'kW',
      note(`피크 손실: AC 정격의 ${num(r.totals.lossPct, 2)} % · 연 ${num(r.totals.lossMWhYr, 0)} MWh · 현재가치 ${num(eok(r.cost.lossNpv), 1)} 억원`),
      note(`전압강하 최대 ${num(r.totals.vdWorst, 2)} % (DC ${num(s.dcString.vdMax, 2)} · ${colName} ${num(s[colCat].vdMax, 2)} · ${mv} ${num(s.mv.vdMax, 2)})`),
    ),
    tile(
      '총비용',
      num(eok(r.cost.total), 1),
      '억원',
      thinSplit([
        { series: 'dc', value: s.dcString.cost },
        { series: 'col', value: s[colCat].cost },
        { series: 'mv', value: s.mv.cost },
        { series: 'loss', value: r.cost.loss },
        { series: 'trench', value: r.cost.trench },
        { series: 'equip', value: r.cost.station },
        { series: 'install', value: r.cost.install },
      ]),
      note(`케이블 ${num(eok(r.cost.cable), 1)}${r.params.econ.includeLoss ? ` + 손실 ${num(eok(r.cost.loss), 1)}` : ''}${r.params.econ.includeTrench ? ` + 트렌치 ${num(eok(r.cost.trench), 1)}` : ''}${r.params.econ.includeStation ? ` + 수배전반 설비 ${num(eok(r.cost.station), 1)}${r.cost.stationPremium > 0 ? `(33kV 할증 ${num(eok(r.cost.stationPremium), 1)} 포함)` : ''}` : ''}${r.params.econ.install.include ? ` + 포설·단말 ${num(eok(r.cost.install), 1)}` : ''}`),
      note('포함 항목과 단가는 ‘단가 · 손실’에서 바꿉니다'),
    ),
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
    rows.push([catLabel(b.cat, r), b.label, b.size, b.parallel, b.circuits, (b.circuitLen / 1000).toFixed(3), (b.cableLen / 1000).toFixed(3), Math.round(b.unitPrice), (b.cost / 1e8).toFixed(3), (b.cuKg / 1000).toFixed(2), (b.alKg / 1000).toFixed(2)]);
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
      h('tr', { class: 'sub' }, h('td', null), h('td', { text: `${catLabel(cat, r)} 소계` }), h('td'), h('td'), h('td', { class: 'r', text: num(cs.circuits) }), h('td', { class: 'r', text: num(cs.circuitLen / 1000, 2) }), h('td', { class: 'r', text: num(cs.cableLen / 1000, 2) }), h('td'), h('td', { class: 'r', text: num(eok(cs.cost), 2) }), h('td', { class: 'r', text: num(cs.cu / 1000, 1) }), h('td', { class: 'r', text: num(cs.al / 1000, 1) })),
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
        h('td', null, first ? h('span', { class: 'cat' }, h('i', { class: 'sw', style: { background: `var(${SERIES[seriesKey].color})` } }), catLabel(b.cat, r)) : null),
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
  st.append(h('thead', null, h('tr', null, ['수배전반', `${devName} 수`, '스트링', '용량', `${colName} 회로 길이 합`, '피더', '순서', `${r.mvName} 전압강하`, '위치 (x, y)'].map((t, i) => h('th', { class: i >= 1 ? 'r' : '', text: t })))));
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
    h('div', { class: 'panel-head' }, h('p', { class: 'panel-lede', text: '행을 누르면 배선도에서 해당 피더나 수배전반 구역이 강조됩니다. 회로별 길이·굵기·저감계수는 케이블 스케줄로 내보낼 수 있습니다.' }), ui.exportButtons('케이블 스케줄', () => toCsv(scheduleRows(r)))),
    h('h3', { class: 'h3', text: `${r.mvName} 단선 구성도` }),
    sld(r, ui),
    h('h3', { class: 'h3', text: `${r.mvName} 피더 ${num(r.feeders.length)}회선` }),
    h('div', { class: 'tbl-wrap' }, ft),
    h('h3', { class: 'h3', text: `수배전반 ${num(r.stations.length)}대` }),
    h('div', { class: 'tbl-wrap' }, st),
  );
}

/**
 * 내부망 단선 구성도: 변전소 모선에서 피더별로 수배전반이 이어지는 순서와 구간 굵기를 보여 준다.
 * 실제 위치가 아니라 연결 관계를 그린 그림이다.
 */
function sld(r, ui) {
  const feeders = r.feeders;
  if (!feeders.length) return h('p', { class: 'empty', text: '표시할 피더가 없습니다.' });
  const loop = r.params.mv.topology === 'loop';
  const colName = r.collector === 'dcMain' ? 'DC 간선' : '저압';
  const devName = r.collector === 'dcMain' ? '접속반' : '인버터';
  const selStation = ui.sel && ui.sel.type === 'station' ? ui.sel.id : -1;
  const selFeeder = ui.sel && ui.sel.type === 'feeder' ? ui.sel.id : -1;
  const maxN = Math.max(...feeders.map((f) => f.stations.length));
  const busX = 92;
  const dx = 186;
  const dy = 100;
  const top = 62;
  const xs = (k) => busX + 136 + k * dx;
  const W = xs(maxN - 1) + (loop ? 300 : 236);
  const H = top + (feeders.length - 1) * dy + 78;
  const svg = svgEl('svg', { class: 'sld', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${r.mvName} 단선 구성도: 피더 ${feeders.length}회선, 수배전반 ${r.stations.length}대` });
  svg.append(svgEl('line', { class: 'bus', x1: busX, x2: busX, y1: top - 20, y2: top + (feeders.length - 1) * dy + 20 }), svgEl('text', { class: 'name', x: busX, y: 14, 'text-anchor': 'middle', text: 'S/S' }), svgEl('text', { x: busX, y: 27, 'text-anchor': 'middle', text: `${r.params.mv.voltageKv} kV 모선` }));
  const pick = (el, sel) => {
    el.addEventListener('click', () => ui.select(sel));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        ui.select(sel);
      }
    });
  };
  feeders.forEach((f, row) => {
    const y = top + row * dy;
    const segs = r.mvSegs.filter((g) => g.feeder === f.id).sort((a, b) => a.k - b.k);
    const fd = svgEl('g', { class: `fd${f.id === selFeeder ? ' on' : ''}`, tabindex: '0', role: 'button', 'aria-label': `피더 F${f.id + 1}, ${num(f.kva / 1000, 1)} MVA` }, svgEl('text', { class: 'name', x: 8, y: y - 2, text: `F${f.id + 1}` }), svgEl('text', { x: 8, y: y + 12, text: `${num(f.kva / 1000, 1)} MVA` }));
    pick(fd, { type: 'feeder', id: f.id });
    svg.append(fd);
    segs.forEach((g) => {
      const xa = g.k === 0 ? busX : xs(g.k - 1);
      const back = g.to < 0; // 루프의 복귀 구간
      const xb = back ? xs(f.stations.length - 1) + 240 : xs(g.k);
      const open = loop && g.k === f.openAt;
      svg.append(svgEl('line', { class: `mv${open ? ' open' : ''}`, x1: xa, x2: xb, y1: y, y2: y }));
      const mid = (xa + xb) / 2 - (back ? 0 : 6);
      svg.append(svgEl('text', { class: 'seg', x: mid, y: y - 7, 'text-anchor': 'middle', text: `${num(g.size)}㎟ × ${num(g.parallel)}` }), svgEl('text', { x: mid, y: y + 14, 'text-anchor': 'middle', text: open ? `${num(g.route, 0)} m · 상시 개방` : `${num(g.route, 0)} m · ${num(g.Idesign, 0)} A` }));
      if (back) svg.append(svgEl('line', { class: 'bus', x1: xb, x2: xb, y1: y - 12, y2: y + 12 }), svgEl('text', { class: 'name', x: xb + 8, y: y + 4, text: 'S/S' }));
    });
    f.stations.forEach((si, k) => {
      const S = r.stations[si];
      const x = xs(k);
      const sizes = Array.from(new Set(S.devs.map((d) => r.devices[d].colSize).filter((v) => v > 0))).sort((a, b) => a - b);
      const g = svgEl(
        'g',
        { class: `st${si === selStation ? ' on' : ''}`, tabindex: '0', role: 'button', 'aria-label': `${stationName(si)}, ${num(S.kva / 1000, 2)} MVA, ${devName} ${S.devs.length}대` },
        svgEl('circle', { class: 'dot', cx: x, cy: y, r: 3.5 }),
        svgEl('line', { class: 'mv', x1: x, x2: x, y1: y, y2: y + 14 }),
        svgEl('circle', { class: 'sym', cx: x, cy: y + 22, r: 8 }),
        svgEl('circle', { class: 'sym', cx: x, cy: y + 33, r: 8 }),
        svgEl('line', { class: 'lv', x1: x, x2: x, y1: y + 41, y2: y + 52 }),
        svgEl('text', { class: 'name', x: x + 14, y: y + 30, text: `${stationName(si)} · ${num(S.kva / 1000, 2)} MVA` }),
        svgEl('text', { x: x + 14, y: y + 44, text: `${devName} ${num(S.devs.length)}대${sizes.length ? ` · ${colName} ${sizes.join('·')}㎟` : ''}` }),
      );
      pick(g, { type: 'station', id: si });
      svg.append(g);
    });
  });
  return h('div', { class: 'sld-wrap' }, svg);
}

// ── 시나리오 비교 ─────────────────────────────────────────────────
const COMPARE_ROWS = [
  { group: '구성' },
  { label: 'DC 용량', unit: 'MWp', key: 'dcMWp', d: 1, plain: true },
  { label: 'AC 용량', unit: 'MW', key: 'acMW', d: 1, plain: true },
  { label: '현장 기기', unit: '대', key: 'nDevices', d: 0, plain: true },
  { label: '수배전반', unit: '대', key: 'nStations', d: 0, plain: true },
  { label: '내부망 전압', unit: 'kV', key: 'mvKv', d: 1, plain: true },
  { label: '내부망 피더', unit: '회선', key: 'nFeeders', d: 0, plain: true },
  { group: '케이블 연장' },
  { label: 'DC 스트링', unit: 'km', key: 'kmDcString', d: 1 },
  { label: '집전 (저압 AC · DC 간선)', unit: 'km', key: 'kmCollector', d: 1 },
  { label: '내부망 (22.9 · 33kV)', unit: 'km', key: 'kmMv', d: 1 },
  { label: '합계', unit: 'km', key: 'kmTotal', d: 0, strong: true },
  { group: '케이블비' },
  { label: 'DC 스트링', unit: '억원', key: 'costDcString', d: 1, scale: 1e-8 },
  { label: '집전', unit: '억원', key: 'costCollector', d: 1, scale: 1e-8 },
  { label: '내부망 (22.9 · 33kV)', unit: '억원', key: 'costMv', d: 1, scale: 1e-8 },
  { label: '합계', unit: '억원', key: 'costCable', d: 1, scale: 1e-8, strong: true },
  { group: '물량 · 손실' },
  { label: '동', unit: 't', key: 'cuTon', d: 0 },
  { label: '알루미늄', unit: 't', key: 'alTon', d: 0 },
  { label: '트렌치 연장 (열 수 포함)', unit: 'km', key: 'kmTrench', d: 1 },
  { label: '가장 붐비는 구간의 트렌치 열 수', unit: '열', key: 'trenchLines', d: 0 },
  { label: '피크 손실', unit: 'kW', key: 'lossKw', d: 0 },
  { label: '최대 전압강하 (경로 합)', unit: '%', key: 'vdWorst', d: 2 },
  { group: '총비용 (포함한 항목만 더함)' },
  { label: '케이블비', unit: '억원', key: 'costCable', d: 1, scale: 1e-8 },
  { label: '손실 현재가치', unit: '억원', key: 'costLossInc', d: 1, scale: 1e-8 },
  { label: '트렌치 공사비', unit: '억원', key: 'costTrench', d: 1, scale: 1e-8 },
  { label: '수배전반 설비비', unit: '억원', key: 'costStation', d: 1, scale: 1e-8 },
  { label: '└ 그중 33kV 설비 할증', unit: '억원', key: 'costStationPremium', d: 1, scale: 1e-8, plain: true },
  { label: '포설·단말 공사비', unit: '억원', key: 'costInstall', d: 1, scale: 1e-8 },
  { label: '합계', unit: '억원', key: 'costTotal', d: 1, scale: 1e-8, strong: true },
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
  const heads = [resAxis.label, ...(res.seriesId !== 'none' ? [resSeries.label] : []), '수배전반', 'DC 스트링', colName, '내부망', '케이블 합계', '케이블비', '손실 현재가치', '총비용', '전압강하', ''];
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
  const rows = [[axis.label, series.id === 'none' ? '' : series.label, '수배전반 수', '수배전반 MVA', '내부망 전압 kV', 'DC 스트링 km', '집전 km', '내부망 km', '케이블 합계 km', '동 t', '알루미늄 t', '트렌치 km', '케이블비 억원', '손실 현재가치 억원', '총비용 억원', '최대 전압강하 %']];
  for (const row of res.rows) {
    const sm = row.summary;
    rows.push([row.x, row.s === null ? '' : (series.names && series.names[String(row.s)]) || row.s, sm.nStations, sm.stationMva.toFixed(3), sm.mvKv, sm.kmDcString.toFixed(2), sm.kmCollector.toFixed(2), sm.kmMv.toFixed(2), sm.kmTotal.toFixed(2), sm.cuTon.toFixed(1), sm.alTon.toFixed(1), sm.kmTrench.toFixed(2), (sm.costCable / 1e8).toFixed(3), (sm.costLoss / 1e8).toFixed(3), (sm.costTotal / 1e8).toFixed(3), sm.vdWorst.toFixed(3)]);
  }
  return rows;
}

// ── 자동 최적화 ───────────────────────────────────────────────────
export function parseNumberList(text, max = 24) {
  const out = [];
  for (const t of String(text).split(/[\s,;]+/)) {
    if (!t) continue;
    const v = Number(t);
    if (Number.isFinite(v) && v > 0 && !out.includes(v)) out.push(v);
  }
  return out.sort((x, y) => x - y).slice(0, max);
}

export function renderOptimize(root, ui) {
  clear(root);
  const st = ui.state.opt;
  const base = ui.baseParams();
  const central = base.inverter.type === 'central';
  const objective = OBJECTIVES[st.objective] ? st.objective : 'total';
  const dimsWithLevels = OPT_DIMENSIONS.filter((d) => d.levels);
  const levelsOf = (d) => d.levels.filter((l) => !(central && d.id === 'placement' && l.v === 'station'));

  const objSel = h('select', { id: 'opt-objective' }, Object.entries(OBJECTIVES).map(([k, o]) => h('option', { value: k, text: `${o.label} (${o.unit})`, selected: k === objective })));
  objSel.addEventListener('change', () => ui.setOpt({ objective: objSel.value }));
  const stInput = h('input', { type: 'text', id: 'opt-stations', value: st.stations, spellcheck: 'false', autocomplete: 'off' });
  stInput.addEventListener('change', () => ui.setOpt({ stations: stInput.value }));
  const mvaInput = h('input', { type: 'number', id: 'opt-maxmva', value: st.maxMva > 0 ? String(st.maxMva) : '', min: '0', step: '0.1', placeholder: '제한 없음' });
  mvaInput.addEventListener('change', () => ui.setOpt({ maxMva: Number(mvaInput.value) > 0 ? Number(mvaInput.value) : 0 }));

  const stationVals = parseNumberList(st.stations, 40).map((v) => Math.round(v));
  let combos = Math.max(1, stationVals.length);
  const sets = dimsWithLevels.map((d) => {
    const chosen = (st.sel[d.id] || []).filter((v) => levelsOf(d).some((l) => l.v === v));
    combos *= Math.max(1, chosen.length);
    const current = d.current(base);
    const curName = (d.levels.find((l) => l.v === current) || {}).name || (d.id === 'voltage' ? mvName(base.mv.voltageKv) : String(current));
    return h(
      'fieldset',
      null,
      h('legend', { text: d.label }),
      levelsOf(d).map((l) => {
        const id = `opt-${d.id}-${l.v}`;
        const box = h('input', { type: 'checkbox', id, checked: chosen.includes(l.v) });
        box.addEventListener('change', () => {
          const next = new Set(st.sel[d.id] || []);
          if (box.checked) next.add(l.v);
          else next.delete(l.v);
          ui.setOpt({ sel: { ...st.sel, [d.id]: levelsOf(d).map((x) => x.v).filter((v) => next.has(v)) } });
        });
        return h('label', { class: 'ck', for: id }, box, l.name);
      }),
      chosen.length ? null : h('span', { class: 'hint', text: `고르지 않으면 지금 값(${curName}) 그대로` }),
    );
  });

  const run = h('button', { type: 'button', class: 'btn primary', id: 'opt-run', text: ui.optBusy ? '계산 중…' : `최적화 실행 (${num(combos)}개 조합)`, disabled: ui.optBusy || combos > 1200 });
  run.addEventListener('click', () => {
    ui.setOpt({ stations: stInput.value, maxMva: Number(mvaInput.value) > 0 ? Number(mvaInput.value) : 0 }, true);
    ui.runOptimize();
  });
  const stop = h('button', { type: 'button', class: 'btn', id: 'opt-stop', text: '중지', hidden: !ui.optBusy });
  stop.addEventListener('click', () => ui.stopOptimize());
  const status = h('span', { class: 'status', id: 'opt-status', role: 'status', text: ui.optStatus || '' });
  const cautions = [];
  if (combos > 1200) cautions.push('조합이 1,200개를 넘습니다. 선택지를 줄여 주세요.');
  if (stationVals.length > 1 && !base.econ.includeStation && (objective === 'total' || objective === 'capex')) cautions.push('수배전반 설비비가 총비용에서 빠져 있어, 수배전반이 많을수록 유리하게만 나옵니다. ‘단가 · 손실’에서 설비비를 켜거나 최대 용량 제약을 함께 쓰세요.');

  add(
    root,
    h('div', { class: 'panel-head' }, h('p', { class: 'panel-lede', text: '현재 시나리오를 기준으로, 아래에서 고른 선택지의 모든 조합을 계산해 목적값이 가장 작은 안을 찾습니다. 나머지 조건(부지, 모듈, 단가, 전압강하 한도 등)은 현재 시나리오 그대로입니다.' })),
    h(
      'div',
      { class: 'opt-form' },
      h('div', null, h('label', { class: 'lbl', for: 'opt-objective', text: '줄이려는 값' }), objSel, h('p', { class: 'hint', text: '총비용에 넣을 항목은 ‘단가 · 손실’에서 정합니다.' })),
      h('div', null, h('label', { class: 'lbl', for: 'opt-stations', text: '수배전반 수 후보 (쉼표로 구분)' }), stInput, h('p', { class: 'hint', text: stationVals.length ? `${num(stationVals.length)}개 값` : '비우면 지금 값 그대로' })),
      h('div', null, h('label', { class: 'lbl', for: 'opt-maxmva', text: '수배전반 1대 최대 용량 (MVA)' }), mvaInput, h('p', { class: 'hint', text: '저압 차단기 6,300 A 기준이면 800 V 에서 약 8.7 MVA' })),
      sets,
    ),
    h('div', { class: 'opt-run' }, run, stop, status),
    cautions.map((t) => h('div', { class: 'warn' }, h('span', { class: 'warn-i', 'aria-hidden': 'true', text: '!' }), h('strong', { text: '주의' }), h('span', { text: t }))),
  );

  const res = ui.optResult;
  if (!res) {
    add(root, h('p', { class: 'empty', text: '‘최적화 실행’을 누르면 가장 좋은 안, 선택지별 영향, 투자비–손실 균형이 여기에 표시됩니다.' }));
    return;
  }
  const O = OBJECTIVES[res.objective];
  const bad = res.runs.filter((r) => !r.feasible);
  if (res.best < 0) {
    add(root, h('p', { class: 'empty', text: `계산한 ${num(res.runs.length)}개 조합 가운데 조건을 만족하는 안이 없습니다. 최대 용량 제약을 풀거나 선택지를 늘려 보세요.` }));
    return;
  }
  const bestValue = res.runs[res.best].value;
  const pick = ui.optPick != null && res.runs[ui.optPick] && res.runs[ui.optPick].feasible ? ui.optPick : res.best;
  const run0 = res.runs[pick];
  const sm = run0.summary;
  const nameOf = (r) => res.dims.map((d) => d.names[String(r.choice[d.id])]).join(' · ');
  const rank = res.order.indexOf(pick) + 1;
  const addBtn = (r, label = '시나리오로 추가') => {
    const b = h('button', { type: 'button', class: 'btn small', text: label });
    b.addEventListener('click', () => ui.addScenarioFrom(r.params, `최적화 · ${nameOf(r)}`));
    return b;
  };
  const dl = (pairs) => h('dl', null, pairs.map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]));
  const backBtn = h('button', { type: 'button', class: 'btn small', text: '최적안으로 돌아가기', hidden: pick === res.best });
  backBtn.addEventListener('click', () => ui.pickRun(null));

  add(
    root,
    h('h3', { class: 'h3', text: pick === res.best ? '가장 좋은 안' : `선택한 안 (${num(rank)}위)` }),
    h(
      'div',
      { class: 'opt-best', id: 'opt-best' },
      h(
        'div',
        null,
        h('h4', { text: O.label }),
        h('div', { class: 'big' }, auto(run0.value), h('span', { class: 'kpi-u', text: O.unit })),
        h('p', { class: 'kpi-n', text: pick === res.best ? `가능한 ${num(res.feasibleCount)}개 안 가운데 최소` : `최적안보다 +${auto(run0.value - bestValue)} ${O.unit}` }),
        h('div', { class: 'row' }, addBtn(run0), backBtn),
      ),
      h('div', null, h('h4', { text: '선택' }), dl([...res.dims.map((d) => [d.label, d.names[String(run0.choice[d.id])]]), ['수배전반 용량', `평균 ${num(sm.stationMva, 2)} · 최대 ${num(sm.stationMvaMax, 2)} MVA`], [`${mvName(sm.mvKv)} 피더`, `${num(sm.nFeeders)}회선`]])),
      h(
        'div',
        null,
        h('h4', { text: '내역' }),
        dl([
          ['케이블비', `${num(eok(sm.costCable), 1)} 억원 (DC ${num(eok(sm.costDcString), 1)} · 집전 ${num(eok(sm.costCollector), 1)} · ${mvName(sm.mvKv)} ${num(eok(sm.costMv), 1)})`],
          ['포설 · 트렌치 · 설비', `${num(eok(sm.costInstall), 1)} · ${num(eok(sm.costTrench), 1)} · ${num(eok(sm.costStation), 1)} 억원${sm.costStationPremium > 0 ? ` (설비에 33kV 할증 ${num(eok(sm.costStationPremium), 1)} 포함)` : ''}`],
          ['손실 현재가치', `${num(eok(sm.costLoss), 1)} 억원 (피크 ${num(sm.lossKw, 0)} kW)`],
          ['총비용', `${num(eok(sm.costTotal), 1)} 억원`],
          ['케이블 연장', `${num(sm.kmTotal, 0)} km · 트렌치 ${num(sm.kmTrench, 1)} km`],
          ['전압강하 최대', `${num(sm.vdWorst, 2)} %`],
        ]),
      ),
    ),
  );

  if (res.effects.length) {
    add(
      root,
      h('h3', { class: 'h3', text: '선택지별 영향' }),
      h('p', { class: 'panel-lede', text: '각 선택지를 고정하고 나머지를 가장 유리하게 골랐을 때, 전체 최적보다 얼마나 더 드는지입니다. 막대가 길수록 그 선택을 피해야 하고, 폭이 큰 변수일수록 결과를 크게 좌우합니다.' }),
      penaltyBars(res.effects, bestValue, O.unit),
    );
  }

  const sens = ui.optSens;
  if (sens && sens.rows.length) {
    // 0.2배 ~ 5배 구간을 로그 눈금으로 편 막대 위에, 최적안이 유지되는 범위를 칠한다
    const pos = (m) => Math.max(0, Math.min(1, Math.log(m / 0.2) / Math.log(25)));
    const fmtV = (row, v) => (row.unit === '배' ? `${num(v, 2)}배` : row.unit === '%' ? `${num(v, 1)} %` : `${num(v, row.base >= 1000 ? 0 : row.base >= 10 ? 0 : 2)} ${row.unit}`);
    // 범위 끝까지 가도 바뀌지 않을 때의 표기 (기본 범위는 ⅕배~5배, 가정에 따라 0 부터 10배까지)
    const endLo = (row) => (row.lo === 0 ? fmtV(row, 0) : row.lo === 0.2 ? '⅕ 이하' : `${num(row.lo, 2)}배 이하`);
    const endHi = (row) => (row.hi === 5 ? '5배 이상' : `${fmtV(row, row.base * row.hi)} 이상`);
    const st = h('table', { class: 'tbl sens', id: 'opt-sens' });
    st.append(h('thead', null, h('tr', null, ['가정', '지금 값', '최적안이 그대로인 범위', '', '범위를 벗어나면 바뀌는 선택', '절반 · 두 배일 때 기준안의 손해'].map((t, i) => h('th', { class: i === 5 ? 'r' : '', text: t })))));
    const sb = h('tbody');
    for (const row of sens.rows) {
      const lo = row.low ? row.low.mult : row.lo;
      const hi = row.high ? row.high.mult : row.hi;
      const change = (f, word) => (f ? h('div', null, h('strong', { text: `${word} ` }), f.changed.map((c) => `${c.label} → ${c.to}`).join(', ')) : null);
      sb.append(
        h(
          'tr',
          null,
          h('td', { class: 'nw', text: row.label }),
          h('td', { class: 'nw', text: fmtV(row, row.base) }),
          h('td', { class: 'nw' }, h('span', { class: 'rng', role: 'img', 'aria-label': `${num(lo, 2)}배 ~ ${num(hi, 2)}배` }, h('b', { style: { left: `${pos(lo) * 100}%`, width: `${(pos(hi) - pos(lo)) * 100}%` } }), h('i', { style: { left: `calc(${pos(1) * 100}% - 1px)` } }))),
          h('td', { class: 'nw', text: `${row.low ? fmtV(row, row.low.value) : endLo(row)} ~ ${row.high ? fmtV(row, row.high.value) : endHi(row)}` }),
          h('td', null, row.low || row.high ? [change(row.low, '아래로:'), change(row.high, '위로:')] : '이 범위에서는 바뀌지 않음'),
          h('td', { class: 'r nw', text: `${num(eok(row.regretHalf), 1)} · ${num(eok(row.regretDouble), 1)} 억원` }),
        ),
      );
    }
    st.append(sb);
    add(
      root,
      h('h3', { class: 'h3', text: '단가 가정이 달라지면' }),
      h('p', { class: 'panel-lede', text: '가정을 하나씩 위아래로 움직였을 때 최적안이 그대로인 범위입니다(막대의 세로선이 지금 값, 눈금은 ⅕배~5배). 범위가 좁은 가정부터 프로젝트 값으로 확인하세요. ‘33kV 설비 할증’ 행의 경계가 22.9kV 와 33kV 가 갈리는 손익분기 할증입니다(0% 부터 10배까지 봅니다). 설계는 지금 단가에서 정한 그대로 두고 비용만 다시 계산하므로, 단가에 따라 설계가 달라지는 ‘비용 최적 위치’와 ‘경제 굵기’의 변화는 반영되지 않습니다.' }),
      h('div', { class: 'tbl-wrap' }, st),
    );
  }

  const paretoSet = new Set(res.pareto);
  const points = [];
  res.runs.forEach((r, i) => {
    if (!r.feasible) return;
    points.push({
      x: eok(r.summary.costCapex),
      y: eok(r.summary.costLoss),
      pareto: paretoSet.has(i),
      picked: i === pick,
      best: i === res.best,
      title: nameOf(r),
      rows: [
        [O.label, `${auto(r.value)} ${O.unit}`],
        ['투자비', `${num(eok(r.summary.costCapex), 1)} 억원`],
        ['손실 현재가치', `${num(eok(r.summary.costLoss), 1)} 억원`],
        ['케이블 연장', `${num(r.summary.kmTotal, 0)} km`],
      ],
      onPick: () => ui.pickRun(i),
    });
  });
  if (points.length > 2) {
    add(
      root,
      h('h3', { class: 'h3', text: '투자비와 손실의 균형' }),
      h('p', { class: 'panel-lede', text: '투자비는 케이블비에 총비용에 포함한 트렌치·설비비를 더한 값입니다. 왼쪽 아래일수록 둘 다 작습니다.' }),
      scatterPlot({ points, xLabel: '투자비', yLabel: '손실 현재가치', unit: '억원' }),
    );
  }

  const tbl = h('table', { class: 'tbl', id: 'opt-rank' });
  const heads = ['순위', ...res.dims.map((d) => d.label), O.label, '케이블비', '포설', '트렌치', '설비', '손실', '케이블 연장', '수배전반 최대', ''];
  const hu = ['', ...res.dims.map(() => ''), O.unit, '억원', '억원', '억원', '억원', '억원', 'km', 'MVA', ''];
  tbl.append(h('thead', null, h('tr', null, heads.map((t, i) => h('th', { class: i === 0 || i > res.dims.length ? 'r' : '' }, t, hu[i] ? h('span', { class: 'th-u', text: hu[i] }) : null)))));
  const body = h('tbody');
  res.order.slice(0, 20).forEach((i, k) => {
    const r = res.runs[i];
    const view = h('button', { type: 'button', class: 'btn small', text: '보기' });
    view.addEventListener('click', () => ui.pickRun(i));
    body.append(
      h(
        'tr',
        { class: i === pick ? 'picked' : '' },
        h('td', { class: 'r' }, k === 0 ? h('span', { class: 'best', text: '최적' }) : null, num(k + 1)),
        res.dims.map((d) => h('td', { text: d.names[String(r.choice[d.id])] })),
        h('td', { class: 'r' }, h('strong', { text: auto(r.value) })),
        h('td', { class: 'r', text: num(eok(r.summary.costCable), 1) }),
        h('td', { class: 'r', text: num(eok(r.summary.costInstall), 1) }),
        h('td', { class: 'r', text: num(eok(r.summary.costTrench), 1) }),
        h('td', { class: 'r', text: num(eok(r.summary.costStation), 1) }),
        h('td', { class: 'r', text: num(eok(r.summary.costLoss), 1) }),
        h('td', { class: 'r', text: num(r.summary.kmTotal, 0) }),
        h('td', { class: 'r', text: num(r.summary.stationMvaMax, 2) }),
        h('td', { class: 'r' }, h('span', { class: 'row-btns' }, view, addBtn(r, '추가'))),
      ),
    );
  });
  tbl.append(body);
  const reasons = {};
  for (const r of bad) for (const why of r.reasons) reasons[why] = (reasons[why] || 0) + 1;
  add(
    root,
    h('h3', { class: 'h3', text: `상위 ${num(Math.min(20, res.order.length))}개 안` }),
    h(
      'div',
      { class: 'panel-head' },
      h('p', { class: 'panel-lede', text: `계산 ${num(res.runs.length)}개 · 조건 만족 ${num(res.feasibleCount)}개${bad.length ? ` · 제외 ${num(bad.length)}개 (${Object.entries(reasons).map(([k, v]) => `${k} ${num(v)}`).join(', ')})` : ''}${res.stopped ? ' · 중간에 멈춘 결과' : ''}` }),
      ui.exportButtons('최적화 결과', () => toCsv(optimizeCsv(res))),
    ),
    h('div', { class: 'tbl-wrap' }, tbl),
  );
}

function optimizeCsv(res) {
  const O = OBJECTIVES[res.objective];
  const rows = [['순위', ...res.dims.map((d) => d.label), `${O.label}(${O.unit})`, '조건 만족', '제외 사유', '케이블비 억원', '포설·단말 억원', '트렌치 억원', '설비 억원', '손실 현재가치 억원', '총비용 억원', '케이블 연장 km', 'DC km', '집전 km', '내부망 km', '트렌치 km', '동 t', '알루미늄 t', '수배전반 최대 MVA', '피더 수', '최대 전압강하 %']];
  const rankOf = new Map(res.order.map((i, k) => [i, k + 1]));
  const idx = res.runs.map((_, i) => i).sort((a, b) => (rankOf.get(a) || 1e9) - (rankOf.get(b) || 1e9));
  for (const i of idx) {
    const r = res.runs[i];
    const s = r.summary;
    rows.push([rankOf.get(i) || '', ...res.dims.map((d) => d.names[String(r.choice[d.id])]), r.value.toFixed(3), r.feasible ? 'O' : 'X', r.reasons.join(' / '), (s.costCable / 1e8).toFixed(3), (s.costInstall / 1e8).toFixed(3), (s.costTrench / 1e8).toFixed(3), (s.costStation / 1e8).toFixed(3), (s.costLoss / 1e8).toFixed(3), (s.costTotal / 1e8).toFixed(3), s.kmTotal.toFixed(1), s.kmDcString.toFixed(1), s.kmCollector.toFixed(1), s.kmMv.toFixed(1), s.kmTrench.toFixed(2), s.cuTon.toFixed(1), s.alTon.toFixed(1), s.stationMvaMax.toFixed(2), s.nFeeders, s.vdWorst.toFixed(2)]);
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
      const est = unitPrice(fam, z.s, p.econ, {}, p.cables.priceBook);
      const booked = !!priceBookEntry(p.cables.priceBook, key);
      const ov = p.cables.priceOverrides[key];
      const input = h('input', { type: 'number', id: `price-${fam.id}-${z.s}`, min: '0', step: '100', placeholder: num(est), value: ov == null ? '' : String(ov), 'aria-label': `${fam.short} ${z.s}㎟ 단가` });
      input.addEventListener('change', () => ui.setPrice(key, input.value));
      body.append(
        h(
          'tr',
          { class: inUse.has(key) ? 'used' : '' },
          h('td', { class: 'r' }, num(z.s), !z.std ? h('span', { class: 'tag', text: fam.stdName ? '주요 외' : '표준 외' }) : null, inUse.has(key) ? h('span', { class: 'tag on', text: '사용 중' }) : null),
          installs.map(([k]) => h('td', { class: 'r' }, num(z.amp[k]), z.est || (z.estAt && z.estAt[k]) ? h('span', { class: 'approx', title: '추정·외삽값', text: '≈' }) : null)),
          h('td', { class: 'r', text: String(z.r20) }),
          h('td', { class: 'r' }, num(est), booked ? h('span', { class: 'tag', title: '견적기의 케이블 단가 공식에서 받은 값', text: '견적기' }) : null),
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
  ['이 도구의 용도', ['개념설계 단계에서 설계안끼리 케이블 물량과 경로를 비교하고, 고른 선택지 안에서 가장 유리한 조합을 찾는 용도입니다. 상세설계 도면이나 내역서를 대신하지 않습니다.', '같은 가정을 모든 안에 똑같이 적용하므로, 절대값보다 안 사이의 차이를 보는 데 적합합니다.']],
  [
    '배치',
    ['구조물은 동서로 길게 놓이고 남북으로 일정한 행 간격을 둡니다. 남북 도로와 동서 도로가 격자를 이루며, 외곽 도로는 부지 경계선을 따라 있다고 봅니다.', '제외 구역(저수지·철탑·건물 등)에는 구조물과 도로를 놓지 않고, 둘레를 돌아가는 길이 있다고 봅니다. 케이블 경로는 제외 구역을 관통하지 않습니다.', '지형 고저차, 음영, 배수로, 기존 지장물은 반영하지 않습니다. 부지 경계는 ‘부지 편집’이나 KML·GeoJSON·좌표 불러오기로 넣습니다.', '스트링은 가까운 것끼리 묶습니다. 밴드를 구조물 몇 개 폭의 세로 띠로 나눠 띠를 따라가며 인버터(또는 접속반) 용량만큼씩 끊습니다.'],
  ],
  [
    '인버터 위치',
    [
      '어레이 내부: 묶음 중심에 가장 가까운 구조물 끝. 도로변: 그 행이 만나는 가까운 남북 도로(또는 외곽).',
      '비용 최적: 기기마다 묶음 중심에서 도로까지 구조물 한 칸씩 옮겨 보며 (DC 스트링 비용) + (집전 케이블 비용 + 그 구간 트렌치 비용)이 가장 작은 자리를 고릅니다. 비용에는 총비용에 포함하기로 한 항목(손실, 트렌치)만 들어갑니다.',
      '그래서 집전 케이블이 비쌀수록(동, 굵은 케이블) 도로 쪽으로, 쌀수록 어레이 안쪽으로 갑니다. 어느 도로로 나갈지는 묶음 중심에서 가까운 쪽으로 정하며, 수배전반 위치에 따라 다시 고르지는 않습니다.',
    ],
  ],
  [
    '케이블 경로와 길이',
    [
      'DC 스트링: 구조물을 따라 동서로 간 뒤 인버터 위치에서 남북으로 꺾는 ㄱ자 경로. 인버터를 수배전반 옆에 모으면 행 끝 도로로 나와 도로망을 따라 수배전반까지 갑니다.',
      '저압 AC·DC 간선·내부망(22.9kV·33kV): 도로망(남북·동서 도로와 외곽)을 따라가는 최단경로. 인버터가 어레이 내부에 있으면 행 사이 통로를 따라 가까운 도로로 나옵니다.',
      '회로 길이 = 경로 길이 × 여유율 + 단말 여유. 케이블 연장 = 도체 수(DC 2, 3상 3) × 병렬 조수 × 회로 길이.',
      '접지선, 중성선, 통신·제어 케이블, 모듈 간 연결선은 포함하지 않습니다.',
    ],
  ],
  [
    '트렌치와 다조 포설 저감',
    [
      '경로를 모두 깐 뒤 도로망 구간마다 함께 지나는 회선 수를 셉니다. 트렌치 한 열에 넣는 회선 수 한도를 넘으면 옆에 한 열을 더 판다고 보고, 트렌치 연장 = 구간 길이 × 열 수로 셉니다.',
      '회로마다 지나는 구간 중 가장 붐비는 곳의 한 열당 회선 수로 다조 저감계수를 정합니다(저압·DC 간선: IEC 60364-5-52 표 B.52.19 수준, 내부망: 22.9kV 제조사 자료의 2·3회선 허용전류 비 0.88·0.83 을 33kV 에도 같이 씀. IEC 60502-2 표 B.21 의 관로 간격 0.4 m 값 0.89·0.81 과 비슷한 수준). 수배전반이 적거나 기기가 몰릴수록 케이블이 굵어지고 트렌치가 늘어나는 효과가 이렇게 반영됩니다.',
      '이때 케이블별 보정계수에는 지중 온도와 토양 열저항 보정만 넣습니다. 자동 계산을 끄면 그 계수가 전체 저감계수가 되고 트렌치는 구간마다 한 열로 셉니다.',
      '열 사이의 열적 간섭, 내부망 케이블과 저압이 같은 트렌치에 있을 때의 상호 영향은 반영하지 않습니다.',
    ],
  ],
  [
    '굵기 선정',
    [
      '허용전류: 기준 허용전류 × 보정계수 × 다조 저감 × 병렬 저감(2조 0.90, 3조 0.80, 4조 0.75) ≥ 설계전류.',
      '설계전류: DC 스트링 1.25 × Isc, DC 간선 1.25 × Isc × 스트링 수, 저압 AC 인버터 최대 피상전력 기준 전류 × 여유율, 내부망 하류 수배전반 용량 합 ÷ (√3 × 내부망 전압) × 여유율.',
      '전압강하: DC 2선식 2·I·R·L, 3상 √3·I·(R·cosφ + X·sinφ)·L. 도체 온도 20℃ 에서는 KEC 간이식(35.6·30.8)과 3% 안쪽으로 맞습니다.',
      '내부망은 피더 끝까지의 누적 전압강하가 한도 안에 들도록 구간별로 한도를 나눠 줍니다. 루프는 모든 구간을 피더 전체 부하로 선정합니다.',
      '내부망 단락전류를 넣으면 S ≥ I·√t / k (동 143, 알루미늄 94)보다 가는 굵기를 쓰지 않습니다. 동심 중성선·차폐의 단락 강도, 보호 협조, 차단기 정격은 검토하지 않습니다.',
      '병렬 포설은 동 50㎟, 알루미늄 70㎟ 이상에서만 씁니다(KEC 123).',
      '굵기 종류 수를 제한하면, 회로별 필요 굵기를 구한 뒤 남길 굵기를 케이블비가 가장 덜 늘어나게 고르고(동적계획법) 나머지 회로는 남긴 굵기 중 바로 위 것으로 올립니다.',
    ],
  ],
  [
    '수배전반과 피더',
    ['수배전반 위치는 소속 기기까지의 도로망 거리 합이 가장 작은 도로 위 지점입니다. 전압강하 때문에 굵어지는 긴 회로에는 벌점을 줍니다. 내부망 경로까지 함께 고려해 위치를 다듬지는 않습니다.', '용량 편차 허용 범위 안에서 기기를 수배전반에 나눕니다. 발견적 해법이라 수학적 최적을 보장하지는 않으며, 배선도에서 수배전반을 끌어 직접 고칠 수 있습니다.', '내부망 피더는 피더 한도 안에서 경로 길이가 줄어드는 방향으로 수배전반을 묶고 순서를 정합니다.', '수배전반 1대의 저압 모선 전류가 6,300 A 를 넘으면 경고합니다. 변압기 임피던스, 단락용량은 검토하지 않습니다.'],
  ],
  [
    '내부망 전압 (22.9kV · 33kV)',
    [
      '수배전반(변압기)과 변전소를 잇는 내부망을 22.9kV 로 할지 33kV 로 할지 고릅니다. 같은 용량이면 33kV 의 전류는 22.9 ÷ 33 = 0.69배이고, 같은 도체에서 손실은 그 제곱인 0.48배입니다.',
      '전압을 바꾸면 세 가지가 함께 바뀝니다. ① 케이블: 22.9kV 는 동심중성선(도체 단면적의 1/3)이 있는 CNCV-W 계열, 33kV 는 동 차폐 16·25·35㎟ 인 IEC 60502-2 18/30(36)kV 케이블. ② 피더 1회선 한도: 개폐기 정격과 케이블 허용전류가 전류로 정해지므로 같은 전류가 되게 환산합니다(22.9kV 15 MVA = 33kV 21.6 MVA = 378 A). ③ 비용: 수배전반 설비비에 ‘33kV 설비 할증’을 곱하고, 종단접속은 33kV 단가를 씁니다.',
      '그래서 33kV 는 피더 수와 내부망 케이블·손실·트렌치가 줄고 설비비가 늘어납니다. 어느 쪽이 유리한지는 설비 할증에 달려 있으며, 그 손익분기는 ‘설계 조건 › 내부망’의 전압 비교와 자동 최적화의 ‘단가 가정이 달라지면’ 표에 나옵니다.',
      '33kV 케이블 허용전류는 IEC 60502-2 부속서 B 의 표(지중 20℃, 1.5 K·m/W, 1공 1조 삼각배열)를 같은 부속서의 보정계수로 22.9kV 표와 같은 조건(지중 25℃, 1.0 K·m/W)으로 옮긴 값입니다. 22.9kV 표가 관로 1공 3조·깊이 1.4 m 기준이므로, 같은 조건으로 견주려고 1공 3조 값(1공 1조 값 × 0.9, IEC 60287 방식으로 두 조건을 계산해 잡은 추정)을 기본으로 씁니다. 같은 방식으로 22.9kV 표를 계산하면 표보다 4~6% 낮게 나오므로 33kV 값이 조금 보수적일 수 있습니다. 표의 값은 6/10kV 케이블로 계산된 것이라 18/30kV 케이블에서는 조금 다를 수 있습니다.',
      '33kV 설비 할증(기본 15%)과 종단접속 단가는 가정값입니다. 해외 가격표 사례로는 변압기가 35kV급이 22kV급보다 약 6% 비싸고(베트남 제조사 가격표), 링메인유닛은 40.5kV급이 24kV급의 약 2.9~3.3배이며(베트남 대리점 참고가격), 차단기반은 +0~15% 라는 자료도 있습니다. 설비비 전체로는 6~30% 범위에 해당합니다. 국내에서는 22.9kV(25.8kV급)가 표준이어서 33kV(36kV급) 기기의 값과 납기는 견적으로 확인해야 합니다.',
      '들어 있지 않은 것: 변전소의 주변압기(154/33kV)와 36kV 배전반, 피더 차단기반 수의 차이, 중성점 접지 방식과 지락 보호, 예비품·유지보수, 한전 계통 연계 조건. 내부망 전압은 이런 항목까지 함께 보고 정해야 합니다.',
    ],
  ],
  [
    '자동 최적화',
    ['고른 선택지의 모든 조합을 실제로 계산해 목적값이 가장 작은 안을 고릅니다. 근사 탐색이 아니므로 고른 범위 안에서는 빠짐이 없지만, 고르지 않은 값(예: 후보에 없는 수배전반 수)은 보지 않습니다.', '‘단가 가정이 달라지면’은 계산해 둔 조합들의 물량은 그대로 두고 단가만 바꿔 비용을 다시 구해, 가정 하나를 ⅕배~5배로(33kV 설비 할증은 0% 부터 10배까지) 움직였을 때 1위가 바뀌는 지점을 찾습니다.', '‘선택지별 영향’은 그 값을 고정하고 나머지를 가장 유리하게 골랐을 때의 목적값과 전체 최적의 차이입니다.', '파레토 경계는 투자비와 손실 현재가치를 함께 더 줄일 수 없는 안들입니다.', '수배전반 설비비를 총비용에서 빼면 수배전반이 많을수록 유리하게만 나옵니다. 설비 단가는 가정값이므로 프로젝트 값으로 바꿔야 수배전반 수의 최적이 의미를 가집니다.'],
  ],
  ['손실과 비용', ['손실은 설계 운전전류(DC 는 Imp, AC 는 인버터 최대 출력)에서의 I²R 입니다. 연간 손실량 = 피크 손실 × 손실 등가시간.', '손실 현재가치 = 연간 손실량 × 전력 판매 단가 × 연금현가계수(평가 기간, 할인율).', '케이블 단가는 금속 질량 × 금속 단가에 가공비와 절연 재료비를 얹은 추정식입니다. 시세 변동이 크므로 견적 단가를 넣어 쓰는 것을 권합니다.', '총비용 = 케이블비 + ‘단가 · 손실’에서 켠 항목(트렌치 공사비, 수배전반 설비비, 손실 현재가치, 포설·단말 공사비). 포설비는 케이블 가닥·m 당, 단말비는 도체 끝 1개소 당 단가로 셉니다.', '트렌치·설비·포설·단말 단가와 33kV 설비 할증은 확인되지 않은 가정값입니다. 이 값에 민감한 결론은 자동 최적화의 ‘단가 가정이 달라지면’ 표로 확인하세요.']],
  ['케이블 데이터 출처', ['저압: IEC 60364-5-52 표 B.52.5·B.52.12·B.52.13 (XLPE 90℃). 400㎟ 이상 지중값은 외삽.', '22.9kV 동: 국내 제조사 공개 자료(관로 1공 3조 삼각배열, 지중 25℃, 1.0 K·m/W). 직매는 관로의 1.1배로 추정.', '22.9kV 알루미늄(TR-CNCE-W/AL): 허용전류 공개 자료를 찾지 못해 동 도체 값에서 추정.', '33kV(18/30kV XLPE): IEC 60502-2 부속서 B 표 B.2(동)·B.3(알루미늄)에 같은 부속서의 보정계수(표 B.11 지중 25℃ 0.96, 표 B.14·B.15 토양 1.0 K·m/W 1.12~1.19)를 곱한 값. 500·630㎟ 는 표 범위 밖이라 같은 조건의 제조사 카탈로그 값, 1공 3조 값은 1공 1조 × 0.9 로 잡은 추정. 차폐 단면적은 표 B.1, 리액턴스는 제조사 카탈로그의 삼각 밀착 값을 60 Hz 로 환산.', 'PV DC: EN 50618 표 A.3 (주위 60℃). 도체저항: IEC 60228.']],
];

export function renderNotes(root) {
  clear(root);
  add(root, h('div', { class: 'notes' }, NOTES.map(([title, items]) => h('section', null, h('h3', { class: 'h3', text: title }), h('ul', null, items.map((t) => h('li', { text: t })))))));
}

export { familyOf };
