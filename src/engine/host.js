// 다른 프로그램(PV 원가견적기) 안에 들어가 쓰일 때 주고받는 것.
//  - 받는 것: 견적기가 정하는 설계 조건(용량·모듈·인버터)과 견적기의 케이블 단가표
//  - 주는 것: 계산 결과를 견적 항목으로 옮기기 좋게 정리한 물량 요약
// 화면이나 통신 방식과는 무관한 순수 함수만 둔다.

import { CABLE_CATEGORIES, CABLE_FAMILIES, familyOf, mvClassOf, mvName } from './cables.js';
import { clone } from './defaults.js';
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

/**
 * 지면피복률(모듈 면적 ÷ 어레이가 차지하는 땅)에 맞는 행 간격.
 * 견적기는 부지면적을 '모듈 면적 ÷ GCR'로 잡으므로, 같은 땅에 깔리도록 행 간격 = 경사 방향 모듈 길이 ÷ GCR 로 둔다.
 */
export function pitchForGcr(p, gcr) {
  const slant = tableDims(p).slant;
  if (!(slant > 0) || !(gcr > 0)) return null;
  return Math.min(40, Math.max(2, Math.round((slant / gcr) * 100) / 100));
}

/**
 * 견적기의 설계 조건을 시나리오에 반영한다(시나리오를 직접 고친다).
 * @param p 시나리오 파라미터
 * @param hd {{ dcMWp, moduleW, moduleL, moduleWd, modulesPerString, modulesPerTable,
 *              inverterType:'string'|'central', inverterKw, dcAcRatio, combinerStrings, stationMva,
 *              gcr, inverters }}
 *   gcr: 지면피복률(주면 행 간격이 여기서 정해진다) · inverters: 스트링 인버터 대수(주면 그 대수로 묶는다)
 * @param opts {{ seedStations?: boolean }} 수배전반 수를 견적기의 스테이션 용량에서 새로 잡을지(처음 만들 때만)
 * @returns 배치에 영향을 주는 값이 바뀌었는지
 */
export function applyHostDesign(p, hd, opts = {}) {
  if (!hd || typeof hd !== 'object') return false;
  const snap = () => JSON.stringify([p.layout.dcMWp, p.layout.rowPitch, p.module, p.table, p.inverter]);
  const before = snap();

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
  // 스트링 인버터 대수: 견적기가 정한 대수 그대로(센트럴이면 접속반 수는 스트링 수에서 정해지므로 쓰지 않는다)
  if (hd.inverters !== undefined) {
    const n = Number(hd.inverters);
    p.inverter.count = p.inverter.type === 'string' && Number.isFinite(n) && n >= 1 ? Math.round(n) : 0;
  }
  // 행 간격: 견적기의 지면피복률에서(모듈 치수가 정해진 뒤에 계산한다)
  const gcr = hostGcr(hd);
  if (gcr) {
    const pitch = pitchForGcr(p, gcr);
    if (pitch) p.layout.rowPitch = pitch;
  }

  const changed = before !== snap();
  if (changed) p.station.overrides = {};

  if (opts.seedStations) {
    const mva = pos(hd.stationMva);
    if (mva) {
      const acKw = (p.layout.dcMWp * 1000) / (p.inverter.dcAcRatio || 1);
      p.station.count = Math.max(1, Math.ceil(acKw / (mva * 1000) - 1e-9));
    }
  }
  return changed;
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
    kvClass: f.kvClass || null,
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
  const hv = mvClassOf(p.mv.voltageKv).id === '33';
  const d = r.dims;
  return {
    v: 1,
    name: p.name,
    mv: {
      kv: p.mv.voltageKv,
      cls: mvClassOf(p.mv.voltageKv).id,
      name: mvName(p.mv.voltageKv),
      topology: p.mv.topology,
      feederMaxMva: p.mv.feederMaxMva,
      // 33kV 내부망일 때 22.9kV 설비 단가에 얹는 할증(%): 스테이션·배전반, 종단접속. 22.9kV 면 0
      equipPct: hv ? Number(p.econ.equip33Pct) || 0 : 0,
      termPct: hv && ins.mvTerm > 0 ? Math.max(0, Math.round((ins.mvTerm33 / ins.mvTerm - 1) * 1000) / 10) : 0,
    },
    // 배치가 차지하는 땅. arrayM2 는 어레이(구조물 길이 × 행 간격), areaM2 는 도로·이격을 더한 부지
    site: {
      mode: p.site.mode,
      areaM2: r.site.area,
      arrayM2: d ? t.nTables * d.tableLen * p.layout.rowPitch : 0,
      rowPitch: p.layout.rowPitch,
      gcr: d ? d.gcr : 0,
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
    station: { kvaAvg: t.stationKva, kvaMax: t.stationKvaMax, kvaSum },
    trench: { totalM: r.trench.total, routeM: r.trench.route, lvM: r.trench.lv, mvM: r.trench.mv, maxLines: r.trench.maxLines },
    cables,
    cost: { cable: r.cost.cable, install: r.cost.installAll, trench: r.cost.trenchAll, station: r.cost.stationAll, lossNpv: r.cost.lossNpv, total: r.cost.total },
    loss: { kw: t.lossW / 1000, pct: t.lossPct },
    vdWorst: t.vdWorst,
    warnings: { all: r.warnings.length, errors: r.warnings.filter((w) => w.level === 'error').length },
    priced: p.cables.priceBook ? { by: 'host', label: p.cables.priceBook.label || '' } : { by: 'model', label: '' },
  };
}
