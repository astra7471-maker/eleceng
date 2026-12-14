// 화면 조립과 상태 관리

import { DEFAULT_PARAMS, HOST_DESIGN_PATHS, HOST_GCR_PATHS, HOST_PLANT_PATHS, HOST_PRICE_PATHS, HOST_SLACK_PATHS, HOST_TILT_PATHS, PARAMS_VERSION, SITE_PRESETS, applyHostDesign, applyHostPrices, clone, evaluate, familyOf, getPath, hostCatalog, hostElec, hostExport, hostGcr, hostPlants, hostSlack, hostTilt, migrateParams, mvClassOf, mvName, normalizeParams, optimizeDesign, parcelMode, runSweep, sensitivity, setMvVoltage, setPath, summarize } from '../engine/index.js';
import { connectHost, isEmbedded } from './embed.js';
import { toDxf } from './exporters.js';
import { parseBoundary } from './geoimport.js';
import { clear, copyText, debounce, eok, h, num, put } from './dom.js';
import { buildForm } from './form.js';
import { MapView, stationName } from './mapview.js';
import { parseNumberList, renderBoq, renderCableDb, renderCompare, renderKpis, renderNotes, renderOptimize, renderStations, renderSweep, renderWarnings } from './panels.js';
import { SECTIONS, SERIES, SWEEP_AXES, SWEEP_SERIES } from './schema.js';

// 빌드 때 정해진다: 단독 HTML 파일이면 true (파일 저장 버튼을 보여 준다)
const STANDALONE = typeof __STANDALONE__ !== 'undefined' && __STANDALONE__;
// 견적기 화면 안에 들어가 있으면 저장과 공통 설계 조건을 바깥 프로그램이 맡는다 (embed.js)
const EMBED = isEmbedded();
const host = { link: null, design: null, prices: null, started: false, vars: null };
const STORE_KEY = 'pv-cable-planner:v2';
const OLD_STORE_KEY = 'pv-cable-planner:v1';
const TABS = [
  ['boq', '물량표'],
  ['stations', '수배전반 · 피더'],
  ['compare', '시나리오 비교'],
  ['optimize', '자동 최적화'],
  ['sweep', '스윕 분석'],
  ['cables', '케이블 DB'],
  ['notes', '계산 가정'],
];

let uidSeq = 0;
const uid = () => `s${Date.now().toString(36)}${(uidSeq++).toString(36)}`;

const SEED_REV = 2; // 예시 묶음의 판. 2: 33kV 내부망 예시 추가
const UI_REV = 2; // 화면 기본값의 판. 2: 배선도의 구역 색을 끈 채로 시작(고른 수배전반의 구역만 칠한다)
const SEED_33 = '예시 D · 33kV 내부망';

function seedScenarios(prefix = '예시') {
  const mk = (name, patch, kv) => {
    const p = clone(DEFAULT_PARAMS);
    p.name = name.replace(/^예시/, prefix);
    for (const [k, v] of Object.entries(patch)) setPath(p, k, v);
    if (kv) setMvVoltage(p, kv);
    return { id: uid(), params: p };
  };
  // 처음 열었을 때 비교할 거리가 보이도록 넣어 두는 예시 안. D 는 A 에서 내부망 전압만 33kV 로 바꾼 것
  return [mk('예시 A · 도로변 인버터', {}), mk('예시 B · 어레이 내부 인버터', { 'inverter.placement': 'center' }), mk('예시 C · 인버터 위치 비용 최적', { 'inverter.placement': 'auto' }), mk(SEED_33, {}, 33)];
}

const state = {
  scenarios: [],
  activeId: '',
  tab: 'boq',
  layers: { zones: false, dc: true, col: true, mv: true, devices: true, labels: true, parcels: true },
  open: { site: true, inverter: true, station: true, mv: true, cables: false, econ: false },
  sweep: { axis: 'stations', series: 'placement', view: 'cost', values: {} },
  compareView: 'cost',
  opt: {
    objective: 'total',
    stations: '10, 12, 14, 16, 20, 25, 32',
    maxMva: 8.7,
    sel: { placement: ['center', 'roadside', 'auto'], collector: ['lv-al', 'lv-cu'], voltage: [22.9, 33], mvFamily: ['mv-cu', 'mv-al'], topology: [], sizing: [] },
  },
  sel: null,
};
const ui = { renaming: false, armedDelete: false, armedReset: false, sweepBusy: false, sweepStatus: '', sweepResult: null, mapMode: 'select', optBusy: false, optStatus: '', optResult: null, optSens: null, optPick: null, optStop: false };
const cache = {};
const summaries = new Map();
let result = null;
let form = null;
let map = null;
let summaryTimer = 0;
const miniMaps = [];

// ── 저장 ──────────────────────────────────────────────────────────
/** 저장해 둔 화면 상태를 되살린다. cur: 지금 형식으로 저장한 것인지(예전 저장본이면 false) */
function restore(d, cur) {
  if (d && Array.isArray(d.scenarios) && d.scenarios.length) {
    // 손대지 않은 예시는 새 기본값으로 올리고, 고친 시나리오는 저장했을 때의 계산 기준을 유지한다
    const seedText = new Map(seedScenarios().map((sc) => [sc.params.name, JSON.stringify(sc.params)]));
    state.scenarios = d.scenarios
      .filter((s) => s && s.params)
      .map((s) => {
        const asNew = normalizeParams({ ...s.params, v: PARAMS_VERSION });
        const untouched = cur && seedText.get(asNew.name) === JSON.stringify(asNew);
        return { id: String(s.id || uid()), params: untouched ? asNew : stripNormalized(s.params) };
      });
    if (!cur) {
      // 이전 버전에서 저장한 시나리오: 그때의 계산 기준(전체 저감계수, 트렌치 1열)을 유지한 채 가져오고,
      // 새 기준으로 계산하는 예시를 앞에 둔다.
      for (const sc of state.scenarios) if (!/\(이전 기준\)$/.test(sc.params.name)) sc.params.name = `${sc.params.name} (이전 기준)`.slice(0, 60);
      state.scenarios = seedScenarios().concat(state.scenarios);
      d.activeId = state.scenarios[0].id;
    } else if ((Number(d.seedRev) || 1) < SEED_REV && !state.scenarios.some((sc) => mvClassOf(sc.params.mv.voltageKv).id === '33')) {
      // 33kV 내부망이 생기기 전에 저장한 목록이면, 비교해 볼 33kV 예시를 한 번만 덧붙인다
      const extra = seedScenarios().find((sc) => sc.params.name === SEED_33);
      if (extra) state.scenarios.push(extra);
    }
    state.activeId = d.activeId;
    if (TABS.some((t) => t[0] === d.tab)) state.tab = d.tab;
    Object.assign(state.layers, d.layers || {});
    // 구역 색을 기본으로 켜 두던 때의 저장본이면 한 번만 끈다(그 뒤로는 고른 대로 둔다)
    if ((Number(d.uiRev) || 1) < UI_REV) state.layers.zones = false;
    Object.assign(state.open, d.open || {});
    if (d.sweep) Object.assign(state.sweep, d.sweep, { values: { ...(d.sweep.values || {}) } });
    if (d.compareView) state.compareView = d.compareView;
    if (d.opt) Object.assign(state.opt, d.opt, { sel: { ...state.opt.sel, ...(d.opt.sel || {}) } });
  }
}

function load() {
  // 내장 모드에서는 이 브라우저 저장소를 쓰지 않는다(견적 프로젝트마다 배선 계획이 따로여야 하므로)
  if (!EMBED) {
    try {
      const cur = localStorage.getItem(STORE_KEY);
      const raw = cur || localStorage.getItem(OLD_STORE_KEY);
      if (raw) restore(JSON.parse(raw), !!cur);
    } catch {
      /* 저장소를 못 쓰는 환경이면 예시로 시작한다 */
    }
  }
  if (!state.scenarios.length) state.scenarios = seedScenarios(EMBED ? '배선안' : '예시');
  if (!state.scenarios.some((s) => s.id === state.activeId)) state.activeId = state.scenarios[0].id;
}

/** 바깥 프로그램이 준 설계 조건과 단가표를 모든 시나리오에 반영한다. 바뀐 것이 있으면 true */
function applyHost(seed) {
  let changed = false;
  for (const sc of state.scenarios) {
    if (host.design && applyHostDesign(sc.params, host.design, { seedStations: seed })) changed = true;
    if (host.prices !== undefined && applyHostPrices(sc.params, host.prices)) changed = true;
  }
  if (changed) summaries.clear();
  return changed || seed;
}

/** 내장 모드에서 잠그는 입력: 견적기가 정하는 값 */
function lockedHint(path) {
  if (!EMBED) return '';
  if (host.design && HOST_DESIGN_PATHS.includes(path)) return '견적기의 설계 조건에서 정하는 값입니다';
  if (host.design && hostGcr(host.design) && HOST_GCR_PATHS.includes(path)) return '견적기의 지면피복률(GCR)에서 정해집니다. 설계 조건 › 상세 설계변수에서 바꾸세요';
  if (host.design && hostTilt(host.design) !== null && HOST_TILT_PATHS.includes(path)) return '견적기의 모듈 경사각을 따릅니다. 설계 조건 › 상세 설계변수에서 바꾸세요';
  if (host.design && hostSlack(host.design) !== null && HOST_SLACK_PATHS.includes(path)) return '견적기의 케이블 여장률을 따릅니다. 배선 계획 탭 위쪽에서 바꾸세요';
  if (host.design && hostPlants(host.design) > 0 && HOST_PLANT_PATHS.includes(path)) return '단위 발전소로 나눈 단지입니다. 수배전반 수는 발전소 수이고 수배전반마다 기기 수가 같습니다(견적기의 설계 조건에서 바꾸세요)';
  if (host.design && path in hostElec(host.design)) return path.startsWith('module.') ? '견적기에서 고른 모듈의 값입니다. 설계 조건 › 상세 설계변수에서 바꾸세요' : '견적기에서 고른 인버터의 값입니다. 전기 설계 › LV 에서 바꾸세요';
  if (host.prices && HOST_PRICE_PATHS.includes(path)) return '견적기의 금속 시세(케이블 단가 기준월)를 따릅니다';
  return '';
}

const snapshot = () => ({ seedRev: SEED_REV, uiRev: UI_REV, scenarios: state.scenarios, activeId: state.activeId, tab: state.tab, layers: state.layers, open: state.open, sweep: state.sweep, compareView: state.compareView, opt: state.opt });

function stripNormalized(params) {
  const p = normalizeParams(migrateParams(params));
  p.name = typeof params.name === 'string' && params.name.trim() ? params.name.slice(0, 60) : '이름 없는 안';
  return p;
}

const persist = debounce(() => {
  if (EMBED) {
    if (host.link && host.started) host.link.post('state', { state: clone(snapshot()) });
    return;
  }
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(snapshot()));
  } catch {
    /* 무시 */
  }
}, 400);

// 지금 보고 있는 안의 물량 요약을 바깥 프로그램에 알린다(견적 항목으로 옮길 때 쓴다)
const reportResult = debounce(() => {
  if (!EMBED || !host.link || !result) return;
  host.link.post('result', { id: state.activeId, export: hostExport(result) });
}, 120);

const active = () => state.scenarios.find((s) => s.id === state.activeId) || state.scenarios[0];

// ── 뼈대 ──────────────────────────────────────────────────────────
const el = {
  scn: h('div', { class: 'scn', id: 'scenarios', role: 'tablist', 'aria-label': '시나리오' }),
  scnActs: h('div', { class: 'scn-acts', id: 'scn-acts', role: 'group', 'aria-label': '지금 보는 안' }),
  params: h('div', { class: 'params-body', id: 'params' }),
  mapBox: h('div', { class: 'map', id: 'map' }),
  tools: h('div', { class: 'map-tools', id: 'map-tools' }),
  inspect: h('div', { class: 'inspect', id: 'inspect', hidden: true }),
  legend: h('div', { class: 'tb-legend', id: 'map-legend', 'aria-label': '범례' }),
  mapExport: h('div', { class: 'map-export', id: 'map-export' }),
  kpis: h('section', { class: 'kpis', id: 'kpis', 'aria-label': '핵심 수치' }),
  warnings: h('section', { class: 'warnings', id: 'warnings', hidden: true }),
  tabs: h('nav', { class: 'tabs', id: 'tabs', 'aria-label': '결과 보기' }),
  panel: h('section', { class: 'panel', id: 'panel' }),
  data: h('div', { class: 'data-body' }),
  fatal: h('div', { class: 'fatal', id: 'fatal', hidden: true, role: 'alert' }),
  hostNote: h('p', { class: 'host-note', id: 'host-note', hidden: true }),
  hostHint: h('span', { class: 'host-hint', id: 'host-hint', hidden: true }),
  foot: h('div', { class: 'map-foot' }),
};

function mount() {
  const root = document.getElementById('app');
  root.replaceChildren(
    h(
      'header',
      { class: 'top' },
      h('div', { class: 'brand' }, h('h1', { text: '태양광 단지 배선 비교기' }), h('p', { class: 'lede', text: '수배전반을 얼마나 나누는지, 내부망을 22.9kV 와 33kV 중 무엇으로 하는지, 인버터를 어디에 두는지, 케이블 종류와 굵기를 어떻게 잡는지에 따라 케이블 물량과 경로가 어떻게 달라지는지 비교합니다. 개념설계용이며 상세설계를 대신하지 않습니다.' })),
      h('details', { class: 'data', id: 'data-menu' }, h('summary', { text: '저장 · 불러오기' }), el.data),
    ),
    h('div', { class: 'scn-bar' }, el.scn, el.scnActs),
    el.fatal,
    h(
      'div',
      { class: 'work' },
      // 내장 모드의 안내(바깥 프로그램이 정하는 값·단가)는 입력 패널 머리와 맨 아래에 둔다
      h('aside', { class: 'params', 'aria-label': '설계 조건' }, h('div', { class: 'params-h' }, h('h2', { text: '설계 조건' }), el.hostHint), el.params, el.hostNote),
      // 배선도 카드: 위에는 표시 단추(범례를 겸한다)와 도구, 아래 한 줄에는 기호 범례와 내보내기.
      // 수배전반이나 피더를 고르면 그 줄이 고른 것의 정보로 바뀐다(줄 수가 늘지 않아 아래 내용이 밀리지 않는다)
      h('main', { class: 'stage' }, h('section', { class: 'mapcard', 'aria-label': '배선도' }, el.tools, el.mapBox, put(el.foot, el.inspect, el.legend, el.mapExport)), el.kpis, el.warnings, el.tabs, el.panel),
    ),
  );
}

// ── 내장 모드 안내 ────────────────────────────────────────────────
function renderHostNote() {
  if (!EMBED) return;
  const parts = [];
  if (host.design) {
    const g = hostGcr(host.design);
    parts.push(`설비용량·모듈·인버터${g ? `와 행 간격(지면피복률 ${num(g, 2)})` : ''}은 견적기의 설계 조건을 따릅니다(여기서는 잠겨 있습니다).`);
  }
  if (host.prices && host.prices.items) parts.push(`케이블 단가는 견적기의 단가 공식${host.prices.label ? `(${host.prices.label})` : ''}을 씁니다. 공식에 없는 굵기는 이 화면의 추정식을 씁니다.`);
  else parts.push('케이블 단가는 이 화면의 추정식을 씁니다.');
  el.hostNote.textContent = parts.join(' ');
  el.hostNote.hidden = false;
  // 잠긴 값은 입력칸 없이 글자로만 보여 준다(style.css 의 .locked). 그 까닭을 패널 머리에 한 줄로 적는다
  el.hostHint.textContent = '입력칸 없는 값은 견적기에서 정합니다';
  el.hostHint.title = el.hostNote.textContent;
  el.hostHint.hidden = !host.design;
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
    el.scn.append(tab);
  }
  const cur = active();
  const acts = [];
  if (!ui.renaming) {
    acts.push(
      h('button', { type: 'button', class: 'scn-act', text: '이름 바꾸기', title: '지금 보는 안의 이름 바꾸기', onClick: () => ((ui.renaming = true), renderScenarios()) }),
      h('button', { type: 'button', class: 'scn-act', text: '복제', title: '지금 보는 안을 복제해 새 안 만들기', onClick: () => addScenarioFrom(cur.params, `${cur.params.name} 복사`) }),
    );
    if (state.scenarios.length > 1) {
      acts.push(
        h('button', {
          type: 'button',
          class: `scn-act${ui.armedDelete ? ' danger' : ''}`,
          text: ui.armedDelete ? '삭제 확인' : '삭제',
          title: '지금 보는 안 삭제',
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
            const idx = state.scenarios.findIndex((x) => x.id === cur.id);
            state.scenarios.splice(idx, 1);
            summaries.delete(cur.id);
            activate(state.scenarios[Math.max(0, idx - 1)].id);
          },
        }),
      );
    }
  }
  put(el.scnActs, acts);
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
  // 내부망 전압은 피더 한도와 케이블 계열이 함께 따라가야 한다
  if (path === 'mv.voltageKv') setMvVoltage(p, value);
  else setPath(p, path, value);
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
  if (ui.toolsKv !== toolsKey()) renderTools();
  map.setSelection(state.sel);
  map.setResult(result);
  renderInspect();
  renderLegend();
  renderKpis(el.kpis, result);
  renderWarnings(el.warnings, result);
  renderTab();
  persist();
  reportResult();
}

// ── 배선도 도구막대 · 표제란 ──────────────────────────────────────
// 도구막대를 다시 그려야 하는지 가리는 값: 내부망 전압 이름, 필지로 나눈 배치인지, 집전 방식(저압 AC · DC 간선), 인버터를 수배전반 옆에 모았는지
const toolsKey = () => (result ? `${result.mvName}|${result.site.parcels ? 1 : 0}|${result.collector}|${result.atStation ? 1 : 0}` : '');

/** 빠진 필지를 켜고 끈다(k 열, j 행). 땅은 모든 배선안이 함께 쓰므로 필지로 나눈 안에는 모두 적용한다. k 가 없으면 모두 되살린다 */
function toggleParcel(k, j) {
  const cur = active();
  const same = (q) => q[0] === k && q[1] === j;
  const was = (cur.params.layout.parcelSkip || []).some(same);
  const cols = result && result.site.grid ? result.site.grid.cols : 0;
  for (const sc of state.scenarios) {
    const p = sc.params;
    if (sc !== cur && !parcelMode(p)) continue;
    const list = k == null ? [] : (p.layout.parcelSkip || []).filter((q) => !same(q));
    if (k != null && !was) list.push([k, j]);
    p.layout.parcelSkip = list;
    // 격자의 가로 필지 수가 나중에 달라져 빠진 자리가 어긋나지 않게, 지금 수로 붙잡아 둔다
    if (list.length && !(p.layout.parcelCols > 0) && cols) p.layout.parcelCols = cols;
    p.station.overrides = {};
    invalidateSummary(sc.id);
  }
  recompute();
}
function renderTools() {
  const r = result;
  const central = !!(r && r.collector === 'dcMain');
  const parcels = !!(r && r.site.parcels);
  // 표시 단추는 범례를 겸한다: [켜고 끄는 것, 이름, 설명, 기호]
  const layerDefs = [
    ['dc', 'DC 스트링', '스트링에서 인버터(접속반)까지의 DC 케이블. 넓게 볼 때는 숨기고, 확대하면 행마다 나타납니다', 'ln'],
    ['col', central ? 'DC 간선' : '저압 AC', central ? '접속반 → 인버터 DC 간선' : '인버터 → 변압기 저압 AC', 'ln'],
    ['mv', r ? r.mvName : '내부망', '수배전반과 변전소를 잇는 내부망(집전선로)', 'ln thick'],
  ];
  // 인버터를 수배전반 옆에 모은 안에는 따로 그릴 기기가 없다
  if (!(r && r.atStation)) layerDefs.push(['devices', central ? '접속반' : '인버터', central ? '접속반 위치' : '인버터 위치', 'mk dv']);
  // 필지로 나눈 배치는 필지 하나가 곧 수배전반 하나의 구역이라 구역 색이 필요 없다
  if (!parcels) layerDefs.push(['zones', '구역 색', '수배전반별로 어레이를 다른 색으로 칠합니다. 꺼 두어도 수배전반을 누르면 그 구역이 칠해집니다', 'mk zn']);
  layerDefs.push(['labels', '이름표', '수배전반 이름(T01…)과 변전소(S/S) 표시', 'mk nm']);
  // 필지로 나눈 배치일 때만: 필지 경계와 둑·농로·배수로 표시
  if (parcels) layerDefs.push(['parcels', '필지·둑', '경지정리 필지(발전소 하나씩)의 경계, 필지 사이 둑·농로·배수로, 빠진 필지', 'mk band']);
  // 필지로 나눈 배치에서는 부지 경계를 끌어 고치는 대신 필지를 하나씩 뺀다
  if ((ui.mapMode === 'site' && parcels) || (ui.mapMode === 'parcel' && !parcels)) {
    ui.mapMode = 'select';
    map.setMode('select');
  }
  ui.toolsKv = toolsKey();
  const chips = layerDefs.map(([key, label, title, mark]) => {
    const on = !!state.layers[key];
    const swatch = h('i', { class: mark, style: key in SERIES ? { background: `var(${SERIES[key].color})` } : key === 'parcels' ? { background: 'var(--map-bund)' } : null });
    // 켜 두었지만 지금 축척에서는 숨기는 것(DC 스트링)은 그렇다고 적어 준다
    const zoomOnly = key === 'dc' && on && map && !map.dcShown;
    const b = h('button', { type: 'button', class: `chip${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false', title }, swatch, h('span', { class: 'chip-t', text: label }), zoomOnly ? h('span', { class: 'chip-n', text: '확대하면 보임' }) : null);
    b.addEventListener('click', () => {
      state.layers[key] = !state.layers[key];
      map.setLayers({ [key]: state.layers[key] });
      renderTools();
      persist();
    });
    return b;
  });
  const editMode = parcels ? 'parcel' : 'site';
  const edit = h('button', {
    type: 'button',
    class: `chip sq${ui.mapMode === editMode ? ' on' : ''}`,
    id: parcels ? 'parcel-edit' : 'site-edit',
    'aria-pressed': ui.mapMode === editMode ? 'true' : 'false',
    text: parcels ? '필지 빼기' : '부지 편집',
    title: parcels ? '확보하지 못한 필지를 눌러 빠진 필지로 표시합니다. 다시 누르면 되살아납니다' : '부지 경계의 꼭짓점을 끌어 옮기거나 추가·삭제합니다',
  });
  edit.addEventListener('click', () => {
    ui.mapMode = ui.mapMode === editMode ? 'select' : editMode;
    map.setMode(ui.mapMode);
    renderTools();
  });
  const zoom = (label, title, fn) => h('button', { type: 'button', class: 'chip sq', title, 'aria-label': title, text: label, onClick: fn });
  put(
    el.tools,
    h('div', { class: 'tool-group layers', role: 'group', 'aria-label': '표시' }, h('span', { class: 'tool-l', text: '표시' }), chips),
    h(
      'div',
      { class: 'tool-group' },
      edit,
      h(
        'div',
        { class: 'tool-zoom', role: 'group', 'aria-label': '확대 · 축소' },
        zoom('−', '축소', () => ((map.userMoved = true), map.zoomBy(1 / 1.4))),
        zoom('+', '확대', () => ((map.userMoved = true), map.zoomBy(1.4))),
        zoom('맞춤', '부지 전체 보기', () => ((map.userMoved = false), map.fit())),
      ),
    ),
    ui.mapMode === 'site'
      ? h(
          'p',
          { class: 'tool-hint' },
          h('button', { type: 'button', class: 'btn small', id: 'hole-add', text: '제외 구역 추가', onClick: addHole }),
          ' 네모(꼭짓점)를 끌어 옮기고, 변 가운데 동그라미를 끌면 꼭짓점이 추가됩니다. 제외 구역은 안쪽을 끌어 옮깁니다. 꼭짓점이나 제외 구역 위에서 Delete 키를 누르면 지워집니다.',
        )
      : ui.mapMode === 'parcel'
        ? h('p', { class: 'tool-hint' }, '필지를 누르면 빠진 필지가 되고, 다시 누르면 되살아납니다. 빠진 만큼 발전소는 북쪽 끝의 다음 자리로 옮겨 놓입니다. 모든 배선안에 함께 적용됩니다.')
        : null,
  );
  if (ui.onMapMode) ui.onMapMode();
}

function renderInspect() {
  const sel = state.sel;
  const r = result;
  el.foot.classList.toggle('sel', !!(sel && r));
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

/** 배선도 아래의 기호 범례. 선(DC 스트링 · 집전 · 내부망)과 기기는 위의 표시 단추가 범례를 겸한다 */
function renderLegend() {
  const r = result;
  if (!r) return;
  const key = (cls, label, color) => h('span', { class: 'lg' }, h('i', { class: cls, style: color ? { background: `var(${color})` } : null }), label);
  put(
    el.legend,
    key('mk st', '수배전반'),
    key('mk ss', '변전소(연계점)'),
    // 필지로 나눈 배치: 필지 사이 틈의 종류와 빠진 필지
    r.site.parcels ? [key('mk band', `둑 ${num(r.site.parcel.bund, 1)} m`, '--map-bund'), key('mk band', `농로 ${num(r.site.parcel.road, 1)} m`, '--map-farm'), key('mk band', `배수로 ${num(r.site.parcel.drain, 1)} m`, '--map-drain'), r.site.skipped.length ? key('mk gone', `빠진 필지 ${num(r.site.skipped.length)}`) : null] : null,
  );
}

/** 배선도를 CAD 로 넘기기 위한 DXF 내보내기 */
function renderMapExport() {
  const status = h('span', { class: 'status', role: 'status' });
  const name = () => `${(active().params.name || 'pv-cable').replace(/[\\/:*?"<>|]/g, '_')}.dxf`;
  const out = [];
  if (STANDALONE) {
    const save = h('button', { type: 'button', class: 'btn small quiet', id: 'dxf-save', text: 'DXF 저장', title: '구조물·DC 스트링까지 넣은 CAD 파일(DXF, 단위 m)을 저장합니다' });
    save.addEventListener('click', () => {
      download(name(), toDxf(result, true), 'application/dxf');
      status.textContent = '구조물·DC 스트링까지 포함한 DXF 를 저장했습니다 (단위 m).';
    });
    out.push(save);
  }
  const copy = h('button', { type: 'button', class: 'btn small quiet', id: 'dxf-copy', text: 'DXF 복사 (경로만)', title: '부지·도로·집전·내부망·기기 위치를 CAD 용 DXF 텍스트로 복사합니다' });
  copy.addEventListener('click', async () => {
    const text = toDxf(result, false);
    status.textContent = (await copyText(text)) ? '부지·도로·집전·내부망·기기 위치를 DXF 텍스트로 복사했습니다. 메모장에 붙여 .dxf 로 저장하면 CAD 에서 열립니다.' : '복사하지 못했습니다. 브라우저가 클립보드 쓰기를 막고 있습니다.';
  });
  out.push(copy);
  put(el.mapExport, status, out);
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
  get optBusy() {
    return ui.optBusy;
  },
  get optStatus() {
    return ui.optStatus;
  },
  get optResult() {
    return ui.optResult;
  },
  get optSens() {
    return ui.optSens;
  },
  get optPick() {
    return ui.optPick;
  },
  baseParams: () => active().params,
  setOpt(patch, quiet) {
    Object.assign(state.opt, patch);
    if (!quiet) renderTab();
    persist();
  },
  runOptimize: doOptimize,
  stopOptimize() {
    ui.optStop = true;
  },
  pickRun(i) {
    ui.optPick = i;
    renderTab();
    const card = document.getElementById('opt-best');
    if (card) card.scrollIntoView({ block: 'nearest' });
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
  } else if (tab === 'optimize') renderOptimize(el.panel, panelUi);
  else if (tab === 'sweep') renderSweep(el.panel, panelUi);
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

const parseValues = (text) => parseNumberList(text, 24);

async function doOptimize() {
  if (ui.optBusy) return;
  const o = state.opt;
  const base = clone(active().params);
  const selection = {};
  const stations = parseNumberList(o.stations, 40).map((v) => Math.round(v));
  if (stations.length) selection.stations = Array.from(new Set(stations));
  for (const [id, vals] of Object.entries(o.sel)) {
    let list = vals || [];
    if (id === 'placement' && base.inverter.type === 'central') list = list.filter((v) => v !== 'station');
    if (list.length) selection[id] = list;
  }
  if (!Object.keys(selection).length) {
    ui.optStatus = '바꿔 볼 선택지를 하나 이상 고르세요.';
    renderTab();
    return;
  }
  ui.optBusy = true;
  ui.optStop = false;
  ui.optStatus = '계산을 시작합니다…';
  renderTab();
  const tick = () => new Promise((res) => setTimeout(res, 0));
  await tick();
  const t0 = performance.now();
  let last = t0;
  try {
    const res = await optimizeDesign(base, selection, { objective: o.objective, maxStationMva: o.maxMva }, cache, async (done, total) => {
      if (ui.optStop) return false;
      const now = performance.now();
      if (now - last > 70) {
        last = now;
        const el2 = document.getElementById('opt-status');
        if (el2) el2.textContent = `${done} / ${total} 조합 계산 중…`;
        await tick();
      }
      return true;
    });
    ui.optResult = res;
    // 단가 가정이 바뀌면 1위가 뒤집히는 지점
    ui.optSens = sensitivity(res, normalizeParams(base).econ);
    ui.optPick = null;
    ui.optStatus = `${res.runs.length}개 조합을 ${((performance.now() - t0) / 1000).toFixed(1)}초에 계산 · 기준: ${base.name}${res.stopped ? ' · 중간에 멈춤' : ''}`;
  } catch (err) {
    ui.optStatus = `최적화를 하지 못했습니다: ${err && err.message ? err.message : err}`;
  }
  ui.optBusy = false;
  if (state.tab === 'optimize') renderTab();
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
    const res = await runSweep(base, { path: axis.path, apply: axis.apply, values }, useSeries ? { path: series.path, apply: series.apply, values: series.values } : null, cache, async (done) => {
      const s = document.getElementById('sweep-status');
      if (s) s.textContent = `${done} / ${total}`;
      await tick();
    });
    ui.sweepResult = {
      ...res,
      axisId: axis.id,
      seriesId: series.id,
      currentX: axis.current ? axis.current(base) : getPath(base, axis.path.split('|')[0]),
      currentS: useSeries ? (series.current ? series.current(base) : getPath(base, series.path.split('|')[0])) : null,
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
  const coords = h('textarea', { id: 'f-site-coords', rows: '6', spellcheck: 'false', 'aria-label': '부지 경계 좌표', placeholder: '한 줄에 x, y (m)\n또는 위도, 경도\n또는 KML · GeoJSON 내용을 붙여넣기' });
  const fileIn = h('input', { type: 'file', id: 'f-site-file', accept: '.kml,.json,.geojson,.txt,.csv', 'aria-label': '부지 경계 파일 열기' });
  const msg = h('p', { class: 'f-msg', role: 'status' });
  const applyBtn = h('button', { type: 'button', class: 'btn small', text: '적용' });
  const fitBtn = h('button', { type: 'button', class: 'btn small', text: '목표 용량에 맞게 크기 조절' });
  const box = h('details', { class: 'coords', id: 'site-coords-box' }, h('summary', { text: '경계 좌표 · KML · GeoJSON 불러오기' }), coords, h('div', { class: 'row' }, applyBtn, fitBtn), h('label', { class: 'file', for: 'f-site-file' }, 'KML · GeoJSON · 좌표 파일', fileIn), msg);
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
    else if (SITE_PRESETS[sel.value]) setSite({ mode: 'polygon', preset: sel.value, polygon: clone(SITE_PRESETS[sel.value].polygon), holes: [] });
    else {
      setSite({ mode: 'polygon', preset: 'custom', polygon: result ? result.site.poly.map((q) => [Math.round(q[0]), Math.round(q[1])]) : clone(SITE_PRESETS.lshape.polygon) });
      box.open = true;
    }
  });
  const applyText = (text) => {
    try {
      const { poly, holes, info } = parseBoundary(text);
      setSite({ mode: 'polygon', preset: 'custom', polygon: poly, holes });
      msg.textContent = `불러왔습니다: ${info}`;
    } catch (err) {
      msg.textContent = err.message;
    }
  };
  applyBtn.addEventListener('click', () => applyText(coords.value));
  fileIn.addEventListener('change', () => {
    const f = fileIn.files && fileIn.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => applyText(String(reader.result));
    reader.onerror = () => {
      msg.textContent = '파일을 읽지 못했습니다.';
    };
    reader.readAsText(f);
    fileIn.value = '';
  });
  fitBtn.addEventListener('click', () => {
    const p = active().params;
    let poly = (p.site.polygon || result.site.poly).map((q) => [q[0], q[1]]);
    let holes = (p.site.holes || []).map((hole) => hole.map((q) => [q[0], q[1]]));
    for (let k = 0; k < 4; k++) {
      const trial = clone(p);
      Object.assign(trial.site, { mode: 'polygon', polygon: poly, holes, capToTarget: false });
      const r = evaluate(trial, cache);
      const ratio = (r.totals.targetKwp * 1.03) / Math.max(1, r.totals.fitKwp);
      if (Math.abs(ratio - 1) < 0.012) break;
      const f = Math.sqrt(ratio);
      poly = poly.map(([x, y]) => [x * f, y * f]);
      holes = holes.map((hole) => hole.map(([x, y]) => [x * f, y * f]));
    }
    const minX = Math.min(...poly.map((q) => q[0]));
    const minY = Math.min(...poly.map((q) => q[1]));
    const shift = (ring) => ring.map(([x, y]) => [Math.round(x - minX), Math.round(y - minY)]);
    setSite({ mode: 'polygon', preset: 'custom', polygon: shift(poly), holes: holes.map(shift) });
    msg.textContent = '목표 용량이 조금 남게 들어가도록 부지 크기를 맞췄습니다.';
  });

  return {
    el: h('div', { class: 'f-custom' }, h('label', { class: 'f f-wide', for: 'f-site-shape' }, h('span', { class: 'f-l', text: '부지 형상' }), h('span', { class: 'f-c' }, sel)), box, hint),
    sync() {
      const p = active().params;
      const poly = p.site.mode === 'polygon';
      sel.value = !poly ? 'auto' : SITE_PRESETS[p.site.preset] ? p.site.preset : 'custom';
      box.hidden = !poly;
      hint.hidden = parcelMode(p);
      if (poly && document.activeElement !== coords && p.site.polygon) coords.value = p.site.polygon.map((q) => `${Math.round(q[0] * 10) / 10}, ${Math.round(q[1] * 10) / 10}`).join('\n');
      if (poly && result && result.totals.fitKwp) {
        fitBtn.title = `지금 부지에는 최대 ${num(result.totals.fitKwp / 1000, 1)} MWp 가 들어갑니다`;
      }
    },
  };
}

/** 배선도 가운데에 네모난 제외 구역을 하나 만든다(만든 뒤 끌어서 모양과 위치를 고친다). */
function addHole() {
  if (!result) return;
  const p = active().params;
  const bb = result.site.bbox;
  const [cx, cy] = map.world(map.canvas.clientWidth / 2, map.canvas.clientHeight / 2);
  const w = Math.max(30, (bb.maxX - bb.minX) * 0.08);
  const hgt = Math.max(30, (bb.maxY - bb.minY) * 0.1);
  const x = Math.min(bb.maxX - w - 10, Math.max(bb.minX + 10, cx - w / 2));
  const y = Math.min(bb.maxY - hgt - 10, Math.max(bb.minY + 10, cy - hgt / 2));
  const hole = [
    [Math.round(x), Math.round(y)],
    [Math.round(x + w), Math.round(y)],
    [Math.round(x + w), Math.round(y + hgt)],
    [Math.round(x), Math.round(y + hgt)],
  ];
  Object.assign(p.site, {
    mode: 'polygon',
    preset: p.site.mode === 'polygon' ? p.site.preset : 'custom',
    polygon: p.site.mode === 'polygon' && p.site.polygon ? p.site.polygon : result.site.poly.map((q) => [Math.round(q[0]), Math.round(q[1])]),
    holes: (p.site.mode === 'polygon' ? p.site.holes || [] : []).concat([hole]),
  });
  p.station.overrides = {};
  recompute();
}

function siteHolesControl() {
  const text = h('span');
  const addBtn = h('button', { type: 'button', class: 'btn small', text: '제외 구역 추가' });
  const clearBtn = h('button', { type: 'button', class: 'btn small', text: '모두 지우기' });
  addBtn.addEventListener('click', () => {
    addHole();
    if (ui.mapMode !== 'site') {
      ui.mapMode = 'site';
      map.setMode('site');
      renderTools();
    }
  });
  clearBtn.addEventListener('click', () => {
    active().params.site.holes = [];
    recompute();
  });
  const wrap = h('div', { class: 'f-readout hole-row' }, text, addBtn, clearBtn);
  return {
    el: wrap,
    sync() {
      const p = active().params;
      wrap.hidden = parcelMode(p); // 필지로 나눈 배치에서는 제외 구역 대신 필지를 뺀다
      const holes = p.site.mode === 'polygon' ? p.site.holes || [] : [];
      const area = result && result.site.holes ? result.site.holes.reduce((sum, hole) => sum + Math.abs(ringArea(hole)), 0) / 1e4 : 0;
      text.textContent = holes.length ? `제외 구역 ${holes.length}곳 · ${num(area, 2)} ha (저수지·철탑·건물 등)` : '저수지·철탑·건물처럼 비워 둘 곳이 있으면';
      clearBtn.hidden = holes.length === 0;
    },
  };
}

/** 빠진 필지: 몇 곳인지 보여 주고, 배선도에서 고르는 방식으로 켜거나 모두 되살린다 */
function parcelSkipControl() {
  const text = h('span');
  const pickBtn = h('button', { type: 'button', class: 'btn small', id: 'parcel-pick', text: '배선도에서 고르기' });
  const clearBtn = h('button', { type: 'button', class: 'btn small', id: 'parcel-clear', text: '모두 되살리기' });
  pickBtn.addEventListener('click', () => {
    ui.mapMode = ui.mapMode === 'parcel' ? 'select' : 'parcel';
    map.setMode(ui.mapMode);
    renderTools();
  });
  clearBtn.addEventListener('click', () => toggleParcel(null));
  const wrap = h('div', { class: 'f-readout hole-row' }, text, pickBtn, clearBtn);
  // 배선도 도구막대에서 켜고 꺼도 단추 글자가 따라가게 한다
  ui.onMapMode = () => {
    pickBtn.textContent = ui.mapMode === 'parcel' ? '고르기 끝' : '배선도에서 고르기';
  };
  return {
    el: wrap,
    sync() {
      const on = parcelMode(active().params);
      wrap.hidden = !on;
      if (!on) return;
      const n = result && result.site.parcels ? result.site.skipped.length : 0;
      text.textContent = n ? `빠진 필지 ${num(n)}곳 (확보하지 못한 땅)` : '중간에 빠진 필지가 있으면';
      ui.onMapMode();
      clearBtn.hidden = n === 0;
    },
  };
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const q = ring[(i + 1) % ring.length];
    a += ring[i][0] * q[1] - q[0] * ring[i][1];
  }
  return a / 2;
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

/**
 * 지금 시나리오에서 내부망 전압만 바꾼 안을 뒤에서 계산해, 무엇이 얼마나 달라지는지 보여 준다.
 * 22.9kV 와 33kV 의 득실은 케이블·손실 절감과 설비 할증의 차이이므로, 손익분기 할증도 함께 적는다.
 */
function mvVoltageControl() {
  const box = h('div', { class: 'f-cmp', id: 'mv-volt-note', role: 'status' });
  let timer = 0;
  let alt = null; // { key, summary }
  const eokSigned = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${num(Math.abs(eok(v)), 1)}`;
  const paint = () => {
    const sc = active();
    const cur = summaries.get(sc.id);
    if (!alt || !cur || !cur.summary || alt.key !== cur.key) return;
    const a = cur.summary; // 지금 전압
    const b = alt.summary; // 다른 전압
    const s33 = mvClassOf(a.mvKv).id === '33' ? a : b;
    const s22 = s33 === a ? b : a;
    const e = sc.params.econ;
    const row = (label, x, y, unit = '억원') => {
      const d = y - x;
      return h('li', null, h('span', { class: 'k', text: label }), h('span', { class: 'v', text: unit === '억원' ? `${num(eok(x), 1)} → ${num(eok(y), 1)} 억원` : `${num(x)} → ${num(y)} ${unit}` }), unit === '억원' ? h('span', { class: `d${Math.abs(eok(d)) < 0.05 ? '' : d < 0 ? ' dn' : ' up'}`, text: eokSigned(d) }) : h('span', { class: 'd' }));
    };
    const dTotal = b.costTotal - a.costTotal;
    const rows = [row('내부망 케이블', a.costMv, b.costMv)];
    if (e.install.include || e.includeTrench) rows.push(row('포설·단말·트렌치', a.costInstall + a.costTrench, b.costInstall + b.costTrench));
    if (e.includeStation) rows.push(row('수배전반 설비', a.costStation, b.costStation));
    if (e.includeLoss) rows.push(row('손실 현재가치', a.costLossInc, b.costLossInc));
    rows.push(row('피더', a.nFeeders, b.nFeeders, '회선'));
    let even = null;
    if (e.includeStation) {
      // 할증을 뺀 33kV 안이 22.9kV 안보다 싼 만큼이 33kV 설비에 더 쓸 수 있는 돈이다
      const base33 = s33.costStation - s33.costStationPremium;
      const room = s22.costTotal - (s33.costTotal - s33.costStationPremium);
      const pct = base33 > 0 ? (room / base33) * 100 : NaN;
      const per = room / Math.max(1, s33.nStations);
      if (Number.isFinite(pct)) even = pct > 0 ? `33kV 설비 할증이 ${num(pct, 1)}% 아래면(수배전반 1대당 약 ${num(Math.round(per / 1e5) * 10)}만원 이하) 33kV 가 유리합니다. 지금 가정은 ${num(e.equip33Pct, 1)}%.` : '설비 할증이 없어도 22.9kV 가 유리합니다.';
    }
    put(
      box,
      h('p', { class: 'f-cmp-h' }, h('strong', { text: `${mvName(b.mvKv)} 로 바꾸면 ` }), `총비용 ${num(eok(b.costTotal), 1)} 억원 `, h('span', { class: `d${Math.abs(eok(dTotal)) < 0.05 ? '' : dTotal < 0 ? ' dn' : ' up'}`, text: `(${eokSigned(dTotal)})` })),
      h('ul', null, rows),
      even ? h('p', { class: 'f-cmp-n', text: even }) : null,
      b.errors ? h('p', { class: 'f-cmp-n', text: `${mvName(b.mvKv)} 안에는 굵기를 정하지 못한 회로가 있습니다.` }) : null,
    );
  };
  return {
    el: box,
    sync() {
      const sc = active();
      const key = JSON.stringify(sc.params);
      if (alt && alt.key === key) return paint();
      clearTimeout(timer);
      if (!box.firstChild) box.textContent = '다른 전압과 비교하는 중…';
      box.classList.add('stale');
      timer = setTimeout(() => {
        const now = active();
        if (JSON.stringify(now.params) !== key) return;
        try {
          const p = clone(now.params);
          setMvVoltage(p, mvClassOf(p.mv.voltageKv).id === '33' ? 22.9 : 33);
          alt = { key, summary: summarize(evaluate(p, cache)) };
          box.classList.remove('stale');
          paint();
        } catch {
          alt = null;
          box.textContent = '';
        }
      }, 260);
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
  if (EMBED) {
    document.documentElement.classList.add('embed');
    host.link = connectHost({
      init(msg) {
        if (!host.started) hostInit(msg);
      },
      design(msg) {
        if (!host.started) return;
        hostTheme(msg);
        if (msg.design) host.design = msg.design;
        if ('prices' in msg) host.prices = msg.prices;
        renderHostNote();
        if (applyHost(false)) recompute();
        else if (form) form.sync(); // 값은 그대로여도 잠글 입력이 달라졌을 수 있다(바깥에서 주던 값을 더는 안 주는 경우)
      },
      // 지금 보고 있지 않은 안의 물량도 달라고 할 수 있다(견적기가 반영해 둔 안을 다시 계산할 때)
      eval(msg) {
        if (!host.started) return;
        const sc = state.scenarios.find((s) => s.id === msg.id) || (msg.name ? state.scenarios.find((s) => s.params.name === msg.name) : null);
        let out = null;
        if (sc) {
          try {
            const hit = summaries.get(sc.id);
            const r = hit && hit.result && hit.key === JSON.stringify(sc.params) ? hit.result : evaluate(sc.params, {});
            out = hostExport(r);
          } catch {
            out = null;
          }
        }
        // ref 는 물은 쪽이 붙인 표시를 그대로 돌려준다(어느 설계 조건 때 물은 것인지 가리는 데 쓴다)
        host.link.post('evaluated', { id: sc ? sc.id : '', ask: String(msg.id || ''), ref: msg.ref === undefined ? null : msg.ref, export: out });
      },
    });
    host.link.post('ready', { catalog: hostCatalog() });
    // 바깥 프로그램이 답하지 않으면(이 파일만 따로 열어 본 경우) 기본 배선안으로 시작한다
    setTimeout(() => {
      if (!host.started) hostInit({});
    }, 3000);
    return;
  }
  load();
  boot();
}

/**
 * 바깥 프로그램이 밝은·어두운 바탕을 정해 주면 따른다(안 주면 운영체제 설정을 따른다).
 * vars 로 색·모서리 같은 CSS 변수(--이름: 값)를 넘겨 주면 그대로 써서 바깥 화면과 같은 차림이 된다
 */
function hostTheme(msg) {
  const root = document.documentElement;
  if (msg && (msg.theme === 'light' || msg.theme === 'dark')) root.dataset.theme = msg.theme;
  if (!msg || !('vars' in msg)) return;
  const next = {};
  const vars = msg.vars && typeof msg.vars === 'object' ? msg.vars : {};
  for (const [name, value] of Object.entries(vars)) {
    // 이름은 이 화면이 쓰는 변수 꼴만, 값은 색·길이·글꼴 이름에 쓰이는 글자만 받는다
    if (/^--[a-z][a-z0-9-]{0,30}$/.test(name) && typeof value === 'string' && value.length <= 120 && /^[#%(),.'"\w\s가-힣-]+$/.test(value)) next[name] = value.trim();
  }
  for (const name of Object.keys(host.vars || {})) if (!(name in next)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(next)) root.style.setProperty(name, value);
  host.vars = next;
}

/** 내장 모드: 바깥 프로그램이 준 저장 상태·설계 조건·단가표로 시작한다 */
function hostInit(msg) {
  host.started = true;
  hostTheme(msg);
  host.design = msg.design || null;
  host.prices = 'prices' in msg ? msg.prices : undefined;
  try {
    if (msg.state) restore(msg.state, true);
  } catch {
    state.scenarios = [];
  }
  const fresh = !state.scenarios.length;
  load();
  applyHost(fresh);
  boot();
  renderHostNote();
}

function boot() {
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
    editSite(poly, holes, done) {
      const p = active().params;
      Object.assign(p.site, { mode: 'polygon', preset: 'custom', polygon: poly, holes });
      p.station.overrides = {};
      if (done || (result && result.ms < 90)) recompute();
    },
    toggleParcel,
    detail() {
      if (el.tools.firstChild) renderTools();
    },
  });
  map.setLayers(state.layers);
  form = buildForm(el.params, SECTIONS, {
    params: () => active().params,
    result: () => result,
    set: setParam,
    custom: { siteShape: siteShapeControl, siteHoles: siteHolesControl, parcelSkip: parcelSkipControl, stationOverrides: stationOverridesControl, mvVoltageNote: mvVoltageControl },
    locked: lockedHint,
    isOpen: (id) => !!state.open[id],
    setOpen: (id, open) => {
      state.open[id] = open;
      persist();
    },
  });
  renderTools();
  renderTabs();
  renderData();
  renderMapExport();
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
window.__pvOpt = () => ui.optResult;
window.__pvDxf = (full) => toDxf(result, full);
window.__pv = {
  state,
  host,
  get map() {
    return map;
  },
  get result() {
    return result;
  },
};
