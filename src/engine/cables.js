// 케이블 대표값 DB 와 굵기 선정.
//
// 허용전류·저항은 IEC 60364-5-52, EN 50618, IEC 60228 표와 국내 제조사 공개 자료에서 가져온
// 대표값이다(계열마다 ref·note 에 기준 조건과 한계를 적었다). 개념설계 비교용이므로 실제
// 설계에는 해당 제조사 자료로 확인해야 한다. 값은 1회선 기준이고, 다조 포설·온도·토양
// 보정은 시나리오의 '저감계수'로 한꺼번에 곱한다.

const CU_DENSITY = 8.89; // g/cm³ → 1 mm² × 1 m = 8.89 g
const AL_DENSITY = 2.7;

function rows(sizes, cols) {
  return sizes.map((s, i) => {
    const amp = {};
    for (const k of Object.keys(cols)) {
      if (k === 'r20' || k === 'x' || k === 'std' || k === 'est') continue;
      amp[k] = cols[k][i];
    }
    return {
      s,
      r20: cols.r20[i],
      x: cols.x ? cols.x[i] : 0,
      amp,
      std: cols.std ? cols.std.includes(s) : true, // 한전 표준 굵기 여부(22.9kV)
      est: cols.est ? cols.est.includes(s) : false, // 허용전류가 추정·외삽값인 굵기
    };
  });
}

/**
 * 케이블 계열. sizes[].amp 는 포설 방식별 기준 허용전류(A, 1회선).
 * ref 는 그 기준 조건, note 는 값의 출처와 한계.
 * @type {Record<string, any>}
 */
export const CABLE_FAMILIES = {
  'pv-cu': {
    id: 'pv-cu',
    label: 'PV DC 1.5kV H1Z2Z2-K 1C (주석도금 동)',
    short: 'H1Z2Z2-K',
    use: ['dcString'],
    material: 'Cu',
    neutralFrac: 0,
    price: { m: 0.2, a: 250, b: 30 },
    installs: { air: '기중 단독', adj: '표면 2조 인접' },
    ref: 'EN 50618 표 A.3 · 주위 60℃, 도체 120℃',
    note: '도체저항은 IEC 60228 Class 5(주석도금) 20℃ 최대값.',
    sizes: rows([4, 6, 10, 16, 25, 35], {
      r20: [5.09, 3.39, 1.95, 1.24, 0.795, 0.565],
      air: [55, 70, 98, 132, 176, 218],
      adj: [44, 57, 79, 107, 142, 176],
      est: [25, 35],
    }),
  },
  'dc-fcv-cu': {
    id: 'dc-fcv-cu',
    label: 'DC 1.5kV F-CV 1C (동)',
    short: 'F-CV DC',
    use: ['dcString'],
    material: 'Cu',
    neutralFrac: 0,
    price: { m: 0.15, a: 220, b: 26 },
    installs: { air: '기중', duct: '지중 관로', direct: '직매' },
    ref: 'IEC 60364-5-52 표 B.52.3·B.52.12 · XLPE 90℃, 2부하도체',
    note: '국내 F-CV 1.5kV DC 전용 허용전류표는 확인하지 못해 IEC 표 값을 썼다.',
    sizes: rows([4, 6, 10, 16, 25, 35], {
      r20: [4.61, 3.08, 1.83, 1.15, 0.727, 0.524],
      air: [49, 63, 86, 115, 149, 185],
      duct: [43, 53, 71, 91, 116, 139],
      direct: [46, 58, 77, 100, 129, 155],
    }),
  },
  'lv-cu': {
    id: 'lv-cu',
    label: '0.6/1kV F-CV · TFR-CV 1C (동)',
    short: 'TFR-CV',
    use: ['lv', 'dcMain'],
    material: 'Cu',
    neutralFrac: 0,
    price: { m: 0.15, a: 300, b: 12 },
    installs: { duct: '지중 관로(D1)', direct: '직매(D2)', air: '기중 트레이' },
    ref: 'IEC 60364-5-52 표 B.52.5·B.52.12 · XLPE 90℃, 3부하도체, 지중 20℃·2.5 K·m/W',
    note: '400㎟ 이상의 지중 허용전류는 IEC 표 범위 밖이라 외삽한 값이다.',
    sizes: rows([16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300, 400, 500, 630], {
      r20: [1.15, 0.727, 0.524, 0.387, 0.268, 0.193, 0.153, 0.124, 0.0991, 0.0754, 0.0601, 0.047, 0.0366, 0.0283],
      x: [0.1, 0.097, 0.094, 0.091, 0.088, 0.086, 0.084, 0.084, 0.083, 0.082, 0.081, 0.08, 0.079, 0.078],
      duct: [75, 96, 115, 135, 167, 197, 223, 251, 281, 324, 365, 427, 477, 533],
      direct: [84, 107, 129, 153, 188, 226, 257, 287, 324, 375, 419, 490, 547, 612],
      air: [100, 135, 169, 207, 268, 328, 383, 444, 510, 607, 703, 823, 946, 1088],
      est: [400, 500, 630],
    }),
  },
  'lv-al': {
    id: 'lv-al',
    label: '0.6/1kV TFR-CV/AL 1C (알루미늄)',
    short: 'TFR-CV/AL',
    use: ['lv', 'dcMain'],
    material: 'Al',
    neutralFrac: 0,
    price: { m: 0.15, a: 300, b: 12 },
    installs: { duct: '지중 관로(D1)', direct: '직매(D2)', air: '기중 트레이' },
    ref: 'IEC 60364-5-52 표 B.52.5·B.52.13 · XLPE 90℃, 3부하도체, 지중 20℃·2.5 K·m/W',
    note: '400㎟ 이상의 지중 허용전류는 IEC 표 범위 밖이라 외삽한 값이다.',
    sizes: rows([16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300, 400, 500, 630], {
      r20: [1.91, 1.2, 0.868, 0.641, 0.443, 0.32, 0.253, 0.206, 0.164, 0.125, 0.1, 0.0778, 0.0605, 0.0469],
      x: [0.1, 0.097, 0.094, 0.091, 0.088, 0.086, 0.084, 0.084, 0.083, 0.082, 0.081, 0.08, 0.079, 0.078],
      duct: [59, 75, 90, 106, 130, 154, 174, 197, 220, 253, 286, 335, 376, 422],
      direct: [64, 82, 98, 117, 144, 172, 197, 220, 250, 290, 326, 381, 426, 477],
      air: [77, 103, 129, 159, 206, 253, 296, 343, 395, 471, 547, 633, 729, 840],
      est: [400, 500, 630],
    }),
  },
  'mv-cu': {
    id: 'mv-cu',
    label: '22.9kV CNCV-W · FR-CNCO-W 1C (동)',
    short: 'CNCV-W',
    use: ['mv'],
    material: 'Cu',
    neutralFrac: 1 / 3,
    price: { m: 0.15, a: 6000, b: 25 },
    installs: { duct: '지중 관로', direct: '직매(추정)' },
    ref: '제조사 자료 · 관로 1공 3조 삼각배열 1회선, 지중 25℃·1.0 K·m/W, 도체 90℃',
    note: '한전 표준 굵기는 60·200·325·600㎟. 직매 값은 공개 자료를 찾지 못해 관로 값의 1.1배로 잡았다. 리액턴스는 325·600㎟ 한전 선로정수를 기준으로 보간했다.',
    sizes: rows([60, 100, 150, 200, 250, 325, 400, 500, 600], {
      r20: [0.305, 0.183, 0.122, 0.0915, 0.0739, 0.0568, 0.0462, 0.0369, 0.0308],
      x: [0.18, 0.17, 0.165, 0.158, 0.154, 0.149, 0.142, 0.135, 0.128],
      duct: [220, 287, 354, 408, 448, 496, 531, 557, 579],
      direct: [242, 316, 389, 449, 493, 546, 584, 613, 637],
      std: [60, 200, 325, 600],
    }),
  },
  'mv-al': {
    id: 'mv-al',
    label: '22.9kV TR-CNCE-W/AL 1C (알루미늄)',
    short: 'TR-CNCE-W/AL',
    use: ['mv'],
    material: 'Al',
    neutralFrac: 1 / 3,
    price: { m: 0.15, a: 6000, b: 25 },
    installs: { duct: '지중 관로(추정)', direct: '직매(추정)' },
    ref: '동 도체 관로 값에 도전율 차이(약 0.78배)를 적용한 추정',
    note: '표준 굵기 95·240·400㎟(ES-6145-0026). 허용전류는 공개 자료를 찾지 못한 추정값이므로 제조사 자료로 확인해야 한다.',
    sizes: rows([95, 240, 400], {
      r20: [0.32, 0.125, 0.0778],
      x: [0.17, 0.155, 0.142],
      duct: [215, 340, 415],
      direct: [237, 374, 457],
      est: [95, 240, 400],
    }),
  },
};

export const CABLE_CATEGORIES = {
  dcString: { label: 'DC 스트링', short: 'DC', conductors: 2 },
  dcMain: { label: 'DC 간선', short: 'DC 간선', conductors: 2 },
  lv: { label: '저압 AC', short: 'LV', conductors: 3 },
  mv: { label: '22.9kV', short: 'MV', conductors: 3 },
};

export function familyOf(id, category) {
  const f = CABLE_FAMILIES[id];
  if (f && (!category || f.use.includes(category))) return f;
  for (const k of Object.keys(CABLE_FAMILIES)) {
    if (CABLE_FAMILIES[k].use.includes(category)) return CABLE_FAMILIES[k];
  }
  return f || CABLE_FAMILIES['lv-cu'];
}

export function familiesFor(category) {
  return Object.values(CABLE_FAMILIES).filter((f) => f.use.includes(category));
}

export function ampacityOf(sz, install) {
  const a = sz.amp[install];
  if (a != null) return a;
  const first = Object.keys(sz.amp)[0];
  return first ? sz.amp[first] : 0;
}

/** 계열이 지원하는 포설 방식 가운데 하나로 맞춘다. */
export function installOf(fam, install) {
  return fam.installs && fam.installs[install] ? install : Object.keys(fam.installs || { duct: '' })[0];
}

/** 단심 케이블 1 m 의 금속 질량 (kg). 동심 중성선은 동으로 본다. */
export function metalKgPerM(fam, s) {
  const neutralCu = (fam.neutralFrac || 0) * s * CU_DENSITY * 1e-3;
  if (fam.material === 'Al') return { cu: neutralCu, al: s * AL_DENSITY * 1e-3 };
  return { cu: s * CU_DENSITY * 1e-3 + neutralCu, al: 0 };
}

/**
 * 단심 케이블 1 m 단가 (원). 금속 시세에 가공비·절연 재료비를 얹은 추정식이고,
 * 사용자가 굵기별 단가를 직접 넣으면 그 값을 쓴다.
 */
export function unitPrice(fam, s, econ, overrides) {
  const key = `${fam.id}|${s}`;
  if (overrides && Number.isFinite(Number(overrides[key])) && overrides[key] !== '' && overrides[key] !== null) {
    return Number(overrides[key]);
  }
  const kg = metalKgPerM(fam, s);
  const metal = kg.cu * econ.cuPrice + kg.al * econ.alPrice;
  return Math.round(metal * (1 + fam.price.m) + fam.price.a + fam.price.b * s);
}

export function resistanceAt(r20, material, tempC) {
  const alpha = material === 'Al' ? 0.00403 : 0.00393;
  return r20 * (1 + alpha * (tempC - 20));
}

/**
 * 회로 하나를 특정 굵기·병렬 수로 포설했을 때의 전압강하와 손실.
 * @param c {{I:number, L:number, V:number, kind:'dc'|'ac3', pf?:number}}  I 는 운전전류, L 은 편도 길이 (m)
 */
export function circuitPerformance(c, fam, sz, n, tempC) {
  const R = (resistanceAt(sz.r20, fam.material, tempC) * c.L) / 1000 / n;
  const X = ((sz.x || 0) * c.L) / 1000 / n;
  let vd;
  let loss;
  if (c.kind === 'dc') {
    vd = 2 * c.I * R;
    loss = 2 * c.I * c.I * R;
  } else {
    const pf = c.pf == null ? 1 : c.pf;
    const sin = Math.sqrt(Math.max(0, 1 - pf * pf));
    vd = Math.sqrt(3) * c.I * (R * pf + X * sin);
    loss = 3 * c.I * c.I * R;
  }
  return { vd, vdPct: (vd / c.V) * 100, lossW: loss };
}

// 같은 회로를 여러 조로 나눠 포설할 때의 추가 저감(관로 0.25 m 이격 기준, IEC 60364-5-52 표 B.52.19 수준)
const PARALLEL_FACTOR = [1, 1, 0.9, 0.8, 0.75, 0.7, 0.7, 0.65, 0.65, 0.6, 0.6, 0.6, 0.6];
export function parallelFactor(n) {
  return PARALLEL_FACTOR[Math.min(Math.max(1, n), PARALLEL_FACTOR.length - 1)];
}
// 병렬 사용 전선의 최소 굵기 (KEC 123: 동 50㎟, 알루미늄 70㎟ 이상)
export const PARALLEL_MIN_SIZE = { Cu: 50, Al: 70 };

/**
 * 굵기 선정.
 *  - min  : 허용전류와 전압강하를 만족하는 가장 가는 굵기. 한 조로 안 될 때만 병렬 수를 늘린다.
 *  - econ : 케이블비 + 손실비(현재가치)가 가장 작은 조합. 병렬 조합까지 모두 비교한다.
 *  - fixed: 굵기를 고정하고 필요한 만큼만 병렬로 늘린다.
 * @param c {{I:number, Idesign:number, L:number, V:number, kind:'dc'|'ac3', pf?:number}}
 * @param spec 시나리오의 케이블 구분별 설정 (mode, size, minSize, maxParallel, install, derate, vdLimit, stdOnly)
 * @param ctx {{tempC:number, price:(s:number)=>number, lossValue:number}}  lossValue = 피크 손실 1 W 의 현재가치 (원)
 */
export function sizeCircuit(c, fam, spec, ctx) {
  const conductors = c.kind === 'dc' ? 2 : 3;
  const maxN = Math.max(1, spec.maxParallel | 0);
  const parMin = PARALLEL_MIN_SIZE[fam.material] || 50;
  const evalOne = (sz, n) => {
    const perf = circuitPerformance(c, fam, sz, n, ctx.tempC);
    const amp = ampacityOf(sz, spec.install) * spec.derate * n * parallelFactor(n);
    const price = ctx.price(sz.s);
    return {
      s: sz.s,
      n,
      amp,
      vdPct: perf.vdPct,
      lossW: perf.lossW,
      okAmp: amp >= c.Idesign - 1e-9,
      okVd: perf.vdPct <= spec.vdLimit + 1e-9,
      unitPrice: price,
      cost: price * n * conductors * c.L,
    };
  };
  const better = (e, cur) => !cur || e.okAmp > cur.okAmp || (e.okAmp === cur.okAmp && e.vdPct < cur.vdPct);

  if (spec.mode === 'fixed') {
    const sz = fam.sizes.find((z) => z.s >= spec.size - 1e-9) || fam.sizes[fam.sizes.length - 1];
    let pick = null;
    for (let n = 1; n <= maxN; n++) {
      if (n > 1 && sz.s < parMin) break;
      const e = evalOne(sz, n);
      if (e.okAmp && e.okVd) return e;
      if (better(e, pick)) pick = e;
    }
    return pick;
  }

  const econ = spec.mode === 'econ';
  let best = null;
  let bestScore = Infinity;
  let fallback = null;
  for (let n = 1; n <= maxN; n++) {
    for (const sz of fam.sizes) {
      if (sz.s < spec.minSize - 1e-9) continue;
      if (spec.stdOnly && !sz.std) continue;
      if (n > 1 && sz.s < parMin) continue;
      const e = evalOne(sz, n);
      if (e.okAmp && e.okVd) {
        if (!econ) return e; // 병렬 수가 적은 쪽, 그 안에서 가는 쪽부터 보므로 처음 만족하는 것이 답
        const score = e.cost * (1 + 0.1 * (n - 1)) + e.lossW * ctx.lossValue;
        if (score < bestScore - 1e-9) {
          bestScore = score;
          best = e;
        }
      } else if (better(e, fallback)) {
        fallback = e;
      }
    }
  }
  return best || fallback || evalOne(fam.sizes[fam.sizes.length - 1], 1);
}

/** 손실 1 W(피크 기준)가 사업 기간 동안 만드는 비용의 현재가치 (원/W) */
export function lossValuePerW(econ) {
  const r = econ.discount / 100;
  const n = econ.years;
  const pvFactor = r > 0 ? (1 - Math.pow(1 + r, -n)) / r : n;
  return (econ.lossHours / 1000) * econ.energyPrice * pvFactor;
}
