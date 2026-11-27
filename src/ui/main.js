// 화면 조립과 상태 관리

import { DEFAULT_PARAMS, SITE_PRESETS, clone, evaluate, familyOf, getPath, normalizeParams, runSweep, setPath, summarize } from '../engine/index.js';
import { clear, copyText, debounce, h, num, put } from './dom.js';
import { buildForm } from './form.js';
import { MapView, stationName } from './mapview.js';
import { renderBoq, renderCableDb, renderCompare, renderKpis, renderNotes, renderStations, renderSweep, renderWarnings } from './panels.js';
import { SECTIONS, SERIES, SWEEP_AXES, SWEEP_SERIES } from './schema.js';

// 빌드 때 정해진다: 단독 HTML 파일이면 true (파일 저장 버튼을 보여 준다)
const STANDALONE = typeof __STANDALONE__ !== 'undefined' && __STANDALONE__;
const STORE_KEY = 'pv-cable-planner:v1';
const TABS = [
  ['boq', '물량표'],
  ['stations', '수배전반 · 피더'],
  ['compare', '시나리오 비교'],
  ['sweep', '스윕 분석'],
  ['cables', '케이블 DB'],
  ['notes', '계산 가정'],
];

let uidSeq = 0;
const uid = () => `s${Date.now().toString(36)}${(uidSeq++).toString(36)}`;

function seedScenarios() {
  const mk = (name, patch) => {
    const p = clone(DEFAULT_PARAMS);
    p.name = name;
    for (const [k, v] of Object.entries(patch)) setPath(p, k, v);
    return { id: uid(), params: p };
  };
  // 처음 열었을 때 비교할 거리가 보이도록 넣어 두는 예시 안
  return [mk('예시 A · 도로변 인버터', {}), mk('예시 B · 어레이 내부 인버터', { 'inverter.placement': 'center' }), mk('예시 C · 수배전반 40대', { 'station.count': 40 })];
}

const state = {
  scenarios: [],
  activeId: '',
  tab: 'boq',
  layers: { zones: true, dc: true, col: true, mv: true, devices: true, labels: true },
  open: { site: true, inverter: true, station: true, mv: true, cables: false, econ: false },
  sweep: { axis: 'stations', series: 'placement', view: 'cost', values: {} },
  compareView: 'cost',
  sel: null,
};
const ui = { renaming: false, armedDelete: false, armedReset: false, sweepBusy: false, sweepStatus: '', sweepResult: null, mapMode: 'select' };
const cache = {};
const summaries = new Map();
let result = null;
let form = null;
let map = null;
let summaryTimer = 0;
const miniMaps = [];

// ── 저장 ──────────────────────────────────────────────────────────
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (Array.isArray(d.scenarios) && d.scenarios.length) {
        state.scenarios = d.scenarios.filter((s) => s && s.params).map((s) => ({ id: String(s.id || uid()), params: stripNormalized(s.params) }));
        state.activeId = d.activeId;
        if (TABS.some((t) => t[0] === d.tab)) state.tab = d.tab;
        Object.assign(state.layers, d.layers || {});
        Object.assign(state.open, d.open || {});
        if (d.sweep) Object.assign(state.sweep, d.sweep, { values: { ...(d.sweep.values || {}) } });
        if (d.compareView) state.compareView = d.compareView;
      }
    }
  } catch {
    /* 저장소를 못 쓰는 환경이면 예시로 시작한다 */
  }
  if (!state.scenarios.length) state.scenarios = seedScenarios();
  if (!state.scenarios.some((s) => s.id === state.activeId)) state.activeId = state.scenarios[0].id;
}

function stripNormalized(params) {
  const p = normalizeParams(params);
  p.name = typeof params.name === 'string' && params.name.trim() ? params.name.slice(0, 60) : '이름 없는 안';
  return p;
}

const persist = debounce(() => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ scenarios: state.scenarios, activeId: state.activeId, tab: state.tab, layers: state.layers, open: state.open, sweep: state.sweep, compareView: state.compareView }));
  } catch {
    /* 무시 */
  }
}, 400);

const active = () => state.scenarios.find((s) => s.id === state.activeId) || state.scenarios[0];

// ── 뼈대 ──────────────────────────────────────────────────────────
const el = {
  scn: h('div', { class: 'scn', id: 'scenarios', role: 'tablist', 'aria-label': '시나리오' }),
  params: h('div', { class: 'params-body', id: 'params' }),
  mapBox: h('div', { class: 'map', id: 'map' }),
  tools: h('div', { class: 'map-tools', id: 'map-tools' }),
  inspect: h('div', { class: 'inspect', id: 'inspect', hidden: true }),
  title: h('div', { class: 'titleblock', id: 'titleblock' }),
  kpis: h('section', { class: 'kpis', id: 'kpis', 'aria-label': '핵심 수치' }),
  warnings: h('section', { class: 'warnings', id: 'warnings', hidden: true }),
  tabs: h('nav', { class: 'tabs', id: 'tabs', 'aria-label': '결과 보기' }),
  panel: h('section', { class: 'panel', id: 'panel' }),
  data: h('div', { class: 'data-body' }),
  fatal: h('div', { class: 'fatal', id: 'fatal', hidden: true, role: 'alert' }),
};

function mount() {
  const root = document.getElementById('app');
  root.replaceChildren(
    h(
      'header',
      { class: 'top' },
      h('div', { class: 'brand' }, h('h1', { text: '태양광 단지 배선 비교기' }), h('p', { class: 'lede', text: '22.9kV 수배전반을 얼마나 나누는지, 인버터를 어디에 두는지, 케이블 종류와 굵기를 어떻게 잡는지에 따라 케이블 물량과 경로가 어떻게 달라지는지 비교합니다. 개념설계용이며 상세설계를 대신하지 않습니다.' })),
      h('details', { class: 'data', id: 'data-menu' }, h('summary', { text: '저장 · 불러오기' }), el.data),
    ),
    h('div', { class: 'scn-bar' }, el.scn),
    el.fatal,
    h(
      'div',
      { class: 'work' },
      h('aside', { class: 'params', 'aria-label': '설계 조건' }, h('h2', { class: 'params-h', text: '설계 조건' }), el.params),
      h('main', { class: 'stage' }, h('section', { class: 'mapcard', 'aria-label': '배선도' }, el.tools, el.mapBox, el.inspect, el.title), el.kpis, el.warnings, el.tabs, el.panel),
    ),
  );
}

// ── 시나리오 탭 ───────────────────────────────────────────────────
function renderScenarios() {
  clear(el.scn);
  for (const sc of state.scenarios) {
    const on = sc.id === state.activeId;
    const tab = h('div', { class: `scn-tab${on ? ' on' : ''}` });
    if (on && ui.renaming) {
      const input = h('input', { type: 'text', id: 'scn-rename', value: sc.params.name, maxlength: '60', 'aria-label': '시나리오 이름' });
      const done = (save) => {
        if (!ui.renaming) return;
        ui.renaming = false;
        if (save && input.value.trim()) sc.params.name = input.value.trim();
        invalidateSummary(sc.id);
        renderScenarios();
        renderTitle();
        if (state.tab === 'compare') renderTab();
        persist();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') done(true);
        else if (e.key === 'Escape') done(false);
      });
      input.addEventListener('blur', () => done(true));
      tab.append(input);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    } else {
      tab.append(h('button', { type: 'button', class: 'scn-name', role: 'tab', 'aria-selected': on ? 'true' : 'false', text: sc.params.name, onClick: () => activate(sc.id) }));
    }
    if (on && !ui.renaming) {
      tab.append(
        h('button', { type: 'button', class: 'scn-act', text: '이름', title: '이름 바꾸기', onClick: () => ((ui.renaming = true), renderScenarios()) }),
        h('button', { type: 'button', class: 'scn-act', text: '복제', title: '이 안을 복제해 새 시나리오 만들기', onClick: () => addScenarioFrom(sc.params, `${sc.params.name} 복사`) }),
      );
      if (state.scenarios.length > 1) {
        tab.append(
          h('button', {
            type: 'button',
            class: `scn-act${ui.armedDelete ? ' danger' : ''}`,
            text: ui.armedDelete ? '삭제 확인' : '삭제',
            title: '이 시나리오 삭제',
            onClick: () => {
              if (!ui.armedDelete) {
                ui.armedDelete = true;
                renderScenarios();
                setTimeout(() => {
                  if (ui.armedDelete) {
                    ui.armedDelete = false;
                    renderScenarios();
                  }
                }, 3500);
                return;
              }
              ui.armedDelete = false;
              const idx = state.scenarios.findIndex((s) => s.id === sc.id);
              state.scenarios.splice(idx, 1);
              summaries.delete(sc.id);
              activate(state.scenarios[Math.max(0, idx - 1)].id);
            },
          }),
        );
      }
    }
    el.scn.append(tab);
  }
}

function activate(id) {
  if (!state.scenarios.some((s) => s.id === id)) return;
  state.activeId = id;
  state.sel = null;
  ui.renaming = false;
  ui.armedDelete = false;
  recompute();
}

function addScenarioFrom(params, name) {
  const p = clone(params);
  p.name = name.slice(0, 60);
  const sc = { id: uid(), params: p };
  state.scenarios.push(sc);
  activate(sc.id);
}

// ── 입력 변경 ─────────────────────────────────────────────────────
function setParam(path, value) {
  const p = active().params;
  setPath(p, path, value);
  if (/^(site|layout|module|table|inverter)\.|^station\.(count|balanceTol)$/.test(path)) p.station.overrides = {};
  const m = /^cables\.(\w+)\.family$/.exec(path);
  if (m) {
    // 계열이 바뀌면 굵기 체계가 달라지므로 가까운 값으로 맞춘다
    const cat = m[1];
    const fam = familyOf(p.cables[cat].family, cat);
    const sizes = fam.sizes.map((z) => z.s);
    const c = p.cables[cat];
    c.size = sizes.reduce((a, b) => (Math.abs(b - c.size) < Math.abs(a - c.size) ? b : a));
    if (!sizes.includes(c.minSize)) c.minSize = sizes.find((s) => s >= c.minSize) || sizes[0];
    if (!fam.installs[c.install]) c.install = Object.keys(fam.installs)[0];
  }
  if (path === 'mv.substation.preset' && value === 'custom' && result && result.substation) {
    p.mv.substation.x = Math.round(result.substation.x);
    p.mv.substation.y = Math.round(result.substation.y);
  }
  if (path === 'inverter.type' && value === 'central' && p.inverter.placement === 'station') p.inverter.placement = 'roadside';
  schedule();
}

const schedule = debounce(() => recompute(), 70);

function invalidateSummary(id) {
  summaries.delete(id);
}

function recompute() {
  const sc = active();
  try {
    result = evaluate(sc.params, cache);
    el.fatal.hidden = true;
  } catch (err) {
    el.fatal.hidden = false;
    el.fatal.textContent = `계산 중 오류가 났습니다: ${err && err.message ? err.message : err}. 방금 바꾼 값을 되돌려 보세요.`;
    return;
  }
  summaries.set(sc.id, { key: JSON.stringify(sc.params), summary: summarize(result), result });
  if (state.sel && state.sel.type === 'station' && state.sel.id >= result.stations.length) state.sel = null;
  if (state.sel && state.sel.type === 'feeder' && state.sel.id >= result.feeders.length) state.sel = null;
  renderScenarios();
  form.sync();
  map.setSelection(state.sel);
  map.setResult(result);
  renderInspect();
  renderTitle();
  renderKpis(el.kpis, result);
  renderWarnings(el.warnings, result);
  renderTab();
  persist();
}

// ── 배선도 도구막대 · 표제란 ──────────────────────────────────────
function renderTools() {
  const layerDefs = [
    ['zones', '구역 색', '수배전반별로 어레이를 다른 색으로'],
    ['dc', 'DC 스트링', ''],
    ['col', '집전', '인버터 → 변압기 저압 AC, 또는 접속반 → 인버터 DC 간선'],
    ['mv', '22.9kV', ''],
    ['devices', '기기', '인버터·접속반'],
    ['labels', '이름', ''],
  ];
  const chips = layerDefs.map(([key, label, title]) => {
    const b = h('button', { type: 'button', class: `chip${state.layers[key] ? ' on' : ''}`, 'aria-pressed': state.layers[key] ? 'true' : 'false', title: title || label }, ['dc', 'col', 'mv'].includes(key) ? h('i', { class: 'ln', style: { background: `var(${SERIES[key].color})` } }) : null, label);
    b.addEventListener('click', () => {
      state.layers[key] = !state.layers[key];
      map.setLayers({ [key]: state.layers[key] });
      renderTools();
      persist();
    });
    return b;
  });
  const edit = h('button', { type: 'button', class: `chip sq${ui.mapMode === 'site' ? ' on' : ''}`, 'aria-pressed': ui.mapMode === 'site' ? 'true' : 'false', text: '부지 편집', title: '부지 경계의 꼭짓점을 끌어 옮기거나 추가·삭제합니다' });
  edit.addEventListener('click', () => {
    ui.mapMode = ui.mapMode === 'site' ? 'select' : 'site';
    map.setMode(ui.mapMode);
    renderTools();
  });
  const zoom = (label, title, fn) => h('button', { type: 'button', class: 'chip sq', title, 'aria-label': title, text: label, onClick: fn });
  put(el.tools, 
    h('div', { class: 'tool-group', role: 'group', 'aria-label': '표시' }, chips),
    h(
      'div',
      { class: 'tool-group' },
      edit,
      zoom('−', '축소', () => ((map.userMoved = true), map.zoomBy(1 / 1.4))),
      zoom('+', '확대', () => ((map.userMoved = true), map.zoomBy(1.4))),
      zoom('맞춤', '부지 전체 보기', () => ((map.userMoved = false), map.fit())),
    ),
    ui.mapMode === 'site' ? h('p', { class: 'tool-hint', text: '네모(꼭짓점)를 끌어 옮기고, 변 가운데 동그라미를 끌면 꼭짓점이 추가됩니다. 꼭짓점 위에서 Delete 키를 누르면 지워집니다.' }) : null,
  );
}

function renderInspect() {
  const sel = state.sel;
  const r = result;
  if (!sel || !r) {
    el.inspect.hidden = true;
    clear(el.inspect);
    return;
  }
  const colName = r.collector === 'dcMain' ? 'DC 간선' : '저압';
  const devName = r.collector === 'dcMain' ? '접속반' : '인버터';
  const bits = [];
  const actions = [];
  if (sel.type === 'station') {
    const S = r.stations[sel.id];
    bits.push(h('strong', { text: stationName(S.id) }), `${devName} ${num(S.devs.length)}대`, `${num(S.kva / 1000, 2)} MVA`);
    if (S.colLen > 0) bits.push(`${colName} 회로 ${num(S.colLen / 1000, 2)} km`);
    if (S.feeder >= 0) bits.push(`피더 F${S.feeder + 1}`);
    if (S.manual) {
      actions.push(
        h('button', {
          type: 'button',
          class: 'btn small',
          text: '자동 위치로',
          onClick: () => {
            delete active().params.station.overrides[S.id];
            recompute();
          },
        }),
      );
    }
  } else {
    const f = r.feeders[sel.id];
    const loop = r.params.mv.topology === 'loop';
    bits.push(h('strong', { text: `F${f.id + 1}` }), ['S/S', ...f.stations.map(stationName)].join(' → ') + (loop ? ' → S/S' : ''), `${num(f.kva / 1000, 1)} MVA`, `경로 ${num(f.len / 1000, 2)} km`, `전압강하 ${num(f.vdPct, 2)} %`);
  }
  actions.push(h('button', { type: 'button', class: 'btn small', text: '선택 해제', onClick: () => select(null) }));
  put(el.inspect, h('div', { class: 'inspect-t' }, bits.map((b, i) => [i ? h('span', { class: 'dot', text: '·' }) : null, b])), h('div', { class: 'inspect-a' }, actions));
  el.inspect.hidden = false;
}

function select(sel) {
  state.sel = sel;
  map.setSelection(sel);
  renderInspect();
  if (state.tab === 'stations') renderTab();
}

function renderTitle() {
  const r = result;
  if (!r) return;
  const p = r.params;
  const colLabel = r.collector === 'dcMain' ? 'DC 간선' : '저압 AC';
  const cell = (label, value) => h('div', { class: 'tb-cell' }, h('span', { class: 'tb-l', text: label }), h('span', { class: 'tb-v', text: value }));
  const key = (cls, label, color) => h('span', { class: 'lg' }, h('i', { class: cls, style: color ? { background: `var(${color})` } : null }), label);
  put(el.title, 
    h('div', { class: 'tb-legend', 'aria-label': '범례' }, key('ln', 'DC 스트링', '--s-dc'), key('ln', colLabel, '--s-col'), key('ln thick', '22.9kV', '--s-mv'), key('mk st', '수배전반'), key('mk ss', '변전소(연계점)'), r.atStation ? null : key('mk dv', r.collector === 'dcMain' ? '접속반' : '인버터')),
    h(
      'div',
      { class: 'tb-cells' },
      cell('시나리오', p.name),
      cell('용량', `DC ${num(r.totals.dcKwp / 1000, 1)} MWp · AC ${num(r.totals.acKw / 1000, 1)} MW`),
      cell('부지', `${num(r.totals.areaHa, 1)} ha · 구조물 ${num(r.totals.nTables)} · 스트링 ${num(r.totals.nStrings)}`),
      cell(r.collector === 'dcMain' ? '접속반' : '인버터', r.collector === 'dcMain' ? `${num(r.totals.nDevices)}대 × 스트링 ${num(r.stringsPerDevice)}` : `${num(p.inverter.ratedKw)} kW × ${num(r.totals.nDevices)}대`),
      cell('수배전반', `${num(r.totals.nStations)}대 × ${num(r.totals.stationKva / 1000, 2)} MVA · 피더 ${num(r.totals.nFeeders)}회선`),
    ),
  );
}

// ── 결과 탭 ───────────────────────────────────────────────────────
function renderTabs() {
  put(el.tabs, 
    TABS.map(([id, label]) =>
      h('button', {
        type: 'button',
        class: `tab${state.tab === id ? ' on' : ''}`,
        'aria-current': state.tab === id ? 'page' : null,
        text: label,
        onClick: () => {
          state.tab = id;
          try {
            history.replaceState(null, '', `#${id}`);
          } catch {
            /* 무시 */
          }
          renderTabs();
          renderTab();
          persist();
        },
      }),
    ),
  );
}

function exportButtons(name, getCsv) {
  const status = h('span', { class: 'status', role: 'status' });
  const box = h('textarea', { class: 'csv-fallback', rows: '5', readonly: true, hidden: true, 'aria-label': `${name} CSV` });
  const copy = h('button', { type: 'button', class: 'btn small', text: 'CSV 복사' });
  copy.addEventListener('click', async () => {
    const text = getCsv();
    if (await copyText(text)) {
      status.textContent = '복사했습니다. 엑셀에 붙여넣으면 됩니다.';
      box.hidden = true;
    } else {
      box.hidden = false;
      box.value = text;
      box.select();
      status.textContent = '아래 내용을 직접 복사하세요.';
    }
  });
  const out = [copy];
  if (STANDALONE) {
    const save = h('button', { type: 'button', class: 'btn small', text: 'CSV 저장' });
    save.addEventListener('click', () => download(`${name}.csv`, `﻿${getCsv()}`, 'text/csv'));
    out.push(save);
  }
  return h('div', { class: 'export' }, out, status, box);
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const panelUi = {
  get state() {
    return state;
  },
  get sel() {
    return state.sel;
  },
  get sweepBusy() {
    return ui.sweepBusy;
  },
  get sweepStatus() {
    return ui.sweepStatus;
  },
  get sweepResult() {
    return ui.sweepResult;
  },
  exportButtons,
  select,
  activate,
  addScenarioFrom,
  miniMap(box, r, name) {
    const m = new MapView(box, null, { static: true, label: `${name} 배선도` });
    m.setLayers({ ...state.layers, labels: r.stations.length <= 24 });
    m.setResult(r);
    miniMaps.push(m);
  },
  setState(patch) {
    Object.assign(state, patch);
    renderTab();
    persist();
  },
  setSweep(patch, quiet) {
    Object.assign(state.sweep, patch);
    if (!quiet) renderTab();
    persist();
  },
  runSweep: doSweep,
  setPrice(key, raw) {
    const o = active().params.cables.priceOverrides;
    const v = Number(raw);
    if (raw === '' || !Number.isFinite(v) || v < 0) delete o[key];
    else o[key] = v;
    schedule();
  },
};

function renderTab() {
  if (!result) return;
  const focusId = document.activeElement && el.panel.contains(document.activeElement) ? document.activeElement.id : '';
  const tab = state.tab;
  for (const m of miniMaps) m.destroy();
  miniMaps.length = 0;
  if (tab === 'boq') renderBoq(el.panel, result, panelUi);
  else if (tab === 'stations') renderStations(el.panel, result, panelUi);
  else if (tab === 'compare') {
    ensureSummaries();
    renderCompare(
      el.panel,
      state.scenarios.map((sc) => {
        const s = summaries.get(sc.id);
        const fresh = s && s.key === JSON.stringify(sc.params);
        return { id: sc.id, name: sc.params.name, active: sc.id === state.activeId, summary: fresh ? s.summary : null, result: fresh ? s.result : null };
      }),
      panelUi,
    );
  } else if (tab === 'sweep') renderSweep(el.panel, panelUi);
  else if (tab === 'cables') renderCableDb(el.panel, result, panelUi);
  else renderNotes(el.panel);
  if (focusId) {
    const f = document.getElementById(focusId);
    if (f) f.focus();
  }
}

/** 비교표에 필요한 다른 시나리오들을 한 번에 하나씩 계산한다(화면이 멈추지 않게). */
function ensureSummaries() {
  if (summaryTimer) return;
  const missing = state.scenarios.find((sc) => {
    const s = summaries.get(sc.id);
    return !s || s.key !== JSON.stringify(sc.params);
  });
  if (!missing) return;
  summaryTimer = setTimeout(() => {
    summaryTimer = 0;
    try {
      const r = evaluate(missing.params, cache);
      summaries.set(missing.id, { key: JSON.stringify(missing.params), summary: summarize(r), result: r });
    } catch {
      summaries.set(missing.id, { key: JSON.stringify(missing.params), summary: null, result: null });
    }
    if (state.tab === 'compare') renderTab();
    else ensureSummaries();
  }, 0);
}

function parseValues(text) {
  const out = [];
  for (const t of String(text).split(/[\s,;]+/)) {
    if (!t) continue;
    const v = Number(t);
    if (Number.isFinite(v) && v > 0 && !out.includes(v)) out.push(v);
  }
  return out.sort((a, b) => a - b).slice(0, 24);
}

async function doSweep() {
  if (ui.sweepBusy) return;
  const st = state.sweep;
  const axis = SWEEP_AXES.find((a) => a.id === st.axis) || SWEEP_AXES[0];
  const series = SWEEP_SERIES.find((a) => a.id === st.series) || SWEEP_SERIES[0];
  const values = parseValues(st.values[axis.id] || axis.defaults);
  if (!values.length) {
    ui.sweepStatus = '값을 하나 이상 넣으세요 (예: 8, 16, 32).';
    renderTab();
    return;
  }
  const base = clone(active().params);
  const useSeries = series.id !== 'none';
  const total = values.length * (useSeries ? series.values.length : 1);
  ui.sweepBusy = true;
  ui.sweepStatus = `0 / ${total}`;
  renderTab();
  const tick = () => new Promise((res) => setTimeout(res, 0));
  await tick();
  try {
    const res = await runSweep(base, { path: axis.path, apply: axis.apply, values }, useSeries ? { path: series.path, values: series.values } : null, cache, async (done) => {
      const s = document.getElementById('sweep-status');
      if (s) s.textContent = `${done} / ${total}`;
      await tick();
    });
    ui.sweepResult = {
      ...res,
      axisId: axis.id,
      seriesId: series.id,
      currentX: axis.id === 'inverterKw' ? base.inverter.ratedKw : getPath(base, axis.path.split('|')[0]),
      currentS: useSeries ? getPath(base, series.path.split('|')[0]) : null,
    };
    ui.sweepStatus = `${total}개 조합 계산 완료 · 기준: ${base.name}`;
  } catch (err) {
    ui.sweepStatus = `스윕 중 오류: ${err && err.message ? err.message : err}`;
  }
  ui.sweepBusy = false;
  if (state.tab === 'sweep') renderTab();
}

// ── 입력 패널의 특수 항목 ─────────────────────────────────────────
function siteShapeControl() {
  const sel = h('select', { id: 'f-site-shape' }, h('option', { value: 'auto', text: '자동 직사각형 (용량에 맞춤)' }), Object.entries(SITE_PRESETS).map(([k, v]) => h('option', { value: k, text: `예시 부지 · ${v.label}` })), h('option', { value: 'custom', text: '직접 그리기 · 좌표 입력' }));
  const coords = h('textarea', { id: 'f-site-coords', rows: '6', spellcheck: 'false', 'aria-label': '부지 경계 좌표' });
  const msg = h('p', { class: 'f-msg', role: 'status' });
  const applyBtn = h('button', { type: 'button', class: 'btn small', text: '좌표 적용' });
  const fitBtn = h('button', { type: 'button', class: 'btn small', text: '목표 용량에 맞게 크기 조절' });
  const box = h('details', { class: 'coords', id: 'site-coords-box' }, h('summary', { text: '경계 좌표 (m, 한 줄에 x, y)' }), coords, h('div', { class: 'row' }, applyBtn, fitBtn), msg);
  const hint = h('p', { class: 'f-readout', text: '배선도 위 ‘부지 편집’을 켜면 꼭짓점을 끌어서 모양을 고칠 수 있습니다.' });

  const setSite = (patch) => {
    const p = active().params;
    Object.assign(p.site, patch);
    p.station.overrides = {};
    msg.textContent = '';
    recompute();
  };
  sel.addEventListener('change', () => {
    if (sel.value === 'auto') setSite({ mode: 'auto', preset: '' });
    else if (SITE_PRESETS[sel.value]) setSite({ mode: 'polygon', preset: sel.value, polygon: clone(SITE_PRESETS[sel.value].polygon) });
    else setSite({ mode: 'polygon', preset: 'custom', polygon: result ? result.site.poly.map((q) => [Math.round(q[0]), Math.round(q[1])]) : clone(SITE_PRESETS.lshape.polygon) });
  });
  applyBtn.addEventListener('click', () => {
    const pts = [];
    for (const line of coords.value.split('\n')) {
      const m = line.trim().match(/^(-?\d+(?:\.\d+)?)[\s,;]+(-?\d+(?:\.\d+)?)$/);
      if (m) pts.push([Number(m[1]), Number(m[2])]);
      else if (line.trim()) {
        msg.textContent = `읽을 수 없는 줄이 있습니다: “${line.trim().slice(0, 30)}”. 한 줄에 x, y 두 숫자를 적어 주세요.`;
        return;
      }
    }
    if (pts.length < 3) {
      msg.textContent = '꼭짓점이 세 개 이상 필요합니다.';
      return;
    }
    setSite({ mode: 'polygon', preset: 'custom', polygon: pts });
    msg.textContent = `꼭짓점 ${pts.length}개를 적용했습니다.`;
  });
  fitBtn.addEventListener('click', () => {
    const p = active().params;
    let poly = (p.site.polygon || result.site.poly).map((q) => [q[0], q[1]]);
    for (let k = 0; k < 4; k++) {
      const trial = clone(p);
      Object.assign(trial.site, { mode: 'polygon', polygon: poly, capToTarget: false });
      const r = evaluate(trial, cache);
      const ratio = (r.totals.targetKwp * 1.03) / Math.max(1, r.totals.fitKwp);
      if (Math.abs(ratio - 1) < 0.012) break;
      const f = Math.sqrt(ratio);
      poly = poly.map(([x, y]) => [x * f, y * f]);
    }
    const minX = Math.min(...poly.map((q) => q[0]));
    const minY = Math.min(...poly.map((q) => q[1]));
    setSite({ mode: 'polygon', preset: 'custom', polygon: poly.map(([x, y]) => [Math.round(x - minX), Math.round(y - minY)]) });
    msg.textContent = '목표 용량이 조금 남게 들어가도록 부지 크기를 맞췄습니다.';
  });

  return {
    el: h('div', { class: 'f-custom' }, h('label', { class: 'f f-wide', for: 'f-site-shape' }, h('span', { class: 'f-l', text: '부지 형상' }), h('span', { class: 'f-c' }, sel)), box, hint),
    sync() {
      const p = active().params;
      const poly = p.site.mode === 'polygon';
      sel.value = !poly ? 'auto' : SITE_PRESETS[p.site.preset] ? p.site.preset : 'custom';
      box.hidden = !poly;
      if (poly && document.activeElement !== coords && p.site.polygon) coords.value = p.site.polygon.map((q) => `${Math.round(q[0] * 10) / 10}, ${Math.round(q[1] * 10) / 10}`).join('\n');
      if (poly && result && result.totals.fitKwp) {
        fitBtn.title = `지금 부지에는 최대 ${num(result.totals.fitKwp / 1000, 1)} MWp 가 들어갑니다`;
      }
    },
  };
}

function stationOverridesControl() {
  const text = h('span');
  const btn = h('button', { type: 'button', class: 'btn small', text: '자동 위치로 되돌리기' });
  btn.addEventListener('click', () => {
    active().params.station.overrides = {};
    recompute();
  });
  const wrap = h('p', { class: 'f-readout' }, text, ' ', btn);
  return {
    el: wrap,
    sync() {
      const n = Object.keys(active().params.station.overrides || {}).length;
      text.textContent = n ? `수동으로 옮긴 수배전반 ${n}곳.` : '배선도에서 수배전반(■)을 끌어 옮기면 그 위치로 다시 계산합니다.';
      btn.hidden = n === 0;
    },
  };
}

// ── 저장 · 불러오기 ───────────────────────────────────────────────
function renderData() {
  const box = h('textarea', { id: 'data-json', rows: '6', spellcheck: 'false', 'aria-label': '시나리오 JSON', placeholder: '내보내기를 누르면 여기에 시나리오가 텍스트로 나옵니다. 다른 곳에서 받은 텍스트를 붙여넣고 불러오기를 눌러도 됩니다.' });
  const status = h('p', { class: 'f-msg', role: 'status' });
  const exp = h('button', { type: 'button', class: 'btn small', text: '내보내기 (복사)' });
  const imp = h('button', { type: 'button', class: 'btn small', text: '불러오기' });
  const reset = h('button', { type: 'button', class: 'btn small', text: '예시로 초기화' });
  const payload = () => JSON.stringify({ app: 'pv-cable-planner', version: 1, scenarios: state.scenarios.map((s) => s.params) }, null, 1);
  exp.addEventListener('click', async () => {
    box.value = payload();
    status.textContent = (await copyText(box.value)) ? `시나리오 ${state.scenarios.length}개를 클립보드에 복사했습니다.` : '아래 텍스트를 직접 복사하세요.';
    box.select();
  });
  const importText = (text) => {
    try {
      const d = JSON.parse(text);
      const list = Array.isArray(d) ? d : Array.isArray(d.scenarios) ? d.scenarios : d && d.layout ? [d] : null;
      if (!list || !list.length) throw new Error('시나리오가 들어 있지 않습니다');
      const added = list.map((p) => ({ id: uid(), params: stripNormalized(p) }));
      state.scenarios.push(...added);
      status.textContent = `시나리오 ${added.length}개를 추가했습니다.`;
      activate(added[0].id);
    } catch (err) {
      status.textContent = `불러오지 못했습니다: ${err.message}`;
    }
  };
  imp.addEventListener('click', () => importText(box.value));
  reset.addEventListener('click', () => {
    if (!ui.armedReset) {
      ui.armedReset = true;
      reset.textContent = '모든 시나리오를 지우고 초기화';
      reset.classList.add('danger');
      setTimeout(() => {
        ui.armedReset = false;
        reset.textContent = '예시로 초기화';
        reset.classList.remove('danger');
      }, 4000);
      return;
    }
    ui.armedReset = false;
    state.scenarios = seedScenarios();
    summaries.clear();
    ui.sweepResult = null;
    status.textContent = '예시 시나리오로 되돌렸습니다.';
    activate(state.scenarios[0].id);
    reset.textContent = '예시로 초기화';
    reset.classList.remove('danger');
  });
  const row = [exp, imp];
  if (STANDALONE) {
    const save = h('button', { type: 'button', class: 'btn small', text: '파일로 저장' });
    save.addEventListener('click', () => download('pv-cable-scenarios.json', payload(), 'application/json'));
    row.push(save);
  }
  const file = h('input', { type: 'file', id: 'data-file', accept: '.json,application/json', 'aria-label': '시나리오 파일 열기' });
  file.addEventListener('change', () => {
    const f = file.files && file.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => importText(String(reader.result));
    reader.readAsText(f);
    file.value = '';
  });
  put(el.data, h('p', { class: 'f-readout', text: '시나리오는 이 브라우저에 자동 저장됩니다. 다른 사람에게 넘기거나 백업하려면 텍스트로 내보내세요.' }), h('div', { class: 'row' }, row, reset), box, h('label', { class: 'file', for: 'data-file' }, 'JSON 파일 열기', file), status);
}

// ── 시작 ──────────────────────────────────────────────────────────
function start() {
  load();
  mount();
  try {
    const hash = (location.hash || '').replace('#', '');
    if (TABS.some((t) => t[0] === hash)) state.tab = hash;
  } catch {
    /* 무시 */
  }
  map = new MapView(el.mapBox, {
    select,
    moveStation(id, x, y) {
      active().params.station.overrides[id] = [Math.round(x), Math.round(y)];
      recompute();
    },
    moveSub(x, y) {
      active().params.mv.substation = { preset: 'custom', x: Math.round(x), y: Math.round(y) };
      recompute();
    },
    editSite(poly, done) {
      const p = active().params;
      Object.assign(p.site, { mode: 'polygon', preset: 'custom', polygon: poly });
      p.station.overrides = {};
      if (done || (result && result.ms < 90)) recompute();
    },
  });
  map.setLayers(state.layers);
  form = buildForm(el.params, SECTIONS, {
    params: () => active().params,
    result: () => result,
    set: setParam,
    custom: { siteShape: siteShapeControl, stationOverrides: stationOverridesControl },
    isOpen: (id) => !!state.open[id],
    setOpen: (id, open) => {
      state.open[id] = open;
      persist();
    },
  });
  renderTools();
  renderTabs();
  renderData();
  recompute();

  const onTheme = () => {
    map.refreshTheme();
    for (const m of miniMaps) m.refreshTheme();
  };
  try {
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onTheme);
    new MutationObserver(onTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => map.draw());
  } catch {
    /* 무시 */
  }
  // 저장은 조금 모아서 하므로, 창을 닫거나 가릴 때는 밀린 저장을 바로 끝낸다.
  window.addEventListener('pagehide', () => persist.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) persist.flush();
  });
  window.addEventListener('hashchange', () => {
    const hash = (location.hash || '').replace('#', '');
    if (TABS.some((t) => t[0] === hash) && hash !== state.tab) {
      state.tab = hash;
      renderTabs();
      renderTab();
    }
  });
}

start();

// 자동 점검 스크립트(scripts/smoke.mjs)가 화면 좌표를 계산할 때 쓴다.
window.__pv = {
  state,
  get map() {
    return map;
  },
  get result() {
    return result;
  },
};
