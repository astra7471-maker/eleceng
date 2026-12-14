// 스트링을 현장 기기(스트링 인버터 또는 접속반) 단위로 묶는다.
//
// 밴드를 테이블 w 개 폭의 세로 띠로 나누고, 띠를 따라 남↔북으로 지그재그로 훑으면서
// 스트링을 순서대로 끊어 묶는다. 한 묶음이 '가로 w 테이블 × 세로 여러 행'의 뭉친
// 덩어리가 되어 DC 스트링 케이블이 짧아진다.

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

/**
 * @returns {{ K:number, stripW:number, groups:{id:number, strings:number, tables:{t:number,n:number}[], cx:number, cy:number, cell?:number}[], tableGroup:Int32Array }}
 */
export function buildGroups(p, layout) {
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
