// 시나리오 기본값과 입력 정리.
// 모든 값은 개념설계 비교용 대표값이며 화면에서 바꿀 수 있다.

export const DEFAULT_PARAMS = {
  name: '기본안',
  site: {
    mode: 'auto', // 'auto' = 목표 용량에 맞춘 직사각형, 'polygon' = 사용자 부지
    aspect: 1.6, // 동서 / 남북
    polygon: null, // [[x, y], ...] (m)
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
    placement: 'roadside', // 'center' 어레이 내부 | 'roadside' 도로변 | 'station' 수배전반 옆 집중
    combinerStrings: 24, // 센트럴: 접속반 1대당 스트링 수
  },
  station: {
    count: 20, // 22.9kV 수배전반(변압기) 수
    balanceTol: 10, // 수배전반 사이 용량 편차 허용 (%)
    lvAtStation: 15, // 인버터를 수배전반 옆에 모을 때 인버터~변압기 저압 길이 (m)
    overrides: {}, // { 번호: [x, y] } 수동 위치
  },
  mv: {
    voltageKv: 22.9,
    topology: 'chain', // 'radial' 방사형 | 'chain' 직렬(수지상) | 'loop' 루프
    feederMaxMva: 15,
    pf: 0.99,
    substation: { preset: 'S', x: 0, y: 0 },
  },
  cables: {
    tempC: 20, // 전압강하·손실 계산 도체 온도
    slack: 1.05, // 경로 여유율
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
    },
    dcMain: {
      family: 'lv-al',
      mode: 'min',
      size: 300,
      minSize: 95,
      maxParallel: 4,
      install: 'duct',
      derate: 0.8,
      vdLimit: 1.5,
      endAllow: 8,
    },
    lv: {
      family: 'lv-al',
      mode: 'min',
      size: 300,
      minSize: 35,
      maxParallel: 4,
      install: 'duct',
      derate: 0.8,
      vdLimit: 1.5,
      endAllow: 8,
      margin: 1.0, // 설계전류 여유율
    },
    mv: {
      family: 'mv-cu',
      mode: 'min',
      size: 325,
      minSize: 60,
      maxParallel: 2,
      install: 'duct',
      derate: 0.85,
      vdLimit: 1.0,
      endAllow: 15,
      margin: 1.0,
      taper: true, // 구간별로 굵기를 줄여 나감
      stdOnly: true, // 한전 표준 굵기(60·200·325·600㎟)만 사용
    },
    priceOverrides: {}, // { 'family|size': 원/m }
  },
  econ: {
    cuPrice: 18000, // 원/kg (2026-11 LME 환산 수준의 가정값)
    alPrice: 4000,
    energyPrice: 160, // 원/kWh
    lossHours: 750, // 손실 등가시간 (h/년)
    years: 20,
    discount: 5, // %
    trenchCost: 40000, // 원/m
    stationFixed: 250, // 백만원/대
    transformerPerKva: 30000, // 원/kVA
    includeTrench: false,
    includeStation: false,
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
  'station.count': [1, 400],
  'station.balanceTol': [0, 50],
  'station.lvAtStation': [0, 200],
  'mv.voltageKv': [3, 66],
  'mv.feederMaxMva': [1, 200],
  'mv.pf': [0.8, 1],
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
};

const CABLE_LIMITS = {
  size: [1, 2000],
  minSize: [1, 2000],
  maxParallel: [1, 12],
  derate: [0.2, 1.2],
  vdLimit: [0.1, 20],
  endAllow: [0, 100],
  margin: [1, 2],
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
    if (isObj(b) && k !== 'overrides' && k !== 'priceOverrides') out[k] = deepMerge(b, isObj(o) ? o : undefined);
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
  }
  for (const k of ['tablesPerBand', 'rowsPerBlock']) p.layout[k] = Math.round(p.layout[k]);
  for (const k of ['modulesPerString', 'stringsPerTable', 'tiers']) p.table[k] = Math.round(p.table[k]);
  p.inverter.combinerStrings = Math.round(p.inverter.combinerStrings);
  p.station.count = Math.round(p.station.count);
  if (p.inverter.maxKva < p.inverter.ratedKw) p.inverter.maxKva = p.inverter.ratedKw;
  if (p.inverter.type === 'central' && p.inverter.placement === 'station') p.inverter.placement = 'roadside';
  if (!isObj(p.station.overrides)) p.station.overrides = {};
  if (!isObj(p.cables.priceOverrides)) p.cables.priceOverrides = {};
  if (p.site.mode !== 'polygon' || !Array.isArray(p.site.polygon) || p.site.polygon.length < 3) {
    p.site.mode = 'auto';
  }
  return p;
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
