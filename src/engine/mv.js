// 22.9kV 집전 피더 구성: 수배전반들을 변전소까지 어떤 순서로 묶을지 정한다.
//
//  - radial: 수배전반마다 변전소까지 단독 회선
//  - chain : 피더 용량 한도 안에서 수배전반을 직렬로 잇는다(끝은 열려 있음)
//  - loop  : 직렬로 이은 뒤 끝을 다시 변전소로 되돌린다(어느 쪽에서도 전체 부하 공급)

export function routeCost(r, d0, d, closed) {
  if (r.length === 0) return 0;
  let c = d0[r[0]];
  for (let i = 0; i + 1 < r.length; i++) c += d[r[i]][r[i + 1]];
  if (closed) c += d0[r[r.length - 1]];
  return c;
}

export function totalCost(routes, d0, d, closed) {
  let c = 0;
  for (const r of routes) c += routeCost(r, d0, d, closed);
  return c;
}

/**
 * @param o {{ d0:number[], d:number[][], load:number[], cap:number, topology:string }}
 *   d0[i] = 변전소~수배전반 i 거리, d[i][j] = 수배전반 간 거리, load = 수배전반 용량, cap = 피더 한도
 * @returns {number[][]} 피더별 수배전반 순서(변전소에서 가까운 쪽부터)
 */
export function designFeeders(o) {
  const { d0, d, load, cap, topology } = o;
  const n = d0.length;
  if (n === 0) return [];
  if (topology === 'radial') return d0.map((_, i) => [i]);
  const closed = topology === 'loop';

  // 1) 탐욕 병합: 두 피더를 이어 붙였을 때 줄어드는 길이가 가장 큰 쌍부터 합친다.
  let routes = d0.map((_, i) => [i]);
  let loads = load.slice();
  let inner = new Array(n).fill(0);
  const cost = (k) => {
    const r = routes[k];
    return d0[r[0]] + inner[k] + (closed ? d0[r[r.length - 1]] : 0);
  };
  for (;;) {
    let best = null;
    for (let a = 0; a < routes.length; a++) {
      const A = routes[a];
      const aEnds = [A[0], A[A.length - 1]];
      for (let b = a + 1; b < routes.length; b++) {
        if (loads[a] + loads[b] > cap + 1e-9) continue;
        const B = routes[b];
        const bEnds = [B[0], B[B.length - 1]];
        const before = cost(a) + cost(b);
        for (let ia = 0; ia < 2; ia++) {
          for (let ib = 0; ib < 2; ib++) {
            const eA = aEnds[ia];
            const eB = bEnds[ib];
            const oA = aEnds[1 - ia];
            const oB = bEnds[1 - ib];
            const depot = closed ? d0[oA] + d0[oB] : Math.min(d0[oA], d0[oB]);
            const after = inner[a] + inner[b] + d[eA][eB] + depot;
            const saving = before - after;
            if (saving > 1e-6 && (!best || saving > best.saving)) best = { a, b, ia, ib, saving };
          }
        }
      }
    }
    if (!best) break;
    const { a, b, ia, ib } = best;
    const A = ia === 1 ? routes[a] : routes[a].slice().reverse(); // eA 가 끝에 오도록
    const B = ib === 0 ? routes[b] : routes[b].slice().reverse(); // eB 가 앞에 오도록
    let merged = A.concat(B);
    const link = d[A[A.length - 1]][B[0]];
    if (!closed && d0[merged[merged.length - 1]] < d0[merged[0]]) merged = merged.reverse();
    const newInner = inner[a] + inner[b] + link;
    const newLoad = loads[a] + loads[b];
    routes = routes.filter((_, k) => k !== a && k !== b);
    loads = loads.filter((_, k) => k !== a && k !== b);
    inner = inner.filter((_, k) => k !== a && k !== b);
    routes.push(merged);
    loads.push(newLoad);
    inner.push(newInner);
  }

  // 2) 지역 탐색: 구간 뒤집기(2-opt), 한 곳 옮기기, 서로 맞바꾸기
  const loadOf = (r) => r.reduce((s, i) => s + load[i], 0);
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 100) {
    improved = false;
    for (const r of routes) {
      for (let i = 0; i < r.length - 1; i++) {
        for (let j = i + 1; j < r.length; j++) {
          const before = routeCost(r, d0, d, closed);
          reverseRange(r, i, j);
          if (routeCost(r, d0, d, closed) < before - 1e-6) improved = true;
          else reverseRange(r, i, j);
        }
      }
    }
    for (let a = 0; a < routes.length; a++) {
      for (let i = 0; i < routes[a].length; i++) {
        const x = routes[a][i];
        let done = false;
        for (let b = 0; b < routes.length && !done; b++) {
          if (a !== b && loadOf(routes[b]) + load[x] > cap + 1e-9) continue;
          const src = routes[a];
          const without = src.slice(0, i).concat(src.slice(i + 1));
          const base = a === b ? without : routes[b];
          const before = routeCost(src, d0, d, closed) + (a === b ? 0 : routeCost(routes[b], d0, d, closed));
          for (let j = 0; j <= base.length; j++) {
            if (a === b && j === i) continue;
            const cand = base.slice(0, j).concat([x], base.slice(j));
            const after = routeCost(cand, d0, d, closed) + (a === b ? 0 : routeCost(without, d0, d, closed));
            if (after < before - 1e-6) {
              if (a === b) routes[a] = cand;
              else {
                routes[a] = without;
                routes[b] = cand;
              }
              improved = true;
              done = true;
              break;
            }
          }
        }
        if (done) i = -1; // 경로가 바뀌었으니 이 피더를 처음부터 다시 본다
        if (routes[a].length === 0) break;
      }
    }
    routes = routes.filter((r) => r.length > 0);
    for (let a = 0; a < routes.length; a++) {
      for (let b = a + 1; b < routes.length; b++) {
        for (let i = 0; i < routes[a].length; i++) {
          for (let j = 0; j < routes[b].length; j++) {
            const x = routes[a][i];
            const y = routes[b][j];
            if (loadOf(routes[a]) - load[x] + load[y] > cap + 1e-9) continue;
            if (loadOf(routes[b]) - load[y] + load[x] > cap + 1e-9) continue;
            const before = routeCost(routes[a], d0, d, closed) + routeCost(routes[b], d0, d, closed);
            routes[a][i] = y;
            routes[b][j] = x;
            const after = routeCost(routes[a], d0, d, closed) + routeCost(routes[b], d0, d, closed);
            if (after < before - 1e-6) improved = true;
            else {
              routes[a][i] = x;
              routes[b][j] = y;
            }
          }
        }
      }
    }
  }
  // 열린 피더는 변전소에 가까운 끝에서 시작하게 맞춘다.
  if (!closed) {
    for (const r of routes) if (d0[r[r.length - 1]] < d0[r[0]]) r.reverse();
  }
  routes.sort((r1, r2) => d0[r1[0]] - d0[r2[0]]);
  return routes;
}

function reverseRange(r, i, j) {
  while (i < j) {
    const t = r[i];
    r[i] = r[j];
    r[j] = t;
    i++;
    j--;
  }
}
