// 스트링을 현장 기기(스트링 인버터 또는 접속반) 단위로 묶는다.
//
// 밴드를 테이블 w 개 폭의 세로 띠로 나누고, 띠를 따라 남↔북으로 지그재그로 훑으면서
// 스트링을 순서대로 끊어 묶는다. 한 묶음이 '가로 w 테이블 × 세로 여러 행'의 뭉친
// 덩어리가 되어 DC 스트링 케이블이 짧아진다.

const LOAD_MAX = 1.25; // 떨어진 구역에 대수를 나눌 때 한 대에 걸리는 스트링이 평균의 이 배를 넘으면 몰린 것으로 본다(evaluate.js 의 경고와 같은 문턱)

/** 기기 1대에 물리는 스트링 수 */
export function stringsPerDevice(p, dims) {
  if (p.inverter.type === 'central') return Math.max(1, Math.round(p.inverter.combinerStrings));
  return Math.max(1, Math.round((p.inverter.ratedKw * p.inverter.dcAcRatio) / dims.stringKwp));
}

/**
 * 필지로 나눈 배치: 필지마다 그 안의 스트링을 그 필지의 기기(인버터 또는 접속반)에 고르게 나눈다.
 * 기기 수는 스트링 인버터면 필지마다 (전체 대수 ÷ 발전소 수), 접속반이면 스트링 수 ÷ 접속반당 스트링.
 */
function buildParcelGroups(p, layout) {
  const { tables, dims } = layout;
  const spt = p.table.stringsPerTable;
  const central = p.inverter.type === 'central';
  const byCell = new Map();
  tables.forEach((T, i) => {
    if (!byCell.has(T.cell)) byCell.set(T.cell, []);
    byCell.get(T.cell).push(i);
  });
  const K0 = stringsPerDevice(p, dims);
  const fixed = central ? 0 : Math.round(Number(p.inverter.count) || 0);
  const perCell = fixed > 0 ? Math.max(1, Math.round(fixed / Math.max(1, byCell.size))) : 0;
  const groups = [];
  const tableGroup = new Int32Array(tables.length).fill(-1);
  let K = 1;
  for (const [cell, list] of byCell) {
    // 행을 따라 남쪽부터 차례로 끊는다(행이 바뀔 때마다 방향을 뒤집어 묶음이 뭉치게 한다)
    list.sort((a, b) => tables[a].row - tables[b].row || (tables[a].row % 2 === 0 ? tables[a].col - tables[b].col : tables[b].col - tables[a].col));
    const nOf = (t) => tables[t].n || spt; // 그 구조물에 얹힌 스트링 수(마지막 구조물은 덜 얹힐 수 있다)
    let total = 0;
    for (const t of list) total += nOf(t);
    const nG = Math.max(1, Math.min(total, perCell || Math.ceil(total / K0)));
    K = Math.max(K, Math.ceil(total / nG));
    let oi = 0;
    let left = list.length ? nOf(list[0]) : 0;
    let assigned = 0;
    for (let g = 0; g < nG; g++) {
      const want = Math.round(((g + 1) * total) / nG) - assigned;
      const grp = { id: groups.length, strings: 0, tables: [], cx: 0, cy: 0, cell };
      let need = want;
      while (need > 0 && oi < list.length) {
        const take = Math.min(need, left);
        const t = list[oi];
        grp.tables.push({ t, n: take });
        if (tableGroup[t] < 0 || take * 2 > nOf(t)) tableGroup[t] = grp.id;
        need -= take;
        left -= take;
        grp.strings += take;
        if (left === 0) {
          oi++;
          left = oi < list.length ? nOf(list[oi]) : 0;
        }
      }
      assigned += grp.strings;
      let sx = 0;
      let sy = 0;
      for (const m of grp.tables) {
        const T = tables[m.t];
        sx += ((T.x0 + T.x1) / 2) * m.n;
        sy += T.y * m.n;
      }
      grp.cx = grp.strings ? sx / grp.strings : 0;
      grp.cy = grp.strings ? sy / grp.strings : 0;
      if (grp.strings > 0) groups.push(grp);
    }
  }
  return { K, stripW: layout.parcel.cols, groups, tableGroup, byCell: true };
}

/** 묶음의 중심(스트링 수로 가중) */
function centre(grp, tables) {
  let sx = 0;
  let sy = 0;
  for (const m of grp.tables) {
    const T = tables[m.t];
    sx += ((T.x0 + T.x1) / 2) * m.n;
    sy += T.y * m.n;
  }
  grp.cx = grp.strings ? sx / grp.strings : 0;
  grp.cy = grp.strings ? sy / grp.strings : 0;
}

/**
 * 도면 배치의 한 구역을 훑는 순서. 구획(도로로 갈린 묶음)을 폭 stripM 의 띠로 나누고, 띠의 끝에서 가장 가까운 다음 띠로
 * 넘어가며 남↔북으로 지그재그로 훑는다. 구획이 격자로 놓여 있지 않아도 이웃한 띠끼리 차례로 이어진다.
 * 띠는 통로와 나란하게 자른다(줄 끝이 줄마다 밀린 배치에서는 비스듬하다): 가로 자리를 편 좌표(x − sx)로 본다.
 */
function zoneChain(leaves, tables, stripM) {
  const units = [];
  for (const ids of leaves) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const t of ids) {
      if (tables[t].x0 - tables[t].sx < lo) lo = tables[t].x0 - tables[t].sx;
      if (tables[t].x1 - tables[t].sx > hi) hi = tables[t].x1 - tables[t].sx;
    }
    const nS = Math.max(1, Math.round((hi - lo) / stripM));
    const w = (hi - lo) / nS || 1;
    const buckets = Array.from({ length: nS }, () => []);
    const mid = (t) => (tables[t].x0 + tables[t].x1) / 2 - tables[t].sx;
    for (const t of ids) buckets[Math.min(nS - 1, Math.max(0, Math.floor((mid(t) - lo) / w)))].push(t);
    for (const b of buckets) {
      if (!b.length) continue;
      b.sort((p, q) => tables[p].row - tables[q].row || tables[p].x0 - tables[q].x0);
      units.push({ ids: b, x: b.reduce((s, t) => s + mid(t), 0) / b.length, y0: tables[b[0]].y, y1: tables[b[b.length - 1]].y });
    }
  }
  const chain = [];
  const used = new Uint8Array(units.length);
  let px = Infinity;
  let py = Infinity;
  for (const u of units) {
    // 서남쪽 끝에서 시작한다
    if (u.x + u.y0 < px + py) {
      px = u.x;
      py = u.y0;
    }
  }
  for (let k = 0; k < units.length; k++) {
    let best = -1;
    let bestD = Infinity;
    let fromTop = false;
    for (let i = 0; i < units.length; i++) {
      if (used[i]) continue;
      const u = units[i];
      const dx = Math.abs(u.x - px);
      const d0 = dx + Math.abs(u.y0 - py);
      const d1 = dx + Math.abs(u.y1 - py);
      if (Math.min(d0, d1) < bestD) {
        bestD = Math.min(d0, d1);
        best = i;
        fromTop = d1 < d0;
      }
    }
    used[best] = 1;
    const u = units[best];
    if (fromTop) {
      // 북쪽 끝에서 들어가 남쪽으로: 줄 순서만 뒤집는다(줄 안에서는 서 → 동 그대로)
      const rev = u.ids.slice().sort((p, q) => tables[q].row - tables[p].row || tables[p].x0 - tables[q].x0);
      chain.push(...rev);
    } else chain.push(...u.ids);
    px = u.x;
    py = fromTop ? u.y0 : u.y1;
  }
  return chain;
}

/** 두 구조물 사이의 빈 거리(평면) */
function tableGap(A, B) {
  const dx = Math.max(0, Math.max(A.x0, B.x0) - Math.min(A.x1, B.x1));
  const dy = Math.max(0, Math.abs(A.y - B.y) - (A.d + B.d) / 2);
  return Math.hypot(dx, dy);
}

/**
 * 함께 묶인 구역들을 이어 훑는 순서: 한 구역을 다 훑은 자리에서 가장 가까운 구역으로 넘어간다(가까운 쪽 끝에서 시작하게 방향을 뒤집는다).
 * 어느 구역에서 시작하느냐에 따라 길이가 달라지므로 여러 곳에서 시작해 보고 가장 짧은 것을 쓴다.
 */
function joinChains(chains, tables) {
  if (chains.length < 2) return chains[0] || [];
  const at = (t) => [(tables[t].x0 + tables[t].x1) / 2, tables[t].y];
  const ends = chains.map((c) => [at(c[0]), at(c[c.length - 1])]);
  let best = null;
  for (let first = 0; first < Math.min(chains.length, 40); first++) {
    for (const side of [0, 1]) {
      const order = [[first, side]]; // side 1: 거꾸로 훑는다
      const used = new Set([first]);
      let here = ends[first][1 - side];
      let len = 0;
      while (order.length < chains.length && !(best && len >= best.len)) {
        let pick = null;
        for (let i = 0; i < chains.length; i++) {
          if (used.has(i)) continue;
          for (const k of [0, 1]) {
            const d = Math.hypot(here[0] - ends[i][k][0], here[1] - ends[i][k][1]);
            if (!pick || d < pick.d) pick = { i, k, d };
          }
        }
        used.add(pick.i);
        order.push([pick.i, pick.k]);
        here = ends[pick.i][1 - pick.k];
        len += pick.d;
      }
      if (order.length === chains.length && !(best && len >= best.len)) best = { order, len };
    }
  }
  return best.order.flatMap(([i, k]) => (k ? chains[i].slice().reverse() : chains[i]));
}

/**
 * 정해진 대수 N 을 떨어진 구역들에 나눈다. 한 대씩 준 뒤 대당 스트링이 가장 많은 구역부터 한 대씩 더 준다(가장 많이 걸린 기기의 부담이 가장 작아진다).
 * 구역이 많아 그렇게는 한 대에 몰리면(대당 평균의 LOAD_MAX 배를 넘음, 또는 대수가 구역보다 적음) 스트링이 한 대 몫에 못 미치는
 * 구역부터 가장 가까운 구역과 묶어 기기를 함께 쓰게 하고 다시 나눈다.
 * @param areas [{ chain: 훑는 순서의 구조물 번호, strings }]
 * @returns [{ chain, n: 기기 수 }]
 */
function shareDevices(areas, N, tables) {
  const each = areas.reduce((s, A) => s + A.strings, 0) / N;
  let list = areas.map((A) => ({ chains: [A.chain], strings: A.strings }));
  for (;;) {
    const small = list.reduce((a, b) => (b.strings < a.strings ? b : a));
    if (list.length <= N) {
      const count = list.map(() => 1);
      for (let rest = N - list.length; rest > 0; rest--) {
        let most = 0;
        for (let k = 1; k < list.length; k++) if (list[k].strings / count[k] > list[most].strings / count[most]) most = k;
        count[most]++;
      }
      const load = list.reduce((m, A, k) => Math.max(m, Math.ceil(A.strings / count[k])), 0);
      if (load <= Math.max(Math.ceil(each), LOAD_MAX * each) || small.strings >= each || list.length === 1) {
        return list.map((A, k) => ({ chain: joinChains(A.chains, tables), n: Math.min(count[k], A.strings) }));
      }
    }
    let near = null;
    let gap = Infinity;
    for (const B of list) {
      if (B === small) continue;
      for (const a of small.chains) for (const b of B.chains) for (const s of a) for (const t of b) {
        const d = tableGap(tables[s], tables[t]);
        if (d < gap) {
          gap = d;
          near = B;
        }
      }
    }
    near.chains.push(...small.chains);
    near.strings += small.strings;
    list = list.filter((A) => A !== small);
  }
}

/**
 * 도면에서 읽은 배치: 구조물마다 얹힌 스트링 수(tables[t].n)가 다르고, 구획이 격자로 놓여 있지 않다.
 * 구역(떨어진 덩어리)마다 기기 수를 스트링 수에 비례해 나누고, 구역 안에서는 zoneChain 의 순서대로 고르게 끊는다.
 * 스트링이 구역을 넘나들지는 않는다(대수가 정해져 있어 한 대에 몰릴 때만 가까운 구역끼리 묶는다 → shareDevices).
 */
function buildDrawingGroups(p, layout) {
  const { tables, dims, zones } = layout;
  const total = layout.strings;
  const fixed = p.inverter.type === 'central' ? 0 : Math.round(Number(p.inverter.count) || 0);
  const nFixed = fixed > 0 ? Math.max(1, Math.min(fixed, total || 1)) : 0;
  const K0 = nFixed ? Math.max(1, Math.ceil(total / nFixed)) : stringsPerDevice(p, dims);
  const nGroups = nFixed || Math.max(1, Math.ceil(total / K0));
  const wired = tables.reduce((s, T) => s + (T.n > 0 ? 1 : 0), 0);
  const perTable = total / Math.max(1, wired);
  const step = dims.tableLen + p.layout.tableGap;
  const pitch = layout.drawing.pitch || p.layout.rowPitch;
  const stripW = Math.max(1, Math.round(Math.sqrt((K0 / Math.max(perTable, 1e-9)) * (pitch / step))));
  const chains = zones.map((z) => zoneChain(z.blocks, tables, stripW * step));

  // 구역별 기기 수. 떨어진 구역끼리는 기기를 함께 쓰지 않는 것으로 보고 구역마다 필요한 만큼(스트링 수 ÷ 대당 스트링 수, 올림) 둔다.
  // 대수가 정해져 있으면(인버터 대수 지정) 그 대수를 구역에 나눈다(shareDevices)
  const live = zones.map((z, i) => i).filter((i) => zones[i].strings > 0);
  let parts;
  if (live.length <= 1) parts = [{ chain: [].concat(...chains), n: nGroups }];
  else if (!nFixed) parts = live.map((i) => ({ chain: chains[i], n: Math.max(1, Math.ceil(zones[i].strings / K0)) }));
  else parts = shareDevices(live.map((i) => ({ chain: chains[i], strings: zones[i].strings })), nGroups, tables);

  const groups = [];
  const tableGroup = new Int32Array(tables.length).fill(-1);
  let K = 1;
  for (const part of parts) {
    const chain = part.chain.filter((t) => tables[t].n > 0);
    const sum = chain.reduce((s, t) => s + tables[t].n, 0);
    let oi = 0;
    let left = chain.length ? tables[chain[0]].n : 0;
    let assigned = 0;
    for (let g = 0; g < part.n; g++) {
      const want = Math.round(((g + 1) * sum) / part.n) - assigned;
      const grp = { id: groups.length, strings: 0, tables: [], cx: 0, cy: 0 };
      let need = want;
      while (need > 0 && oi < chain.length) {
        const take = Math.min(need, left);
        const t = chain[oi];
        grp.tables.push({ t, n: take });
        if (tableGroup[t] < 0 || take * 2 > tables[t].n) tableGroup[t] = grp.id;
        need -= take;
        left -= take;
        grp.strings += take;
        if (left === 0) {
          oi++;
          left = oi < chain.length ? tables[chain[oi]].n : 0;
        }
      }
      assigned += grp.strings;
      if (grp.strings > 0) {
        centre(grp, tables);
        groups.push(grp);
        if (grp.strings > K) K = grp.strings;
      }
    }
    // 스트링을 매기지 못한 구조물(모듈이 이웃 구조물의 스트링에 들어간 것)은 훑는 순서로 바로 앞 구조물의 기기에 딸린 것으로 그린다
    let prev = -1;
    for (const t of part.chain) {
      if (tableGroup[t] >= 0) prev = tableGroup[t];
      else if (prev >= 0) tableGroup[t] = prev;
    }
  }
  return { K, stripW, groups, tableGroup };
}

/**
 * @returns {{ K:number, stripW:number, groups:{id:number, strings:number, tables:{t:number,n:number}[], cx:number, cy:number, cell?:number}[], tableGroup:Int32Array }}
 */
export function buildGroups(p, layout) {
  if (layout.drawing) return buildDrawingGroups(p, layout);
  if (layout.parcels) return buildParcelGroups(p, layout);
  const { tables, dims } = layout;
  const spt = p.table.stringsPerTable;
  const totalStrings = tables.length * spt;
  // 스트링 인버터 대수가 정해져 있으면(inverter.count) 그 대수에 스트링을 고르게 나눈다.
  // 정격으로 나눈 스트링 수를 반올림하면 대수가 용량 기준 대수와 몇 대씩 어긋나기 때문이다.
  const fixed = p.inverter.type === 'central' ? 0 : Math.round(Number(p.inverter.count) || 0);
  const nFixed = fixed > 0 ? Math.max(1, Math.min(fixed, totalStrings || 1)) : 0;
  const K = nFixed ? Math.max(1, Math.ceil(totalStrings / nFixed)) : stringsPerDevice(p, dims);
  const tablesPerGroup = K / spt;
  const pitchRatio = p.layout.rowPitch / (dims.tableLen + p.layout.tableGap);
  const stripW = Math.min(p.layout.tablesPerBand, Math.max(1, Math.round(Math.sqrt(tablesPerGroup * pitchRatio))));
  const nStrips = Math.ceil(p.layout.tablesPerBand / stripW);

  const order = tables.map((_, i) => i);
  const stripOf = (t) => t.band * nStrips + Math.floor(t.col / stripW);
  order.sort((a, b) => {
    const A = tables[a];
    const B = tables[b];
    const ga = stripOf(A);
    const gb = stripOf(B);
    if (ga !== gb) return ga - gb;
    if (A.row !== B.row) return ga % 2 === 0 ? A.row - B.row : B.row - A.row;
    return A.col - B.col;
  });

  const nGroups = nFixed || Math.max(1, Math.ceil(totalStrings / K));
  const groups = [];
  const tableGroup = new Int32Array(tables.length).fill(-1);
  let oi = 0; // order 상의 현재 테이블
  let left = tables.length ? spt : 0; // 현재 테이블에 남은 스트링
  let assigned = 0;
  for (let g = 0; g < nGroups; g++) {
    // 기기별 스트링 수를 고르게 나눈다(차이는 1 이하).
    const want = Math.round(((g + 1) * totalStrings) / nGroups) - assigned;
    const grp = { id: g, strings: 0, tables: [], cx: 0, cy: 0 };
    let need = want;
    while (need > 0 && oi < order.length) {
      const take = Math.min(need, left);
      const t = order[oi];
      grp.tables.push({ t, n: take });
      if (tableGroup[t] < 0 || take * 2 > spt) tableGroup[t] = g;
      need -= take;
      left -= take;
      grp.strings += take;
      if (left === 0) {
        oi++;
        left = spt;
      }
    }
    assigned += grp.strings;
    let sx = 0;
    let sy = 0;
    for (const m of grp.tables) {
      const T = tables[m.t];
      sx += ((T.x0 + T.x1) / 2) * m.n;
      sy += T.y * m.n;
    }
    grp.cx = grp.strings ? sx / grp.strings : 0;
    grp.cy = grp.strings ? sy / grp.strings : 0;
    if (grp.strings > 0) groups.push(grp);
  }
  return { K, stripW, groups, tableGroup };
}
