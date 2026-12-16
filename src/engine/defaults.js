// 시나리오 기본값과 입력 정리.
// 모든 값은 개념설계 비교용 대표값이며 화면에서 바꿀 수 있다.

import { CABLE_FAMILIES, MV_KV, mvFamilyFor } from './cables.js';
import { hasDrawing } from './drawing.js';

export const DEFAULT_PARAMS = {
  v: 3, // 파라미터 형식 버전 (2: 트렌치 점유 기반 저감, 3: 포설·단말 공사비)
  name: '기본안',
  site: {
    mode: 'auto', // 'auto' = 목표 용량에 맞춘 직사각형, 'polygon' = 사용자 부지, 'drawing' = 도면에서 읽은 배치
    drawing: '', // 도면에서 읽은 배치의 이름표(registerDrawing 이 돌려준 값). 배치 자료는 시나리오 밖에 따로 둔다
    back: '', // 도면을 빼면 돌아갈 방식: 'polygon' = 직접 그린 부지, '' = 자동 직사각형
    aspect: 1.6, // 동서 / 남북
    polygon: null, // [[x, y], ...] (m)
    holes: [], // 제외 구역(저수지·철탑·건물 등) 다각형 목록. 사용자 부지에서만 쓴다
    preset: '', // 예시 부지를 골랐을 때의 이름(화면 표시용)
    capToTarget: true, // 사용자 부지에서 목표 용량까지만 배치
  },
  layout: {
    dcMWp: 100,
    rowPitch: 9.0, // 행 간격 (m)
    tableGap: 0.5, // 테이블 사이 동서 간격 (m)
    tablesPerBand: 10, // 남북 도로 사이 테이블 수
    rowsPerBlock: 20, // 동서 도로 사이 행 수
    roadWidth: 5,
    // 단위 발전소로 나눈 단지(station.plants > 0)에서 땅을 경지정리 필지(사각형)로 나눠 필지 하나에 발전소 하나씩 놓을지.
    // 자동 직사각형 부지에서만 쓴다. 필지 안의 어레이는 parcelTables(가로 구조물 수) × parcelRows(세로 행 수)이고,
    // 필지 크기는 거기에 경계 이격(parcelMargin)을 사방으로 더한 것이다. 둘 다 0 이면 자동:
    // 가로 약 100 m 에서 시작해 세로가 150 m 를 넘지 않게 가로를 늘리고(경구의 장변 100~150 m, KDS 67 50 10), 세로는 발전소 하나의 구조물이 다 들어가게 잡는다.
    // 필지 사이에는, 농로·수로가 뻗은 방향(parcelRoads)으로 농로(+용수로)와 배수로가 번갈아 놓이고 다른 방향으로는 둑이 놓인다.
    // 기본 폭의 근거: 지선농도 차도 5 m + 길어깨 0.75 m × 2 (KDS 67 35 10) + 용수로 ≈ 8 m. 배수로·둑 폭은 기준에 숫자가 없어 어림값이다.
    parcel: true,
    parcelTables: 0, // 필지 가로: 구조물 수 (0 = 자동)
    parcelRows: 0, // 필지 세로: 행 수 (0 = 자동)
    parcelMargin: 3, // 필지 경계 ~ 어레이 이격 (울타리·점검 통로) (m)
    bundWidth: 1, // 이웃 필지 사이 둑(논두렁) 폭 (m)
    farmRoadWidth: 8, // 농로(+용수로) 폭 (m)
    drainWidth: 4, // 배수로 폭 (m)
    parcelRoads: 'ew', // 농로·수로가 뻗은 방향: 'ew' 동서 | 'ns' 남북
    parcelCols: 0, // 가로로 늘어놓는 필지 수 (0 = 부지 가로세로비에 맞춤)
    parcelSkip: [], // 빠진 필지(확보하지 못한 땅)의 격자 자리 [열, 행] 목록. 발전소는 이 자리를 건너뛰고 놓인다
    setback: 8, // 부지 경계 ~ 어레이 이격 (외곽 도로 포함)
    tilt: 20,
  },
  module: { watt: 620, length: 2.465, width: 1.134, vmp: 46.4, imp: 13.36, isc: 14.2 },
  table: { modulesPerString: 26, stringsPerTable: 2, tiers: 2, orientation: 'portrait' },
  inverter: {
    type: 'string', // 'string' = 스트링 인버터, 'central' = 센트럴 인버터 + 접속반
    ratedKw: 320,
    maxKva: 352,
    acVoltage: 800,
    dcAcRatio: 1.1,
    placement: 'roadside', // 'center' 어레이 내부 | 'roadside' 도로변 | 'station' 수배전반 옆 집중 | 'auto' 비용 최적 위치
    combinerStrings: 24, // 센트럴: 접속반 1대당 스트링 수
    count: 0, // 스트링 인버터 대수를 정해 줄 때(0 = 용량에서 계산). 견적기가 정한 대수와 맞출 때 쓴다
  },
  station: {
    count: 20, // 22.9kV 수배전반(변압기) 수
    balanceTol: 10, // 수배전반 사이 용량 편차 허용 (%)
    lvAtStation: 15, // 인버터를 수배전반 옆에 모을 때 인버터~변압기 저압 길이 (m)
    overrides: {}, // { 번호: [x, y] } 수동 위치
    fit: null, // 떨어진 구역이 여럿인 도면에서 대수를 총비용으로 잡았으면 { key: 그 도면의 이름표, n: 그 대수, was: 잡기 전 대수 }(host.js 의 fitStations)
    // 단위 발전소로 나눈 단지: 수배전반 수 = 발전소 수이고 수배전반마다 기기 수가 같다(바깥 프로그램이 정한다). 아니면 0
    plants: 0,
  },
  mv: {
    voltageKv: 22.9, // 내부망(집전선로) 전압. 22.9kV 하나만 다룬다(다른 값으로 저장된 안은 normalizeParams 가 22.9kV 로 옮긴다)
    topology: 'chain', // 'radial' 방사형 | 'chain' 직렬(수지상) | 'loop' 루프
    feederMaxMva: 15, // 피더 1회선 한도 (22.9kV 15 MVA = 378 A)
    pf: 0.99,
    faultKa: 0, // 내부망 모선 단락전류 (kA). 0 이면 단락 강도 검토를 하지 않는다
    faultSec: 0.5, // 단락 지속(차단)시간 (s)
    substation: { preset: 'S', x: 0, y: 0 },
  },
  cables: {
    tempC: 20, // 전압강하·손실 계산 도체 온도
    slack: 1.05, // 경로 여유율
    // 같은 트렌치에 함께 묻히는 회선 수로 저감계수를 자동 계산한다.
    // 이때 각 구분의 derate 는 온도·토양 보정만 뜻한다. 끄면 derate 가 전체 저감계수다.
    grouping: {
      auto: true,
      spacing: 0.25, // 관로 간격 (m): 0 밀착 | 0.25 | 0.5
      lvPerTrench: 6, // 트렌치 한 열에 넣는 저압(DC 간선) 최대 회선 수
      mvPerTrench: 3,
      dcPerTrench: 60, // 인버터를 수배전반 옆에 모을 때 트렌치 한 열의 DC 스트링 최대 회로 수
    },
    dcString: {
      family: 'pv-cu',
      mode: 'min', // 'min' 최소 굵기 | 'econ' 경제 굵기 | 'fixed' 고정
      size: 6,
      minSize: 6,
      maxParallel: 1,
      install: 'air',
      derate: 0.6,
      vdLimit: 1.5,
      endAllow: 3, // 양단 처리 여유 (회로 한쪽 방향당 m)
      returnRun: false, // 일자 결선 리턴 케이블 포함
      maxSizes: 0, // 쓸 수 있는 굵기 종류 수 (0 = 제한 없음)
    },
    dcMain: {
      family: 'lv-al',
      mode: 'min',
      size: 300,
      minSize: 95,
      maxParallel: 4,
      install: 'duct',
      derate: 1.1,
      vdLimit: 1.5,
      endAllow: 8,
      maxSizes: 0,
    },
    lv: {
      family: 'lv-al',
      mode: 'min',
      size: 300,
      minSize: 35,
      maxParallel: 4,
      install: 'duct',
      derate: 1.1, // 기준표(지중 20℃, 2.5 K·m/W) → 국내 통상 조건(25℃, 1.0~1.5 K·m/W) 보정
      vdLimit: 1.5,
      endAllow: 8,
      margin: 1.0, // 설계전류 여유율
      maxSizes: 0,
    },
    mv: {
      family: 'mv-cu',
      mode: 'min',
      size: 325,
      minSize: 60,
      maxParallel: 2,
      install: 'duct',
      derate: 1.0, // 기준표가 이미 지중 25℃, 1.0 K·m/W 조건
      vdLimit: 1.0,
      endAllow: 15,
      margin: 1.0,
      taper: true, // 구간별로 굵기를 줄여 나감
      stdOnly: true, // 한전 표준 굵기(동 60·200·325·600㎟)만 사용
      maxSizes: 0,
    },
    priceOverrides: {}, // { 'family|size': 원/m }
    // 바깥 프로그램(견적기)이 넘겨준 단가표. 없으면 null. 형식은 cables.js 의 priceBookEntry() 참고
    priceBook: null,
  },
  econ: {
    cuPrice: 18000, // 원/kg (2026-11 LME 환산 수준의 가정값)
    alPrice: 4000,
    energyPrice: 160, // 원/kWh
    lossHours: 750, // 손실 등가시간 (h/년)
    years: 20,
    discount: 5, // %
    trenchCost: 40000, // 원/m
    stationFixed: 100, // 수배전반 1대 고정비: 22.9kV 개폐기·저압반·함체·기초 (백만원/대, 가정값)
    transformerPerKva: 30000, // 변압기·저압 주차단기 등 용량에 비례하는 부분 (원/kVA, 가정값)
    includeTrench: true, // 총비용에 트렌치 공사비 포함
    includeStation: true, // 총비용에 수배전반 설비비 포함
    includeLoss: true, // 총비용에 손실 현재가치 포함
    // 포설·단말 공사비 (가정값). perM 은 케이블 1가닥 1 m, term 은 도체 한쪽 끝 1개소 기준
    install: {
      include: true,
      dcPerM: 400,
      lvPerM: 3000, // 저압 AC · DC 간선
      mvPerM: 6000,
      dcTerm: 2000,
      lvTerm: 15000,
      mvTerm: 350000, // 22.9kV 종단접속
    },
  },
};

const LIMITS = {
  'site.aspect': [0.15, 6],
  'layout.dcMWp': [0.5, 500],
  'layout.rowPitch': [2, 40],
  'layout.tableGap': [0, 10],
  'layout.tablesPerBand': [1, 60],
  'layout.rowsPerBlock': [1, 200],
  'layout.roadWidth': [0, 30],
  'layout.bundWidth': [0, 30],
  'layout.parcelMargin': [0, 30],
  'layout.farmRoadWidth': [0, 40],
  'layout.drainWidth': [0, 40],
  'layout.parcelCols': [0, 400],
  'layout.parcelTables': [0, 60],
  'layout.parcelRows': [0, 200],
  'layout.setback': [0, 100],
  'layout.tilt': [0, 60],
  'module.watt': [50, 1000],
  'module.length': [0.5, 4],
  'module.width': [0.3, 3],
  'module.vmp': [5, 100],
  'module.imp': [1, 40],
  'module.isc': [1, 45],
  'table.modulesPerString': [1, 60],
  'table.stringsPerTable': [1, 16],
  'table.tiers': [1, 8],
  'inverter.ratedKw': [50, 10000],
  'inverter.maxKva': [50, 11000],
  'inverter.acVoltage': [200, 1000],
  'inverter.dcAcRatio': [0.5, 2],
  'inverter.combinerStrings': [4, 64],
  'inverter.count': [0, 100000],
  'station.count': [1, 400],
  'station.plants': [0, 400],
  'station.balanceTol': [0, 50],
  'station.lvAtStation': [0, 200],
  'mv.feederMaxMva': [1, 200],
  'mv.pf': [0.8, 1],
  'mv.faultKa': [0, 63],
  'mv.faultSec': [0.05, 3],
  'cables.grouping.spacing': [0, 1],
  'cables.grouping.lvPerTrench': [1, 40],
  'cables.grouping.mvPerTrench': [1, 20],
  'cables.grouping.dcPerTrench': [1, 5000],
  'cables.tempC': [0, 90],
  'cables.slack': [1, 1.5],
  'econ.cuPrice': [0, 1e6],
  'econ.alPrice': [0, 1e6],
  'econ.energyPrice': [0, 5000],
  'econ.lossHours': [0, 8760],
  'econ.years': [1, 50],
  'econ.discount': [0, 30],
  'econ.trenchCost': [0, 1e7],
  'econ.stationFixed': [0, 1e5],
  'econ.transformerPerKva': [0, 1e7],
  'econ.install.dcPerM': [0, 1e6],
  'econ.install.lvPerM': [0, 1e6],
  'econ.install.mvPerM': [0, 1e6],
  'econ.install.dcTerm': [0, 1e7],
  'econ.install.lvTerm': [0, 1e7],
  'econ.install.mvTerm': [0, 1e8],
};

const CABLE_LIMITS = {
  size: [1, 2000],
  minSize: [1, 2000],
  maxParallel: [1, 12],
  derate: [0.2, 1.6],
  vdLimit: [0.1, 20],
  endAllow: [0, 100],
  margin: [1, 2],
  maxSizes: [0, 12],
};

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function deepMerge(base, over) {
  if (!isObj(base)) return over === undefined ? base : over;
  const out = {};
  for (const k of Object.keys(base)) {
    const b = base[k];
    const o = over ? over[k] : undefined;
    if (isObj(b) && k !== 'overrides' && k !== 'priceOverrides' && k !== 'priceBook') out[k] = deepMerge(b, isObj(o) ? o : undefined);
    else out[k] = o === undefined ? clone(b) : clone(o);
  }
  return out;
}

export function clone(v) {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

export function getPath(obj, path) {
  let o = obj;
  for (const k of path.split('.')) {
    if (o == null) return undefined;
    o = o[k];
  }
  return o;
}

export function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (!isObj(o[keys[i]])) o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = value;
  return obj;
}

function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return n < lo ? lo : n > hi ? hi : n;
}

/** 빠진 필지 목록을 [열, 행] 정수 쌍으로 다듬는다(겹친 것은 하나로, 많아도 2,000개까지) */
export function cleanCells(list) {
  const out = [];
  const seen = new Set();
  for (const q of Array.isArray(list) ? list : []) {
    if (!Array.isArray(q) || q.length < 2) continue;
    const k = Math.round(Number(q[0]));
    const j = Math.round(Number(q[1]));
    if (!(k >= 0 && k < 400 && j >= 0 && j < 2000)) continue;
    const key = `${k},${j}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([k, j]);
    if (out.length >= 2000) break;
  }
  return out;
}

export const PARAMS_VERSION = 3;

/**
 * 예전 형식으로 저장된 시나리오를 지금 형식으로 옮긴다. 저장했을 때와 같은 결과가 나오도록,
 * 그 뒤에 생긴 계산 항목은 꺼 둔다.
 *  - 버전 1: 저감계수가 다조 포설까지 포함한 값이었으므로 자동 저감을 끄고, 트렌치 공사비도 뺀다.
 *  - 버전 2 이하: 포설·단말 공사비가 없었으므로 뺀다.
 */
export function migrateParams(raw) {
  if (!raw || raw.v === PARAMS_VERSION) return raw;
  const p = clone(raw);
  const from = Number(p.v) || 1;
  if (from < 2) {
    if (isObj(p.cables)) p.cables.grouping = { ...(isObj(p.cables.grouping) ? p.cables.grouping : {}), auto: false };
    if (isObj(p.econ)) {
      if (p.econ.includeTrench === undefined) p.econ.includeTrench = false;
      if (p.econ.includeStation === undefined) p.econ.includeStation = false;
      if (p.econ.includeLoss === undefined) p.econ.includeLoss = true;
    }
  }
  if (from < 3 && isObj(p.econ) && !isObj(p.econ.install)) p.econ.install = { include: false };
  p.v = PARAMS_VERSION;
  return p;
}

/** 빠진 값은 기본값으로 채우고, 숫자는 계산이 깨지지 않는 범위로 자른다. */
export function normalizeParams(input) {
  const p = deepMerge(DEFAULT_PARAMS, input || {});
  for (const path of Object.keys(LIMITS)) {
    const [lo, hi] = LIMITS[path];
    setPath(p, path, clampNum(getPath(p, path), lo, hi, getPath(DEFAULT_PARAMS, path)));
  }
  for (const cat of ['dcString', 'dcMain', 'lv', 'mv']) {
    const c = p.cables[cat];
    for (const k of Object.keys(CABLE_LIMITS)) {
      if (!(k in DEFAULT_PARAMS.cables[cat])) continue;
      const [lo, hi] = CABLE_LIMITS[k];
      c[k] = clampNum(c[k], lo, hi, DEFAULT_PARAMS.cables[cat][k]);
    }
    c.maxParallel = Math.round(c.maxParallel);
    c.maxSizes = Math.round(c.maxSizes);
  }
  for (const k of ['tablesPerBand', 'rowsPerBlock']) p.layout[k] = Math.round(p.layout[k]);
  p.layout.parcel = p.layout.parcel !== false;
  for (const k of ['parcelCols', 'parcelTables', 'parcelRows']) p.layout[k] = Math.round(p.layout[k]);
  p.layout.parcelRoads = p.layout.parcelRoads === 'ns' ? 'ns' : 'ew';
  p.layout.parcelSkip = cleanCells(p.layout.parcelSkip);
  for (const k of ['modulesPerString', 'stringsPerTable', 'tiers']) p.table[k] = Math.round(p.table[k]);
  p.inverter.combinerStrings = Math.round(p.inverter.combinerStrings);
  p.inverter.count = Math.round(p.inverter.count);
  p.station.count = Math.round(p.station.count);
  p.station.plants = Math.round(p.station.plants);
  if (p.inverter.maxKva < p.inverter.ratedKw) p.inverter.maxKva = p.inverter.ratedKw;
  if (!['center', 'roadside', 'station', 'auto'].includes(p.inverter.placement)) p.inverter.placement = 'roadside';
  if (p.inverter.type === 'central' && p.inverter.placement === 'station') p.inverter.placement = 'roadside';
  const g = p.cables.grouping;
  g.auto = !!g.auto;
  g.spacing = [0, 0.25, 0.5].reduce((a, b) => (Math.abs(b - g.spacing) < Math.abs(a - g.spacing) ? b : a));
  for (const k of ['lvPerTrench', 'mvPerTrench', 'dcPerTrench']) g[k] = Math.round(g[k]);
  pinMvVoltage(p);
  p.v = PARAMS_VERSION;
  if (!isObj(p.station.overrides)) p.station.overrides = {};
  const fit = p.station.fit;
  const whole = (v) => Math.max(0, Math.round(Number(v)) || 0);
  p.station.fit = isObj(fit) && typeof fit.key === 'string' && fit.key ? { key: fit.key, n: whole(fit.n), was: whole(fit.was) } : null;
  if (!isObj(p.cables.priceOverrides)) p.cables.priceOverrides = {};
  if (!isObj(p.cables.priceBook) || !isObj(p.cables.priceBook.items)) p.cables.priceBook = null;
  // 도면 배치는 그 자료가 등록되어 있을 때만 쓴다(없으면 자동 직사각형으로 돌아간다)
  p.site.drawing = typeof p.site.drawing === 'string' ? p.site.drawing : '';
  const ownSite = Array.isArray(p.site.polygon) && p.site.polygon.length >= 3;
  if (p.site.mode === 'drawing' && !hasDrawing(p.site.drawing)) p.site.mode = p.site.back === 'polygon' ? 'polygon' : 'auto';
  if (p.site.mode !== 'drawing' && (p.site.mode !== 'polygon' || !ownSite)) p.site.mode = 'auto';
  if (p.site.mode !== 'drawing') p.site.drawing = '';
  p.site.back = p.site.mode === 'drawing' && p.site.back === 'polygon' && ownSite ? 'polygon' : '';
  const okPt = (q) => Array.isArray(q) && q.length >= 2 && Number.isFinite(Number(q[0])) && Number.isFinite(Number(q[1]));
  p.site.holes = (Array.isArray(p.site.holes) ? p.site.holes : []).filter((h) => Array.isArray(h) && h.length >= 3 && h.every(okPt)).map((h) => h.map((q) => [Number(q[0]), Number(q[1])]));
  p.econ.install.include = !!p.econ.install.include;
  return p;
}

/**
 * 내부망은 22.9kV 만 다룬다. 다른 전압(예전의 33kV 등)으로 저장된 안은 22.9kV 로 옮긴다.
 *  - 피더 1회선 한도: 개폐기 정격·케이블 허용전류가 전류로 정해지므로, 같은 전류가 되게 환산한다.
 *  - 케이블 계열: 같은 도체 재질의 22.9kV 계열로. 고정 굵기·최소 굵기는 가장 가까운 굵기로.
 * 22.9kV 인 안은 그대로다.
 */
function pinMvVoltage(p) {
  const from = Number(p.mv.voltageKv);
  if (from > 0 && Math.abs(from - MV_KV) > 1e-9) {
    const [lo, hi] = LIMITS['mv.feederMaxMva'];
    p.mv.feederMaxMva = clampNum(Math.round(((p.mv.feederMaxMva * MV_KV) / from) * 10) / 10, lo, hi, DEFAULT_PARAMS.mv.feederMaxMva);
  }
  p.mv.voltageKv = MV_KV;
  const c = p.cables.mv;
  const id = mvFamilyFor(c.family);
  if (id !== c.family) {
    const fam = CABLE_FAMILIES[id];
    const sizes = fam.sizes.map((z) => z.s);
    const near = (v) => sizes.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
    c.family = id;
    c.size = near(Number(c.size) || sizes[0]);
    c.minSize = near(Number(c.minSize) || sizes[0]);
    if (!fam.installs[c.install]) c.install = Object.keys(fam.installs)[0];
  }
}

/** 부지 형상 예시. 기본 배치 밀도에서 약 100 MWp 가 들어가는 크기(m). */
export const SITE_PRESETS = {
  lshape: {
    label: 'ㄱ자형',
    polygon: [
      [0, 0],
      [1380, 0],
      [1380, 480],
      [700, 480],
      [700, 940],
      [0, 940],
    ],
  },
  irregular: {
    label: '불규칙(간척지형)',
    polygon: [
      [0, 70],
      [390, 0],
      [1090, 40],
      [1440, 280],
      [1360, 700],
      [940, 830],
      [590, 790],
      [240, 900],
      [40, 570],
    ],
  },
  strip: {
    label: '세장형',
    polygon: [
      [0, 0],
      [2400, 0],
      [2460, 420],
      [60, 470],
    ],
  },
};
