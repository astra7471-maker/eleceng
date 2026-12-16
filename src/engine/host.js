// 다른 프로그램(PV 원가견적기) 안에 들어가 쓰일 때 주고받는 것.
//  - 받는 것: 견적기가 정하는 설계 조건(용량·모듈·인버터)과 견적기의 케이블 단가표
//  - 주는 것: 계산 결과를 견적 항목으로 옮기기 좋게 정리한 물량 요약
// 화면이나 통신 방식과는 무관한 순수 함수만 둔다.

import { cheapestCount, isApart, withinLimits } from './apart.js';
import { CABLE_CATEGORIES, CABLE_FAMILIES, familyOf, mvName } from './cables.js';
import { DEFAULT_PARAMS, clone } from './defaults.js';
import { hasDrawing } from './drawing.js';
import { evaluate } from './evaluate.js';
import { tableDims } from './layout.js';

/** 견적기가 정하는 값이라, 내장 화면에서는 고치지 못하게 잠그는 설계 변수 */
export const HOST_DESIGN_PATHS = [
  'layout.dcMWp',
  'module.watt',
  'module.length',
  'module.width',
  'table.modulesPerString',
  'table.stringsPerTable',
  'inverter.type',
  'inverter.ratedKw',
  'inverter.dcAcRatio',
  'inverter.combinerStrings',
];

/** 견적기가 지면피복률(GCR)을 줄 때 그 값에서 정해지는 변수 */
export const HOST_GCR_PATHS = ['layout.rowPitch'];

/** 견적기가 모듈 경사각을 줄 때 그 값을 따르는 변수 */
export const HOST_TILT_PATHS = ['layout.tilt'];

/** 견적기가 단지를 단위 발전소로 나눴을 때 그 값에서 정해지는 변수(수배전반 수 = 발전소 수, 수배전반마다 같은 기기 수) */
export const HOST_PLANT_PATHS = ['station.count', 'station.balanceTol'];

/** 견적기가 도면에서 읽은 배치를 줄 때 쓰이지 않게 되는 변수(구조물의 자리와 크기가 도면에서 정해진다) */
export const HOST_DRAWING_PATHS = ['site.aspect', 'site.capToTarget', 'layout.rowPitch', 'layout.tablesPerBand', 'layout.rowsPerBlock', 'layout.tableGap', 'table.stringsPerTable', 'table.tiers', 'table.orientation'];

/** 견적기가 케이블 여장률을 줄 때 그 값을 따르는 변수 */
export const HOST_SLACK_PATHS = ['cables.slack'];

/**
 * 견적기가 고른 모듈·인버터의 전기 사양을 줄 때 그 값을 따르는 변수: [견적기가 주는 이름, 시나리오 변수, 받는 범위].
 * 범위는 normalizeParams 가 자르는 범위와 같다(범위 밖이면 받지 않고, 이 프로그램의 값을 그대로 쓴다).
 */
const HOST_ELEC = [
  ['moduleVmp', 'module.vmp', 5, 100],
  ['moduleImp', 'module.imp', 1, 40],
  ['moduleIsc', 'module.isc', 1, 45],
  ['inverterMaxKva', 'inverter.maxKva', 50, 11000],
  ['inverterAcV', 'inverter.acVoltage', 200, 1000],
];

/** 견적기 단가표를 쓸 때 함께 견적기 값을 따르는 변수(금속 단가) */
export const HOST_PRICE_PATHS = ['econ.cuPrice', 'econ.alPrice'];

const pos = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** 견적기가 준 지면피복률이 쓸 수 있는 값인지 */
export function hostGcr(hd) {
  const g = hd ? Number(hd.gcr) : NaN;
  return Number.isFinite(g) && g >= 0.05 && g <= 0.95 ? g : null;
}

/** 견적기가 단지를 단위 발전소로 나눴으면 그 발전소 수(아니면 0) */
export function hostPlants(hd) {
  const n = hd ? Number(hd.plants) : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.min(400, Math.round(n)) : 0;
}

/** 견적기가 준 케이블 여장률(경로 길이에 곱하는 값, 1.00~1.50). 없거나 이상하면 null */
export function hostSlack(hd) {
  if (!hd || hd.slack === undefined || hd.slack === null || hd.slack === '') return null;
  const v = Number(hd.slack);
  return Number.isFinite(v) && v >= 1 && v <= 1.5 ? Math.round(v * 1000) / 1000 : null;
}

/** 견적기가 준 모듈 경사각이 쓸 수 있는 값인지(0~60°) */
export function hostTilt(hd) {
  if (!hd || hd.tilt === undefined || hd.tilt === null || hd.tilt === '') return null;
  const t = Number(hd.tilt);
  return Number.isFinite(t) && t >= 0 && t <= 60 ? t : null;
}

/**
 * 견적기가 준 모듈·인버터 전기 사양 가운데 쓸 수 있는 것을 { 시나리오 변수: 값 } 으로 돌려준다(준 것만 따르고 잠근다).
 *   moduleVmp·moduleImp·moduleIsc: 모듈의 최대출력 전압·전류와 단락 전류(스트링 케이블의 전류·전압강하에 쓴다).
 *   출력 = Vmp × Imp 이므로 Vmp 와 Imp 가운데 하나만 주면 나머지를 모듈 출력에서 정하고, Isc 를 안 주면 Imp 에 비례해 잡는다.
 *   inverterMaxKva·inverterAcV: 스트링 인버터의 최대 피상전력과 교류 출력 전압(저압 케이블 전류에 쓴다).
 *   센트럴 인버터는 집전이 직류라 쓰이지 않으므로 받지 않고, 최대 피상전력이 정격보다 작으면 잘못 적은 값으로 보고 받지 않는다.
 */
export function hostElec(hd) {
  const out = {};
  if (!hd || typeof hd !== 'object') return out;
  for (const [key, path, lo, hi] of HOST_ELEC) {
    if (hd[key] === undefined || hd[key] === null || hd[key] === '') continue;
    const v = Number(hd[key]);
    if (!(Number.isFinite(v) && v >= lo && v <= hi)) continue;
    if (path.startsWith('inverter.')) {
      if (hd.inverterType === 'central') continue;
      const kw = pos(hd.inverterKw);
      if (path === 'inverter.maxKva' && kw && v < kw) continue;
    }
    out[path] = v;
  }
  const w = pos(hd.moduleW);
  const derive = (path, v) => {
    const [, , lo, hi] = HOST_ELEC.find((q) => q[1] === path);
    const x = Math.round(v * 100) / 100;
    if (!(path in out) && x >= lo && x <= hi) out[path] = x;
  };
  if (w && 'module.vmp' in out) derive('module.imp', w / out['module.vmp']);
  if (w && 'module.imp' in out) derive('module.vmp', w / out['module.imp']);
  if ('module.imp' in out) derive('module.isc', (out['module.imp'] * DEFAULT_PARAMS.module.isc) / DEFAULT_PARAMS.module.imp);
  return out;
}

/**
 * 견적기가 주던 전기 사양을 더는 주지 않으면 어림값으로 되돌린다(시나리오를 직접 고친다). applyHostDesign 바로 앞에서 부른다.
 * 되돌리지 않으면 마지막에 받은 값이 남아 '비워 두면 어림'이 되지 않는다. 받던 적이 없는 값은 시나리오에 넣어 둔 그대로 둔다.
 * @param was 앞서 받은 설계 조건
 * @param now 새로 받은 설계 조건
 * @returns {boolean} 바뀐 값이 있는지
 */
export function releaseHostElec(p, was, now) {
  const before = hostElec(was);
  const after = hostElec(now);
  const M = DEFAULT_PARAMS.module;
  const V = DEFAULT_PARAMS.inverter;
  // 지금 출력·정격 기준으로 어림한다. 출력·정격도 함께 바뀌면 이어지는 applyHostDesign 이 새 값에 비례시키며 반올림하므로 여기서는 끝수를 남긴다
  const w = pos(now && now.moduleW);
  const kw = pos(now && now.inverterKw);
  const amp = (x) => (w && w !== p.module.watt ? x : Math.round(x * 100) / 100);
  const kva = (x) => (kw && kw !== p.inverter.ratedKw ? x : Math.round(x));
  const auto = {
    'module.vmp': M.vmp,
    'module.imp': amp((M.imp * p.module.watt) / M.watt),
    'module.isc': amp((M.isc * p.module.watt) / M.watt),
    'inverter.maxKva': kva((V.maxKva * p.inverter.ratedKw) / V.ratedKw),
    'inverter.acVoltage': V.acVoltage,
  };
  let hit = false;
  for (const path of Object.keys(before)) {
    if (path in after) continue;
    const [group, key] = path.split('.');
    if (p[group][key] === auto[path]) continue;
    p[group][key] = auto[path];
    hit = true;
  }
  return hit;
}

/**
 * 지면피복률(모듈 면적 ÷ 어레이가 차지하는 땅)에 맞는 행 간격.
 * 견적기는 부지면적을 '모듈 면적 ÷ GCR'로 잡으므로, 같은 땅에 깔리도록 행 간격 = 경사 방향 모듈 길이 ÷ GCR 로 둔다.
 */
export function pitchForGcr(p, gcr) {
  const slant = tableDims(p).slant;
  if (!(slant > 0) || !(gcr > 0)) return null;
  return Math.min(40, Math.max(2, Math.round((slant / gcr) * 100) / 100));
}

/** 견적기의 스테이션 용량에서 잡는 수배전반 수(용량을 주지 않았으면 0) */
function seedCount(p, hd) {
  const mva = pos(hd.stationMva);
  if (!mva) return 0;
  const acKw = (p.layout.dcMWp * 1000) / (p.inverter.dcAcRatio || 1);
  return Math.max(1, Math.ceil(acKw / (mva * 1000) - 1e-9));
}

/**
 * 견적기의 설계 조건을 시나리오에 반영한다(시나리오를 직접 고친다).
 * @param p 시나리오 파라미터
 * @param hd {{ dcMWp, moduleW, moduleL, moduleWd, modulesPerString, modulesPerTable,
 *              inverterType:'string'|'central', inverterKw, dcAcRatio, combinerStrings, stationMva,
 *              gcr, inverters, tilt, plants, slack,
 *              moduleVmp, moduleImp, moduleIsc, inverterMaxKva, inverterAcV }}
 *   gcr: 지면피복률(주면 행 간격이 여기서 정해진다) · inverters: 스트링 인버터 대수(주면 그 대수로 묶는다)
 *   tilt: 모듈 경사각(주면 구조물의 투영 폭이 그 각도로 정해진다. 행 간격은 gcr 이 정한다)
 *   plants: 단위 발전소 수(1 이상이면 수배전반 수가 그 수로 정해지고 수배전반마다 기기 수가 같아진다. 0 이면 한 발전소)
 *   slack: 케이블 여장률(경로 길이에 곱하는 값. 주면 모든 케이블 구분에 그 값을 쓴다)
 *   moduleVmp·moduleImp·moduleIsc·inverterMaxKva·inverterAcV: 고른 모듈·인버터의 전기 사양(주면 어림값 대신 그 값을 쓴다 → hostElec)
 *   drawing: 도면에서 읽은 배치의 이름표(주면 구조물을 그 도면 자리 그대로 놓는다. '' 이면 도면 없이)
 * @param opts {{ seedStations?: boolean }} 수배전반 수를 견적기의 스테이션 용량에서 새로 잡을지(처음 만들 때만)
 * @returns 계산 결과에 영향을 주는 값이 바뀌었는지
 */
export function applyHostDesign(p, hd, opts = {}) {
  if (!hd || typeof hd !== 'object') return false;
  const snap = () => JSON.stringify([p.layout.dcMWp, p.layout.rowPitch, p.layout.tilt, p.module, p.table, p.inverter, p.station.plants, p.station.plants > 0 ? p.station.count : 0, p.site.mode === 'drawing' ? p.site.drawing : '']);
  const before = snap();

  // 도면에서 읽은 배치: 이름표를 주면 그 배치로, 빈 값을 주면 도면 없이 계산한다(배치 자료는 registerDrawing 으로 먼저 넣어 둔다)
  const drawingOf = () => (p.site.mode === 'drawing' ? p.site.drawing : '');
  const drawWas = drawingOf();
  const dcWas = p.layout.dcMWp;
  const typeWas = p.inverter.type;
  const countWas = p.inverter.count;
  if (hd.drawing !== undefined) {
    if (typeof hd.drawing === 'string' && hasDrawing(hd.drawing)) {
      if (p.site.mode !== 'drawing') p.site.back = p.site.mode === 'polygon' ? 'polygon' : '';
      p.site.mode = 'drawing';
      p.site.drawing = hd.drawing;
    } else if (p.site.mode === 'drawing') {
      // 도면을 쓰기 전에 직접 그린 부지가 있었으면 그 부지로, 아니면 자동 직사각형으로 돌아간다
      const own = p.site.back === 'polygon' && Array.isArray(p.site.polygon) && p.site.polygon.length >= 3;
      p.site.mode = own ? 'polygon' : 'auto';
      p.site.drawing = '';
      p.site.back = '';
    }
  }

  const dc = pos(hd.dcMWp);
  if (dc) p.layout.dcMWp = dc;

  const w = pos(hd.moduleW);
  if (w && w !== p.module.watt) {
    // 출력이 다른 모듈이면 전류가 출력에 비례한다고 보고 맞춘다(전압은 그대로 둔다)
    const k = w / p.module.watt;
    p.module.imp = Math.round(p.module.imp * k * 100) / 100;
    p.module.isc = Math.round(p.module.isc * k * 100) / 100;
    p.module.watt = w;
  }
  const len = pos(hd.moduleL);
  if (len) p.module.length = len;
  const wid = pos(hd.moduleWd);
  if (wid) p.module.width = wid;

  const perString = pos(hd.modulesPerString);
  if (perString) p.table.modulesPerString = Math.round(perString);
  const perTable = pos(hd.modulesPerTable);
  if (perTable && perString) {
    // 테이블당 모듈 수가 스트링의 정수배일 때만 테이블당 스트링 수로 옮긴다
    const n = perTable / Math.round(perString);
    if (n >= 1 && Math.abs(n - Math.round(n)) < 1e-6) p.table.stringsPerTable = Math.round(n);
  }

  if (hd.inverterType === 'string' || hd.inverterType === 'central') p.inverter.type = hd.inverterType;
  const kw = pos(hd.inverterKw);
  if (kw && kw !== p.inverter.ratedKw) {
    // 최대 출력(kVA)은 정격과의 비율을 유지한다
    const ratio = p.inverter.ratedKw > 0 && p.inverter.maxKva > 0 ? p.inverter.maxKva / p.inverter.ratedKw : 1.1;
    p.inverter.ratedKw = kw;
    p.inverter.maxKva = Math.round(kw * ratio);
  }
  const ratio = pos(hd.dcAcRatio);
  if (ratio) p.inverter.dcAcRatio = ratio;
  const perCombiner = pos(hd.combinerStrings);
  if (perCombiner) p.inverter.combinerStrings = Math.round(perCombiner);
  if (p.inverter.type === 'central' && p.inverter.placement === 'station') p.inverter.placement = 'roadside';
  // 고른 모듈·인버터의 전기 사양: 준 값은 그대로 쓴다(위에서 출력·정격에 비례해 어림한 값을 덮는다). 안 준 값은 어림한 대로 둔다
  const elec = hostElec({ ...hd, inverterType: p.inverter.type, inverterKw: p.inverter.ratedKw });
  for (const path of Object.keys(elec)) {
    const [group, key] = path.split('.');
    p[group][key] = elec[path];
  }
  // 스트링 인버터 대수: 견적기가 정한 대수 그대로(센트럴이면 접속반 수는 스트링 수에서 정해지므로 쓰지 않는다)
  if (hd.inverters !== undefined) {
    const n = Number(hd.inverters);
    p.inverter.count = p.inverter.type === 'string' && Number.isFinite(n) && n >= 1 ? Math.round(n) : 0;
  }
  const tilt = hostTilt(hd);
  if (tilt !== null) p.layout.tilt = tilt;
  // 행 간격: 견적기의 지면피복률에서(모듈 치수가 정해진 뒤에 계산한다)
  const gcr = hostGcr(hd);
  if (gcr) {
    const pitch = pitchForGcr(p, gcr);
    if (pitch) p.layout.rowPitch = pitch;
  }

  // 단위 발전소로 나눈 단지: 수배전반 수 = 발전소 수. 다시 한 발전소로 돌아가면 수배전반 수를 스테이션 용량에서 새로 잡는다
  let reseed = !!opts.seedStations;
  if (hd.plants !== undefined) {
    const n = hostPlants(hd);
    if (n > 0) {
      if (p.station.plants !== n || p.station.count !== n) p.station.overrides = {};
      p.station.plants = n;
      p.station.count = n;
      p.station.fit = null;
      reseed = false;
    } else if (p.station.plants > 0) {
      p.station.plants = 0;
      p.station.overrides = {};
      reseed = true;
    }
  }

  // 도면을 넣거나 빼면서 용량도 함께 달라졌으면(다른 크기의 단지가 된 것) 수배전반 수를 새 용량에 맞춰 다시 잡는다.
  // 용량이 그대로면 골라 둔 수를 지킨다
  const much = (now, was) => was > 0 && Math.abs(now / was - 1) > 0.1;
  if (drawingOf() !== drawWas && much(p.layout.dcMWp, dcWas) && !(p.station.plants > 0)) reseed = true;

  // 떨어진 구역이 여럿인 도면에 맞춰 잡아 둔 대수(station.fit → fitStations)는 그 도면에서만 맞는다.
  //  - 그 도면을 빼거나 다른 도면으로 바꾸면 잡기 전 대수로 되돌린다(용량도 크게 달라졌으면 위에서 정한 대로 스테이션 용량에서 새로 잡는다)
  //  - 같은 도면이어도 용량이나 기기 수가 크게 달라졌으면 다시 찾게 한다(손으로 고친 대수는 그대로 둔다)
  const fit = p.station.fit;
  if (fit && hd.drawing !== undefined && hd.drawing !== fit.key) {
    p.station.fit = null;
    if (fit.n > 0 && !(p.station.plants > 0)) p.station.count = fit.was || p.station.count;
  } else if (fit && fit.n > 0 && fit.n === p.station.count && (p.inverter.type !== typeWas || much(p.layout.dcMWp, dcWas) || much(p.inverter.count, countWas))) p.station.fit = null;

  const changed = before !== snap();
  if (changed) p.station.overrides = {};

  // 케이블 여장률: 길이만 달라지고 배치는 그대로이므로 손으로 옮긴 수배전반 위치는 지우지 않는다
  let slackChanged = false;
  const slack = hostSlack(hd);
  if (slack !== null && Math.abs(p.cables.slack - slack) > 1e-9) {
    p.cables.slack = slack;
    slackChanged = true;
  }

  if (reseed) p.station.count = seedCount(p, hd) || p.station.count;
  return changed || slackChanged;
}

/**
 * 떨어진 구역이 여럿인 도면 배치에서 수배전반 수를 총비용이 가장 낮은 대수로 잡는다(시나리오를 직접 고친다).
 * 용량만으로 잡은 대수는 그런 도면에서 크게 빗나간다(한 대로 먼 구역까지 저압 케이블을 끌게 된다).
 * 도면마다 한 번만 잡고 station.fit 에 적어 둔다. 그 뒤에 손으로 고친 대수는 건드리지 않는다.
 * @param opts {{ cache?: object, until?: number, from?: number, again?: boolean }}
 *   until: 이 시각(ms)이 지나면 그때까지 찾은 대수를 쓴다 · from: 찾기 시작할 대수(없으면 지금 대수) · again: 이미 잡은 도면이어도 다시 찾는다
 * @returns {number} 새로 잡은 대수. 잡을 일이 없었으면 0
 */
export function fitStations(p, { cache = {}, until = Infinity, from = 0, again = false } = {}) {
  const st = p.station;
  const key = p.site.mode === 'drawing' ? p.site.drawing : '';
  if (!key || st.plants > 0 || (st.fit && st.fit.key === key && !again)) return 0;
  const at = (count) => evaluate({ ...p, station: { ...st, count, overrides: {} } }, cache);
  const first = from || st.count;
  const r = at(first);
  if (!r.devices.length) return 0; // 스트링을 하나도 채우지 못한 배치: 값을 고친 뒤에 잡는다
  if (!isApart(p, r.site.drawing)) {
    st.fit = { key, n: 0, was: 0 }; // 이어진 한 곳이면 대수를 건드리지 않는다
    return 0;
  }
  const run = (n) => {
    const q = n === first ? r : at(n);
    return { total: q.cost.total, ok: withinLimits(q) };
  };
  const { n } = cheapestCount(run, first, { max: Math.min(80, r.devices.length), until });
  const was = st.fit && st.fit.key === key && st.fit.was ? st.fit.was : st.count;
  if (n !== st.count) Object.assign(st, { count: n, overrides: {} });
  st.fit = { key, n, was };
  return n;
}

/**
 * 대수를 총비용으로 잡는 일(fitStations)이 없던 때 저장한 안을 열 때 쓴다. 도면을 쓰는 안인데 수배전반 수가
 * 스테이션 용량에서 잡은 수와 다르면 손으로 고친 것으로 보고, 그 수를 건드리지 않게 적어 둔다.
 */
export function keepStations(p, hd) {
  if (p.site.mode === 'drawing' && !p.station.fit && p.station.count !== seedCount(p, hd || {})) p.station.fit = { key: p.site.drawing, n: 0, was: 0 };
}

/**
 * 견적기의 케이블 단가표를 시나리오에 싣는다. 금속 단가 가정도 단가표의 기준값으로 맞춘다.
 * book 이 비어 있으면 단가표를 떼고 추정식으로 돌아간다(금속 단가는 그대로 둔다).
 * @returns 바뀐 것이 있는지
 */
export function applyHostPrices(p, book) {
  const snap = () => JSON.stringify([p.cables.priceBook, p.econ.cuPrice, p.econ.alPrice]);
  const before = snap();
  const ok = book && typeof book === 'object' && book.items && typeof book.items === 'object' && Object.keys(book.items).length > 0;
  if (!ok) {
    p.cables.priceBook = null;
    return before !== snap();
  }
  const cu0 = Math.round(Number(book.cu0) || 0);
  const al0 = Math.round(Number(book.al0) || 0);
  p.cables.priceBook = { cu0, al0, label: String(book.label || '').slice(0, 80), items: clone(book.items) };
  if (cu0 > 0) p.econ.cuPrice = cu0;
  if (al0 > 0) p.econ.alPrice = al0;
  return before !== snap();
}

/** 견적기가 단가를 매겨 줄 수 있도록 알려 주는 케이블 계열·굵기 목록 */
export function hostCatalog() {
  return Object.values(CABLE_FAMILIES).map((f) => ({
    id: f.id,
    use: f.use.slice(),
    short: f.short,
    material: f.material,
    sizes: f.sizes.map((z) => z.s),
  }));
}

const CLS = { dcString: 'dclv', dcMain: 'dclv', lv: 'aclv', mv: 'acmv' };

/**
 * 계산 결과를 견적 항목으로 옮기기 좋게 정리한다.
 * 케이블 길이는 두 가지로 준다.
 *   conductorM: 단심 케이블(도체 한 가닥) 총 길이
 *   setM:       회로 한 조(DC 는 +/− 2가닥, 교류는 3상 3가닥) 기준 길이. 병렬 포설분이 들어 있다
 */
export function hostExport(r) {
  const p = r.params;
  const t = r.totals;
  const ins = p.econ.install;
  const perM = ins.include ? { dcString: ins.dcPerM, dcMain: ins.lvPerM, lv: ins.lvPerM, mv: ins.mvPerM } : { dcString: 0, dcMain: 0, lv: 0, mv: 0 };
  const central = p.inverter.type === 'central';
  const cables = r.boq.map((b) => {
    const k = CABLE_CATEGORIES[b.cat].conductors;
    const fam = familyOf(b.family, b.cat);
    return {
      cat: b.cat,
      cls: CLS[b.cat],
      family: fam.id,
      type: fam.short,
      material: b.material,
      size: b.size,
      conductors: k,
      parallel: b.parallel,
      circuits: b.circuits,
      conductorM: b.cableLen,
      setM: b.cableLen / k,
      routeM: b.circuitLen,
      ends: b.circuits * k * b.parallel * 2,
      unitPrice: b.unitPrice,
      installPerM: perM[b.cat],
      cost: b.cost,
    };
  });
  const kvaSum = r.stations.reduce((s, S) => s + S.kva, 0);
  const d = r.dims;
  const sl = r.site.parcels ? r.site.stripLen : null; // 필지 사이 틈의 종류별 길이
  const sp = r.site.parcels ? r.site.parcel : null;
  const dw = r.site.drawing || null; // 도면에서 읽은 배치의 요약
  return {
    v: 1,
    name: p.name,
    mv: {
      kv: p.mv.voltageKv,
      name: mvName(p.mv.voltageKv),
      topology: p.mv.topology,
      feederMaxMva: p.mv.feederMaxMva,
    },
    // 배치가 차지하는 땅. arrayM2 는 어레이(구조물 길이 × 행 간격), areaM2 는 도로·이격을 더한 부지
    site: {
      mode: p.site.mode,
      areaM2: r.site.area,
      // 도면 배치에서는 구조물마다 (길이 × 줄 간격)을 더한 값이고, 줄 간격은 도면에서 잰 가운데값이다
      arrayM2: dw ? dw.arrayM2 : d ? (t.nStrings / p.table.stringsPerTable) * d.tableLen * p.layout.rowPitch : 0,
      rowPitch: dw ? dw.pitch : p.layout.rowPitch,
      gcr: d ? d.gcr : 0,
      // 도로: 남북·동서 도로(부지 안쪽 구간)의 길이 합과 부지 둘레(외곽 도로·울타리). 도로 폭은 layout.roadWidth
      // 필지로 나눈 배치에서는 필지 사이 농로만 도로로 세고, 둑과 배수로는 bundM·drainM 으로 따로 준다
      roadGridM: (sl ? sl.road : r.site.roadGrid) || 0,
      aisleM: r.site.aisle || 0, // 도면 배치에서만: 구조물 사이의 좁은 통로(도로로 세지 않은 길)
      bundM: sl ? sl.bund : 0,
      drainM: sl ? sl.drain : 0,
      perimM: r.site.perim || 0,
      roadWidth: sl ? p.layout.farmRoadWidth : p.layout.roadWidth,
      // 필지(경지정리 구획)로 나눈 배치: 필지 수 · 빠진 필지 수 · 필지 크기(m)와 구조물 수 · 경계 이격과 틈의 폭 ·
      // 울타리 길이(둑으로만 나뉜 이웃 필지는 한 울타리로 묶고, 농로·배수로로 갈린 묶음마다 두른다). areaM2 는 필지 면적의 합이다. 아니면 모두 0
      parcels: r.site.parcels ? r.site.parcels.length : 0,
      parcelsSkipped: r.site.parcels ? r.site.skipped.length : 0,
      parcelW: sp ? sp.w : 0,
      parcelH: sp ? sp.h : 0,
      parcelTables: sp ? sp.per : 0,
      parcelMargin: sp ? sp.margin : 0,
      bundWidth: sp ? sp.bund : 0,
      drainWidth: sp ? sp.drain : 0,
      fenceM: r.site.parcels ? r.site.fence : 0,
      // 도면에서 읽은 배치: 구조물·모듈·줄 수, 떨어진 구역 수, 도로로 갈린 구획 수, 스트링에 넣지 못한 모듈 수, 도면에서 행이 돌아가 있던 각(°). 아니면 null
      drawing: dw ? { key: dw.key, name: dw.name, tables: dw.tables, modules: dw.modules, rows: dw.rows, zones: dw.zones, blocks: dw.blocks, spare: dw.spare, rot: dw.rot } : null,
    },
    inverter: { type: p.inverter.type, ratedKw: p.inverter.ratedKw, placement: p.inverter.placement },
    capacity: { dcKwp: t.dcKwp, acKw: t.acKw, targetKwp: t.targetKwp, areaHa: t.areaHa },
    counts: {
      tables: t.nTables,
      strings: t.nStrings,
      inverters: central ? null : t.nDevices,
      combiners: central ? t.nDevices : 0,
      stations: t.nStations,
      feeders: t.nFeeders,
    },
    // kwMax: 인버터 정격 합이 가장 큰 수배전반의 값(변압기 용량을 잡을 때 쓴다) · devMin/devMax: 수배전반마다 물린 기기 수의 범위
    station: {
      kvaAvg: t.stationKva,
      kvaMax: t.stationKvaMax,
      kvaSum,
      kwMax: r.stations.reduce((m, S) => Math.max(m, S.kwAc), 0),
      kwpMax: r.stations.reduce((m, S) => Math.max(m, S.kwp), 0), // 모듈 용량이 가장 큰 수배전반의 값(인버터를 더 넣은 단지에서 변압기 용량의 상한을 잡을 때 쓴다)
      devMin: r.stations.reduce((m, S) => Math.min(m, S.devs.length), r.stations.length ? Infinity : 0),
      devMax: r.stations.reduce((m, S) => Math.max(m, S.devs.length), 0),
      plants: p.station.plants,
      // 떨어진 구역에 맞춰 나눠 크기가 서로 다르다(1기 용량을 가장 큰 값이 아니라 평균으로 잡아야 합계가 맞는다). 그런 배치가 아니면 적지 않는다
      ...(isApart(p, dw) ? { apart: true } : {}),
    },
    trench: { totalM: r.trench.total, routeM: r.trench.route, lvM: r.trench.lv, mvM: r.trench.mv, maxLines: r.trench.maxLines },
    cables,
    cost: { cable: r.cost.cable, install: r.cost.installAll, trench: r.cost.trenchAll, station: r.cost.stationAll, lossNpv: r.cost.lossNpv, total: r.cost.total },
    loss: { kw: t.lossW / 1000, pct: t.lossPct },
    vdWorst: t.vdWorst,
    warnings: { all: r.warnings.length, errors: r.warnings.filter((w) => w.level === 'error').length },
    priced: p.cables.priceBook ? { by: 'host', label: p.cables.priceBook.label || '' } : { by: 'model', label: '' },
  };
}
