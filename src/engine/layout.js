// 부지 안에 구조물(테이블)을 배치한다.
// 테이블은 동서로 길게 놓이고, 남북으로 일정 피치의 행을 이룬다.
// 남북 도로 사이의 띠를 '밴드', 동서 도로 사이의 묶음을 '블록'이라 부른다.

import { bboxOf, ensureCCW, polygonArea, rectInside, rectTouchesPolygon } from './geometry.js';
import { buildDrawingLayout, getDrawing } from './drawing.js';

/** 모듈·구조물 치수와 스트링 용량 */
export function tableDims(p) {
  const M = p.module;
  const T = p.table;
  const L = p.layout;
  const tiers = Math.max(1, Math.round(T.tiers));
  const along = Math.ceil((T.modulesPerString * T.stringsPerTable) / tiers);
  const portrait = T.orientation !== 'landscape';
  const mAlong = portrait ? M.width : M.length; // 구조물 길이 방향 모듈 치수
  const mUp = portrait ? M.length : M.width; // 경사 방향 모듈 치수
  const gap = 0.02;
  const tableLen = along * mAlong + (along - 1) * gap;
  const slant = tiers * mUp + (tiers - 1) * gap;
  const tableDepth = slant * Math.cos((L.tilt * Math.PI) / 180);
  const stringKwp = (T.modulesPerString * M.watt) / 1000;
  const tableKwp = stringKwp * T.stringsPerTable;
  const bandW = L.tablesPerBand * tableLen + (L.tablesPerBand - 1) * L.tableGap;
  const blockH = L.rowsPerBlock * L.rowPitch;
  // 한 스트링이 구조물 위에서 차지하는 길이(리턴 케이블 산정용)
  const stringSpan = (T.modulesPerString / Math.max(1, Math.round(tiers / T.stringsPerTable) || 1)) * mAlong;
  return {
    along,
    tableLen,
    slant,
    tableDepth,
    stringKwp,
    tableKwp,
    bandW,
    blockH,
    stringSpan: Math.min(tableLen, stringSpan),
    stringVmp: T.modulesPerString * M.vmp,
    gcr: slant / L.rowPitch,
  };
}

/** 목표 용량이 꼭 들어가는 직사각형 부지를 만든다. */
function autoRect(p, d, nTables) {
  const L = p.layout;
  const cellW = d.bandW + L.roadWidth;
  const aspect = Math.min(6, Math.max(0.15, Number(p.site.aspect) || 1.5));
  const areaPerTable = (cellW / L.tablesPerBand) * L.rowPitch * (1 + L.roadWidth / d.blockH);
  const area = nTables * areaPerTable;
  const nb = Math.max(1, Math.round(Math.sqrt(area * aspect) / cellW));
  const perRow = nb * L.tablesPerBand;
  const rows = Math.ceil(nTables / perRow);
  const nBlocks = Math.ceil(rows / L.rowsPerBlock);
  const innerW = nb * d.bandW + (nb - 1) * L.roadWidth;
  const innerH = rows * L.rowPitch + (nBlocks - 1) * L.roadWidth;
  const sb = L.setback;
  return [
    [0, 0],
    [innerW + 2 * sb, 0],
    [innerW + 2 * sb, innerH + 2 * sb],
    [0, innerH + 2 * sb],
  ];
}

/** 도면에서 읽은 배치로 계산하는 경우인지(그 배치가 등록되어 있어야 한다 → drawing.js) */
export function drawingMode(p) {
  return p.site.mode === 'drawing' && !!getDrawing(p.site.drawing);
}

/** 단위 발전소로 나눈 단지를 필지(경지정리 구획)로 나눠 배치하는 경우인지 */
export function parcelMode(p) {
  if (drawingMode(p)) return false; // 도면에서 읽은 배치는 그 자리 그대로 놓는다
  return p.station.plants > 0 && p.layout.parcel !== false && !(p.site.mode === 'polygon' && Array.isArray(p.site.polygon) && p.site.polygon.length >= 3);
}

/** 스트링 n 개만 얹은 구조물의 길이(필지의 마지막 구조물은 스트링이 덜 얹힐 수 있다) */
function tableLenFor(p, n) {
  const T = p.table;
  const tiers = Math.max(1, Math.round(T.tiers));
  const along = Math.ceil((T.modulesPerString * n) / tiers);
  const mAlong = T.orientation !== 'landscape' ? p.module.width : p.module.length;
  return along * mAlong + (along - 1) * 0.02;
}

/**
 * 필지 하나의 크기·간격과 거기 놓을 구조물 수.
 *  strings 발전소 하나의 스트링 수 · need 그만큼 얹는 데 필요한 구조물 수 · cap 필지에 놓을 수 있는 구조물 수 · per 실제로 놓는 수
 *  w·h 필지 크기(어레이 + 사방 경계 이격) · bund·road·drain 필지 사이에 놓이는 둑·농로(+용수로)·배수로의 폭
 */
export function parcelSpec(p, d = tableDims(p)) {
  const L = p.layout;
  const N = Math.max(1, Math.round(p.station.plants));
  const spt = p.table.stringsPerTable;
  const strings = Math.max(1, Math.round((L.dcMWp * 1000) / d.stringKwp / N));
  const need = Math.ceil(strings / spt);
  // 필지 안 어레이의 크기: 정해 준 값이 없으면(0) 가로 약 100 m 에서 시작해 세로가 150 m 를 넘지 않게 가로를 늘리고, 세로는 구조물이 다 들어가게 잡는다
  let cols = Math.max(0, Math.round(Number(L.parcelTables) || 0));
  if (!cols) {
    cols = Math.max(1, Math.min(60, Math.round(100 / (d.tableLen + L.tableGap))));
    while (cols < 60 && Math.ceil(need / cols) * L.rowPitch > 150) cols++;
  }
  const rows = Math.max(0, Math.round(Number(L.parcelRows) || 0)) || Math.ceil(need / cols);
  const cap = cols * rows;
  const per = Math.min(need, cap);
  const margin = Math.max(0, Number(L.parcelMargin) || 0);
  return {
    N,
    strings,
    need,
    cap,
    per,
    fitStrings: per === need ? strings : per * spt, // 필지 하나에 실제로 얹는 스트링 수
    cols,
    rows,
    margin,
    w: cols * d.tableLen + (cols - 1) * L.tableGap + 2 * margin,
    h: rows * L.rowPitch + 2 * margin,
    // 행마다 행 간격 하나씩의 땅을 차지하므로(면적 = 모듈 면적 ÷ 지면피복률), 남북 양 끝에는 경계 이격 말고도 행 사이 띄움이 반씩 남는다
    rowGap: Math.max(0, L.rowPitch - d.tableDepth),
    bund: Math.max(0, Number(L.bundWidth) || 0),
    road: Math.max(0, Number(L.farmRoadWidth) || 0),
    drain: Math.max(0, Number(L.drainWidth) || 0),
    roadsNS: L.parcelRoads === 'ns',
  };
}

/**
 * 필지로 나눈 배치: 필지를 격자로 늘어놓고 필지마다 같은 수의 구조물을 남쪽 행부터 채운다.
 *  - 필지 사이 틈은 모두 케이블이 지나는 길이다. 농로·수로가 뻗은 방향의 틈에는 농로(+용수로)와 배수로가 번갈아 오고
 *    (필지의 한쪽 끝은 농로, 반대쪽 끝은 배수로), 다른 방향의 틈은 이웃 필지와의 둑이다.
 *  - 빠진 필지(parcelSkip)는 건너뛰고 그다음 자리에 놓는다. 그래서 빠진 만큼 격자가 북쪽으로 늘어난다.
 *  - 부지면적은 필지 면적의 합이다(농로·수로는 남의 땅이므로 넣지 않는다).
 */
function buildParcelLayout(p, d) {
  const L = p.layout;
  const sp = parcelSpec(p, d);
  const spt = p.table.stringsPerTable;
  const strip = (i) => (i % 2 === 1 ? { kind: 'road', w: sp.road } : { kind: 'drain', w: sp.drain });
  const bund = { kind: 'bund', w: sp.bund };
  const gapV = (k) => (sp.roadsNS ? strip(k) : bund); // 열 k-1 과 k 사이(남북으로 뻗은 틈)
  const gapH = (j) => (sp.roadsNS ? bund : strip(j)); // 행 j-1 과 j 사이(동서로 뻗은 틈)

  // 가로로 늘어놓는 필지 수: 정해 준 값이 있으면 그대로, 없으면 부지 가로세로비에 가까운 수 가운데 빈 자리가 가장 적은 것
  let nb = Math.max(0, Math.round(Number(L.parcelCols) || 0));
  if (!nb) {
    const meanStrip = (sp.road + sp.drain) / 2;
    const cellW = sp.w + (sp.roadsNS ? meanStrip : sp.bund);
    const cellH = sp.h + (sp.roadsNS ? sp.bund : meanStrip);
    const aspect = Math.min(6, Math.max(0.15, Number(p.site.aspect) || 1.5));
    const ideal = Math.sqrt((aspect * sp.N * cellH) / cellW);
    let bestEmpty = Infinity;
    let bestDist = Infinity;
    for (const c of [Math.round(ideal) - 1, Math.round(ideal), Math.round(ideal) + 1]) {
      const n = Math.max(1, Math.min(sp.N, c));
      const empty = Math.ceil(sp.N / n) * n - sp.N;
      const dist = Math.abs(n - ideal);
      if (empty < bestEmpty || (empty === bestEmpty && dist < bestDist)) {
        nb = n;
        bestEmpty = empty;
        bestDist = dist;
      }
    }
  }
  nb = Math.max(1, Math.min(400, nb));

  // 자리를 남쪽 줄부터 서 → 동으로 채운다
  const skip = new Set((Array.isArray(L.parcelSkip) ? L.parcelSkip : []).map((q) => `${q[0]},${q[1]}`));
  const cells = [];
  let placed = 0;
  let nBlocks = 0;
  const maxRows = Math.ceil((sp.N + skip.size) / nb);
  for (let j = 0; placed < sp.N && j < maxRows; j++) {
    nBlocks = j + 1;
    for (let k = 0; k < nb; k++) {
      const state = skip.has(`${k},${j}`) ? 'skip' : placed < sp.N ? 'on' : 'empty';
      cells.push({ k, j, state, id: state === 'on' ? placed++ : -1 });
    }
  }

  // 바깥 테두리(케이블이 돌아갈 수 있는 외곽 길)는 맨 바깥 필지 너머에 있는 틈의 가운데 선이다.
  // 맨 바깥 줄 너머에도 같은 차례로 농로나 배수로가 있고(필지마다 한쪽 끝은 농로, 반대쪽은 배수로), 둑 쪽으로는 이웃 땅과의 둑이 있다.
  const half = (g) => Math.max(0.5, g.w / 2);
  const xs = [half(gapV(0))];
  for (let k = 1; k < nb; k++) xs.push(xs[k - 1] + sp.w + gapV(k).w);
  const ys = [half(gapH(0))];
  for (let j = 1; j < nBlocks; j++) ys.push(ys[j - 1] + sp.h + gapH(j).w);
  const W = xs[nb - 1] + sp.w + half(gapV(nb));
  const H = ys[nBlocks - 1] + sp.h + half(gapH(nBlocks));
  const poly = [
    [0, 0],
    [W, 0],
    [W, H],
    [0, H],
  ];

  const stepX = d.tableLen + L.tableGap;
  // 발전소의 스트링 수가 구조물 단위로 떨어지지 않으면 마지막 구조물에는 남은 스트링만 얹는다
  const lastN = sp.per === sp.need ? sp.strings - (sp.need - 1) * spt : spt;
  const lastLen = lastN === spt ? d.tableLen : tableLenFor(p, lastN);
  const tables = [];
  const parcels = [];
  const skipped = [];
  const empties = [];
  for (const c of cells) {
    const x0 = xs[c.k];
    const y0 = ys[c.j];
    const rect = { k: c.k, j: c.j, x0, y0, x1: x0 + sp.w, y1: y0 + sp.h };
    if (c.state === 'skip') skipped.push(rect);
    else if (c.state === 'empty') empties.push(rect);
    else {
      parcels.push({ id: c.id, ...rect, tables: sp.per });
      for (let t = 0; t < sp.per; t++) {
        const r = Math.floor(t / sp.cols);
        const cc = t % sp.cols;
        const last = t === sp.per - 1;
        const tx0 = x0 + sp.margin + cc * stepX;
        tables.push({ x0: tx0, x1: tx0 + (last ? lastLen : d.tableLen), y: y0 + sp.margin + (r + 0.5) * L.rowPitch, band: c.k, col: cc, row: c.j * sp.rows + r, block: c.j, cell: c.id, n: last ? lastN : spt });
      }
    }
  }

  // 틈(둑·농로·배수로)의 목록: 필지 사이의 것과 맨 바깥 것(edge). 케이블이 지나는 길로는 필지 사이의 것과 바깥 테두리를 쓴다.
  const on = new Set(parcels.map((c) => `${c.k},${c.j}`));
  const used = (k, j) => on.has(`${k},${j}`);
  // 길이는 발전소가 놓인 필지에 맞닿은 구간만 센다(빠진 필지와 남는 자리만 낀 구간은 뺀다)
  const stripLen = { bund: 0, road: 0, drain: 0 };
  const stripsV = [];
  for (let k = 0; k <= nb; k++) {
    const g = gapV(k);
    stripsV.push({ at: k < nb ? xs[k] - g.w / 2 : xs[nb - 1] + sp.w + g.w / 2, w: g.w, kind: g.kind, edge: k === 0 || k === nb });
    for (let j = 0; j < nBlocks; j++) {
      if (!used(k - 1, j) && !used(k, j)) continue;
      stripLen[g.kind] += sp.h + (j + 1 < nBlocks && (used(k - 1, j + 1) || used(k, j + 1)) ? gapH(j + 1).w : 0);
    }
  }
  const stripsH = [];
  for (let j = 0; j <= nBlocks; j++) {
    const g = gapH(j);
    stripsH.push({ at: j < nBlocks ? ys[j] - g.w / 2 : ys[nBlocks - 1] + sp.h + g.w / 2, w: g.w, kind: g.kind, edge: j === 0 || j === nBlocks });
    for (let k = 0; k < nb; k++) {
      if (!used(k, j - 1) && !used(k, j)) continue;
      stripLen[g.kind] += sp.w + (k + 1 < nb && (used(k + 1, j - 1) || used(k + 1, j)) ? gapV(k + 1).w : 0);
    }
  }

  // 케이블이 지나지 못하는 둑: 양쪽이 모두 발전소가 놓이지 않은 자리(빠진 필지·남는 자리)인 구간은 남의 땅 사이라 길로 쓰지 않는다.
  // 농로·배수로는 공공시설이라 그대로 지나고, 한쪽이라도 발전소가 놓인 필지면 그 필지 안쪽으로 지난다고 본다.
  // 끊는 구간은 그 둑을 가로지르는 농로·배수로의 가운데 선에서 다음 가운데 선까지다(맨 바깥 줄에서는 부지 테두리까지).
  const crossH = (j) => (j <= 0 ? 0 : j >= nBlocks ? H : stripsH[j].at);
  const crossV = (k) => (k <= 0 ? 0 : k >= nb ? W : stripsV[k].at);
  const roadCutsV = []; // roadsV 와 같은 차례
  for (let k = 1; k < nb; k++) {
    const cuts = [];
    if (!sp.roadsNS) for (let j = 0; j < nBlocks; j++) if (!used(k - 1, j) && !used(k, j)) cuts.push([crossH(j), crossH(j + 1)]);
    roadCutsV.push(cuts);
  }
  const roadCutsH = []; // roadsH 와 같은 차례
  for (let j = 1; j < nBlocks; j++) {
    const cuts = [];
    if (sp.roadsNS) for (let k = 0; k < nb; k++) if (!used(k, j - 1) && !used(k, j)) cuts.push([crossV(k), crossV(k + 1)]);
    roadCutsH.push(cuts);
  }

  // 울타리: 둑으로만 나뉜 이웃 필지끼리는 한 울타리로 묶고, 농로·배수로(남의 땅)로 갈린 묶음마다 따로 두른다.
  // 묶음 = 농로·수로 방향으로 끊기지 않고 이어진 필지들. 울타리 = Σ 2 × (묶음 길이 + 필지의 다른 변)
  let fence = 0;
  for (const c of parcels) {
    const prev = sp.roadsNS ? `${c.k},${c.j - 1}` : `${c.k - 1},${c.j}`;
    if (on.has(prev)) continue; // 묶음의 첫 필지에서만 센다
    let n = 1;
    while (on.has(sp.roadsNS ? `${c.k},${c.j + n}` : `${c.k + n},${c.j}`)) n++;
    const run = n * (sp.roadsNS ? sp.h : sp.w) + (n - 1) * sp.bund;
    fence += 2 * (run + (sp.roadsNS ? sp.w : sp.h));
  }

  return {
    poly,
    holes: [],
    bbox: bboxOf(poly),
    area: parcels.length * sp.w * sp.h,
    dims: d,
    tables,
    roadsV: stripsV.filter((g) => !g.edge).map((g) => g.at),
    roadsH: stripsH.filter((g) => !g.edge).map((g) => g.at),
    roadCutsV,
    roadCutsH,
    stripsV,
    stripsH,
    stripLen,
    nBands: nb,
    nBlocks,
    targetTables: sp.N * sp.need,
    fitTables: sp.N * sp.per,
    strings: parcels.length * sp.fitStrings,
    parcels,
    skipped,
    empties,
    parcel: sp,
    fence,
  };
}

/**
 * @returns {{
 *   poly:number[][], bbox:object, area:number, dims:object,
 *   tables:{x0:number,x1:number,y:number,band:number,col:number,row:number,block:number}[],
 *   roadsV:number[], roadsH:number[], targetTables:number, fitTables:number
 * }}
 */
export function buildLayout(p) {
  const d = tableDims(p);
  if (drawingMode(p)) return buildDrawingLayout(p, d, getDrawing(p.site.drawing));
  if (parcelMode(p)) return buildParcelLayout(p, d);
  const L = p.layout;
  const targetTables = Math.max(1, Math.round((L.dcMWp * 1000) / d.tableKwp));
  const custom = p.site.mode === 'polygon' && Array.isArray(p.site.polygon) && p.site.polygon.length >= 3;
  const poly = custom ? ensureCCW(p.site.polygon) : autoRect(p, d, targetTables);
  // 제외 구역(저수지·철탑·건물 등)은 사용자 부지에서만 쓴다
  const holes = custom ? (p.site.holes || []).filter((h) => h.length >= 3).map((h) => ensureCCW(h)) : [];
  const holeBoxes = holes.map((h) => bboxOf(h));
  const bb = bboxOf(poly);
  const sb = L.setback;
  const x0 = bb.minX + sb;
  const y0 = bb.minY + sb;
  const cellW = d.bandW + L.roadWidth;
  const cellH = d.blockH + L.roadWidth;
  const stepX = d.tableLen + L.tableGap;
  const half = d.tableDepth / 2;
  const eps = 1e-6;

  let nBands = 0;
  while (x0 + nBands * cellW + d.tableLen <= bb.maxX - sb + eps) nBands++;
  let nBlocks = 0;
  while (y0 + nBlocks * cellH + L.rowPitch <= bb.maxY - sb + eps) nBlocks++;
  nBands = Math.max(1, nBands);
  nBlocks = Math.max(1, nBlocks);

  const isRect = !custom;
  const tables = [];
  for (let j = 0; j < nBlocks; j++) {
    for (let r = 0; r < L.rowsPerBlock; r++) {
      const yc = y0 + j * cellH + (r + 0.5) * L.rowPitch;
      if (yc + half > bb.maxY - sb + eps) break;
      for (let k = 0; k < nBands; k++) {
        const bx = x0 + k * cellW;
        for (let c = 0; c < L.tablesPerBand; c++) {
          const tx0 = bx + c * stepX;
          const tx1 = tx0 + d.tableLen;
          if (tx1 > bb.maxX - sb + eps) break;
          if (!isRect && !rectInside(poly, tx0, yc - half, tx1, yc + half, sb)) continue;
          let blocked = false;
          for (let hi = 0; hi < holes.length && !blocked; hi++) {
            const hb = holeBoxes[hi];
            if (tx1 < hb.minX - sb || tx0 > hb.maxX + sb || yc + half < hb.minY - sb || yc - half > hb.maxY + sb) continue;
            blocked = rectTouchesPolygon(holes[hi], tx0, yc - half, tx1, yc + half, sb);
          }
          if (blocked) continue;
          tables.push({ x0: tx0, x1: tx1, y: yc, band: k, col: c, row: j * L.rowsPerBlock + r, block: j });
        }
      }
    }
  }
  const fitTables = tables.length;
  // 자동 직사각형은 항상 목표 용량에 맞추고, 사용자 부지는 옵션에 따른다.
  if ((isRect || p.site.capToTarget) && tables.length > targetTables) tables.length = targetTables;

  const roadsV = [];
  for (let k = 1; k < nBands; k++) roadsV.push(x0 + k * cellW - L.roadWidth / 2);
  const roadsH = [];
  for (let j = 1; j < nBlocks; j++) roadsH.push(y0 + j * cellH - L.roadWidth / 2);

  return {
    poly,
    holes,
    bbox: bb,
    area: Math.max(0, Math.abs(polygonArea(poly)) - holes.reduce((sum, h) => sum + Math.abs(polygonArea(h)), 0)),
    dims: d,
    tables,
    roadsV,
    roadsH,
    nBands,
    nBlocks,
    targetTables,
    fitTables,
  };
}
