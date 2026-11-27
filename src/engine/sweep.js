// 변수 하나(또는 둘)를 바꿔 가며 같은 시나리오를 반복 계산한다.

import { clone, setPath } from './defaults.js';
import { evaluate, summarize } from './evaluate.js';

/**
 * @param base 기준 시나리오
 * @param axis {{path?:string, apply?:(p:object, v:any)=>void, values:any[]}} 가로축 변수
 * @param series 나눠 볼 변수(같은 형식). 없으면 한 줄.
 * @param cache evaluate 캐시
 * @param onStep (done, total) 진행 콜백. Promise 를 돌려주면 기다린다(화면 갱신용).
 * @returns {Promise<{axis:object, series:object|null, rows:{x:any, s:any, summary:object, params:object}[]}>}
 */
export async function runSweep(base, axis, series, cache, onStep) {
  const hasSeries = !!(series && series.values && series.values.length);
  const sVals = hasSeries ? series.values : [null];
  const total = sVals.length * axis.values.length;
  const rows = [];
  let done = 0;
  for (const sv of sVals) {
    for (const xv of axis.values) {
      const p = clone(base);
      if (hasSeries) applyValue(p, series, sv);
      applyValue(p, axis, xv);
      // 스윕에서는 수동으로 옮긴 수배전반 위치를 쓰지 않는다(수가 바뀌면 의미가 없어진다).
      p.station = { ...p.station, overrides: {} };
      const r = evaluate(p, cache);
      rows.push({ x: xv, s: sv, summary: summarize(r), params: p });
      done++;
      if (onStep) await onStep(done, total);
    }
  }
  return { axis, series: hasSeries ? series : null, rows };
}

/** path 를 'a.b|c.d' 처럼 | 로 이으면 같은 값을 여러 경로에 넣는다. apply 가 있으면 그것을 쓴다. */
export function applyValue(p, variable, value) {
  if (typeof variable.apply === 'function') variable.apply(p, value);
  else for (const one of variable.path.split('|')) setPath(p, one, value);
}
