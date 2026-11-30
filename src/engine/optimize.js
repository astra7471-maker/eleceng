// 설계 공간 탐색: 고른 선택지들의 모든 조합을 계산해 가장 좋은 안과 선택지별 영향을 찾는다.
//
// 조합 하나의 계산은 수십 ms 이고, 배치·군집 결과는 캐시로 재사용되므로 수백 조합을 통째로
// 계산하는 편이 근사 탐색보다 단순하고 빠짐이 없다.

import { CABLE_FAMILIES, lossValuePerW, mvClassOf } from './cables.js';
import { clone, setMvVoltage } from './defaults.js';
import { evaluate, summarize } from './evaluate.js';

/**
 * 탐색할 수 있는 설계 변수. 바깥쪽(앞)일수록 다시 계산할 것이 많은 변수이고,
 * 안쪽(뒤)은 마지막 단계만 다시 계산하면 되는 변수다. 이 순서로 돌려야 캐시가 잘 맞는다.
 */
export const OPT_DIMENSIONS = [
  {
    id: 'placement',
    label: '인버터 배치',
    levels: [
      { v: 'center', name: '어레이 내부' },
      { v: 'roadside', name: '도로변' },
      { v: 'auto', name: '비용 최적 위치' },
      { v: 'station', name: '수배전반 옆' },
    ],
    apply: (p, v) => {
      p.inverter.placement = v;
    },
    current: (p) => p.inverter.placement,
  },
  {
    id: 'collector',
    label: '집전 도체',
    levels: [
      { v: 'lv-al', name: '알루미늄' },
      { v: 'lv-cu', name: '동' },
    ],
    apply: (p, v) => {
      p.cables.lv.family = v;
      p.cables.dcMain.family = v;
    },
    current: (p) => p.cables[p.inverter.type === 'central' ? 'dcMain' : 'lv'].family,
  },
  {
    id: 'stations',
    label: '수배전반 수',
    numeric: true,
    unit: '대',
    apply: (p, v) => {
      p.station.count = v;
    },
    current: (p) => p.station.count,
  },
  {
    // 전압을 바꾸면 피더 한도(같은 전류)와 케이블 계열(같은 재질)이 함께 따라간다
    id: 'voltage',
    label: '내부망 전압',
    levels: [
      { v: 22.9, name: '22.9kV' },
      { v: 33, name: '33kV' },
    ],
    apply: (p, v) => {
      setMvVoltage(p, v);
    },
    current: (p) => mvClassOf(p.mv.voltageKv).kv,
  },
  {
    // 값은 22.9kV 계열 이름이지만 재질만 뜻한다. 33kV 에서는 같은 재질의 18/30kV 계열이 쓰인다
    id: 'mvFamily',
    label: '내부망 도체',
    levels: [
      { v: 'mv-cu', name: '동' },
      { v: 'mv-al', name: '알루미늄' },
    ],
    apply: (p, v) => {
      p.cables.mv.family = v;
    },
    current: (p) => ((CABLE_FAMILIES[p.cables.mv.family] || {}).material === 'Al' ? 'mv-al' : 'mv-cu'),
  },
  {
    id: 'topology',
    label: '내부망 구성',
    levels: [
      { v: 'chain', name: '직렬' },
      { v: 'radial', name: '방사형' },
      { v: 'loop', name: '루프' },
    ],
    apply: (p, v) => {
      p.mv.topology = v;
    },
    current: (p) => p.mv.topology,
  },
  {
    id: 'sizing',
    label: '굵기 선정',
    levels: [
      { v: 'min', name: '최소 굵기' },
      { v: 'econ', name: '경제 굵기' },
    ],
    apply: (p, v) => {
      for (const cat of ['dcString', 'dcMain', 'lv', 'mv']) p.cables[cat].mode = v;
    },
    current: (p) => p.cables[p.inverter.type === 'central' ? 'dcMain' : 'lv'].mode,
  },
];

export const OBJECTIVES = {
  total: { label: '총비용', unit: '억원', get: (s) => s.costTotal / 1e8 },
  capex: { label: '투자비', unit: '억원', get: (s) => s.costCapex / 1e8 },
  cable: { label: '케이블비', unit: '억원', get: (s) => s.costCable / 1e8 },
  length: { label: '케이블 연장', unit: 'km', get: (s) => s.kmTotal },
  copper: { label: '동 사용량', unit: 't', get: (s) => s.cuTon },
};

export function levelName(dim, v) {
  if (dim.levels) {
    const l = dim.levels.find((x) => x.v === v);
    if (l) return l.name;
  }
  return `${v}${dim.unit ? dim.unit : ''}`;
}

/**
 * @param base 기준 시나리오
 * @param selection {{ [dimId:string]: any[] }} 변수별로 시험할 값. 빠진 변수는 기준 시나리오 값 그대로.
 * @param opts {{ objective?:string, maxStationMva?:number, maxFeeders?:number, maxRuns?:number }}
 * @param cache evaluate 캐시
 * @param onStep (done, total) 진행 콜백. false 를 돌려주면 거기서 멈춘다. Promise 여도 된다.
 */
export async function optimizeDesign(base, selection, opts = {}, cache = null, onStep = null) {
  const objective = OBJECTIVES[opts.objective] ? opts.objective : 'total';
  const dims = OPT_DIMENSIONS.filter((d) => Array.isArray(selection[d.id]) && selection[d.id].length > 0).map((d) => ({ ...d, values: selection[d.id].slice() }));
  const total = dims.reduce((n, d) => n * d.values.length, 1);
  const maxRuns = opts.maxRuns || 1200;
  if (total > maxRuns) throw new Error(`조합이 ${total.toLocaleString()}개로 너무 많습니다. ${maxRuns.toLocaleString()}개 이하가 되게 선택지를 줄이세요.`);

  const runs = [];
  const idx = new Array(dims.length).fill(0);
  let stopped = false;
  for (let done = 0; done < total; ) {
    const p = clone(base);
    p.station = { ...p.station, overrides: {} };
    const choice = {};
    dims.forEach((d, k) => {
      const v = d.values[idx[k]];
      d.apply(p, v);
      choice[d.id] = v;
    });
    const s = summarize(evaluate(p, cache));
    const reasons = [];
    if (s.errors > 0) reasons.push('굵기 선정 불가');
    if (opts.maxStationMva > 0 && s.stationMvaMax > opts.maxStationMva + 1e-9) reasons.push('수배전반 용량 초과');
    if (opts.maxFeeders > 0 && s.nFeeders > opts.maxFeeders) reasons.push('피더 수 초과');
    runs.push({ choice, params: p, summary: s, feasible: reasons.length === 0, reasons, value: OBJECTIVES[objective].get(s) });
    done++;
    if (onStep && (await onStep(done, total)) === false) {
      stopped = true;
      break;
    }
    // 맨 안쪽 변수부터 다음 값으로
    let k = dims.length - 1;
    while (k >= 0) {
      idx[k]++;
      if (idx[k] < dims[k].values.length) break;
      idx[k] = 0;
      k--;
    }
    if (k < 0) break;
  }
  return analyzeRuns(runs, dims, objective, stopped, total);
}

/** 계산한 조합들에서 순위, 파레토 경계, 선택지별 영향을 뽑는다. */
export function analyzeRuns(runs, dims, objective, stopped = false, total = runs.length) {
  const feasible = [];
  runs.forEach((r, i) => {
    if (r.feasible) feasible.push(i);
  });
  const order = feasible.slice().sort((a, b) => runs[a].value - runs[b].value);

  // 파레토 경계: 투자비(가로)와 손실 현재가치(세로)를 둘 다 줄일 수 없는 안들
  const byX = feasible.slice().sort((a, b) => runs[a].summary.costCapex - runs[b].summary.costCapex || runs[a].summary.costLoss - runs[b].summary.costLoss);
  const pareto = [];
  let bestY = Infinity;
  for (const i of byX) {
    const y = runs[i].summary.costLoss;
    if (y < bestY - 1e-6) {
      pareto.push(i);
      bestY = y;
    }
  }

  // 선택지별 영향: 그 값을 고정했을 때 얻을 수 있는 가장 좋은 목적값
  const effects = [];
  for (const d of dims) {
    if (d.values.length < 2) continue;
    const levels = d.values.map((v) => {
      let best = Infinity;
      let bestRun = -1;
      let sum = 0;
      let n = 0;
      for (const i of feasible) {
        if (runs[i].choice[d.id] !== v) continue;
        sum += runs[i].value;
        n++;
        if (runs[i].value < best) {
          best = runs[i].value;
          bestRun = i;
        }
      }
      return { v, name: levelName(d, v), best: n ? best : null, mean: n ? sum / n : null, count: n, run: bestRun };
    });
    const vals = levels.filter((l) => l.best !== null).map((l) => l.best);
    effects.push({ id: d.id, label: d.label, levels, spread: vals.length > 1 ? Math.max(...vals) - Math.min(...vals) : 0 });
  }
  effects.sort((a, b) => b.spread - a.spread);

  return {
    objective,
    dims: dims.map((d) => ({ id: d.id, label: d.label, values: d.values, unit: d.unit || '', numeric: !!d.numeric, names: Object.fromEntries(d.values.map((v) => [String(v), levelName(d, v)])) })),
    runs,
    order,
    best: order.length ? order[0] : -1,
    pareto,
    effects,
    stopped,
    total,
    feasibleCount: feasible.length,
  };
}

// ── 단가 가정 민감도 ──────────────────────────────────────────────
// 설계(물량)는 그대로 두고 단가만 바꾸면 비용은 닫힌 식으로 다시 구할 수 있다.
// 그래서 이미 계산한 조합들의 순위가 가정에 따라 어떻게 뒤집히는지를 즉시 볼 수 있다.

/** 물량 계수(model)와 단가 가정(econ)으로 비용을 다시 계산한다. */
export function recost(model, econ) {
  const cable = model.aCu * econ.cuPrice + model.aAl * econ.alPrice + model.c0;
  const install = econ.install && econ.install.include ? model.installAll * (econ.installScale == null ? 1 : econ.installScale) : 0;
  const trench = econ.includeTrench ? model.trenchM * econ.trenchCost : 0;
  // 33kV 안은 수배전반 설비비에 할증이 붙는다
  const premium = model.hv ? 1 + (Number(econ.equip33Pct) || 0) / 100 : 1;
  const station = econ.includeStation ? (model.nStations * econ.stationFixed * 1e6 + model.kvaSum * econ.transformerPerKva) * premium : 0;
  const loss = econ.includeLoss ? model.lossW * lossValuePerW(econ) : 0;
  const capex = cable + install + trench + station;
  return { cable, install, trench, station, loss, capex, total: capex + loss };
}

// lo·hi 는 시험할 배율 범위(기본 0.2배 ~ 5배). need 는 그 가정이 의미를 가지려면 조합들이 갖춰야 할 조건.
export const SENS_FACTORS = [
  { id: 'cu', label: '전기동 단가', unit: '원/kg', get: (e) => e.cuPrice, set: (e, v) => (e.cuPrice = v), on: () => true, keys: ['total', 'capex', 'cable'] },
  { id: 'al', label: '알루미늄 단가', unit: '원/kg', get: (e) => e.alPrice, set: (e, v) => (e.alPrice = v), on: () => true, keys: ['total', 'capex', 'cable'] },
  { id: 'install', label: '포설·단말 공사비', unit: '배', get: () => 1, set: (e, v) => (e.installScale = v), on: (e) => e.install.include, keys: ['total', 'capex'] },
  { id: 'trench', label: '트렌치 단가', unit: '원/m', get: (e) => e.trenchCost, set: (e, v) => (e.trenchCost = v), on: (e) => e.includeTrench, keys: ['total', 'capex'] },
  { id: 'stationFixed', label: '수배전반 1대 고정비', unit: '백만원', get: (e) => e.stationFixed, set: (e, v) => (e.stationFixed = v), on: (e) => e.includeStation, keys: ['total', 'capex'] },
  { id: 'xfmr', label: '변압기 등 용량 비례분', unit: '원/kVA', get: (e) => e.transformerPerKva, set: (e, v) => (e.transformerPerKva = v), on: (e) => e.includeStation, keys: ['total', 'capex'] },
  {
    // 22.9kV 안과 33kV 안이 함께 있을 때만 뜻이 있다. 0% 부터 10배까지 본다(손익분기 할증을 찾으려고)
    id: 'equip33',
    label: '33kV 설비 할증',
    unit: '%',
    get: (e) => e.equip33Pct,
    set: (e, v) => (e.equip33Pct = v),
    on: (e) => e.includeStation,
    need: (runs) => runs.some((r) => r.summary.costModel.hv) && runs.some((r) => !r.summary.costModel.hv),
    lo: 0,
    hi: 10,
    keys: ['total', 'capex'],
  },
  { id: 'energy', label: '전력 판매 단가', unit: '원/kWh', get: (e) => e.energyPrice, set: (e, v) => (e.energyPrice = v), on: (e) => e.includeLoss, keys: ['total'] },
];

/**
 * 가정 하나를 위아래로 움직였을 때 최적안이 언제 바뀌는지 찾는다.
 * 설계는 기준 단가에서 정한 그대로 두므로, 단가에 따라 설계 자체가 달라지는 선택지
 * (비용 최적 인버터 위치, 경제 굵기)의 변화는 반영하지 않는다.
 * @returns {{ baseRun:number, rows:object[] }|null} 목적값이 단가와 무관하면 null
 */
export function sensitivity(res, baseEcon) {
  const key = { total: 'total', capex: 'capex', cable: 'cable' }[res.objective];
  if (!key || res.best < 0) return null;
  const feas = [];
  res.runs.forEach((r, i) => {
    if (r.feasible && r.summary.costModel) feas.push(i);
  });
  if (feas.length < 2) return null;
  const valueOf = (i, econ) => recost(res.runs[i].summary.costModel, econ)[key];
  const bestUnder = (econ) => {
    let bi = -1;
    let bv = Infinity;
    for (const i of feas) {
      const v = valueOf(i, econ);
      if (v < bv - 1e-3) {
        bv = v;
        bi = i;
      }
    }
    return bi;
  };
  // 같은 방식(계수로 재계산)으로 구한 기준 최적. 반올림 탓에 순위표의 1위와 동률로 갈릴 수 있다.
  let base = res.best;
  if (Math.abs(valueOf(bestUnder(baseEcon), baseEcon) - valueOf(res.best, baseEcon)) > 1e3) base = bestUnder(baseEcon);
  const isBase = (econ) => valueOf(base, econ) <= valueOf(bestUnder(econ), econ) + 1e3; // 1,000원 안쪽은 동률
  const diff = (i) => res.dims.filter((d) => res.runs[i].choice[d.id] !== res.runs[base].choice[d.id]).map((d) => ({ label: d.label, from: d.names[String(res.runs[base].choice[d.id])], to: d.names[String(res.runs[i].choice[d.id])] }));

  const rows = [];
  const feasRuns = feas.map((i) => res.runs[i]);
  for (const f of SENS_FACTORS) {
    if (!f.keys.includes(key) || !f.on(baseEcon)) continue;
    if (f.need && !f.need(feasRuns)) continue;
    const v0 = f.get(baseEcon);
    if (!(v0 > 0)) continue;
    const loM = f.lo == null ? 0.2 : f.lo;
    const hiM = f.hi == null ? 5 : f.hi;
    const at = (mult) => {
      const e = clone(baseEcon);
      f.set(e, v0 * mult);
      return e;
    };
    // 기준(1배)에서 한쪽으로 8%씩 움직이다가 1위가 바뀌면 그 사이를 이분법으로 좁힌다. 범위 끝도 확인한다.
    const flip = (dir) => {
      let prev = 1;
      for (let step = 0; step < 200; step++) {
        let m = dir < 0 ? prev / 1.08 : prev * 1.08;
        let last = false;
        if (dir < 0 && (m <= loM || m < 0.02)) {
          m = loM;
          last = true;
        } else if (dir > 0 && m >= hiM) {
          m = hiM;
          last = true;
        }
        if (!isBase(at(m))) {
          let lo = prev;
          let hi = m;
          for (let t = 0; t < 40; t++) {
            const mid = (lo + hi) / 2;
            if (isBase(at(mid))) lo = mid;
            else hi = mid;
          }
          const run = bestUnder(at(hi));
          return { mult: hi, value: v0 * hi, run, changed: diff(run) };
        }
        if (last) return null;
        prev = m;
      }
      return null;
    };
    const regret = (mult) => {
      const e = at(mult);
      return valueOf(base, e) - valueOf(bestUnder(e), e);
    };
    // 가정이 절반·두 배가 됐는데도 기준 최적안을 그대로 밀고 갔을 때의 손해
    rows.push({ id: f.id, label: f.label, unit: f.unit, base: v0, lo: loM, hi: hiM, low: flip(-1), high: flip(1), regretHalf: regret(0.5), regretDouble: regret(2) });
  }
  return { baseRun: base, objective: key, rows };
}
