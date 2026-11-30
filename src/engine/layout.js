// 부지 안에 구조물(테이블)을 배치한다.
// 테이블은 동서로 길게 놓이고, 남북으로 일정 피치의 행을 이룬다.
// 남북 도로 사이의 띠를 '밴드', 동서 도로 사이의 묶음을 '블록'이라 부른다.

import { bboxOf, ensureCCW, polygonArea, rectInside, rectTouchesPolygon } from './geometry.js';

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

/**
 * @returns {{
 *   poly:number[][], bbox:object, area:number, dims:object,
 *   tables:{x0:number,x1:number,y:number,band:number,col:number,row:number,block:number}[],
 *   roadsV:number[], roadsH:number[], targetTables:number, fitTables:number
 * }}
 */
export function buildLayout(p) {
  const d = tableDims(p);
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
