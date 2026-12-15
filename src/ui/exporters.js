// 결과 내보내기: 회로별 케이블 스케줄(CSV)과 배선도(DXF)

import { CABLE_CATEGORIES, familyOf } from '../engine/index.js';
import { stationName } from './mapview.js';

/** 회로별 케이블 스케줄. 저압·DC 간선은 기기마다, 내부망(22.9kV)은 구간마다, DC 스트링은 기기별 요약. */
export function scheduleRows(r) {
  const p = r.params;
  const col = r.collector;
  const colName = CABLE_CATEGORIES[col].label;
  const colFam = familyOf(p.cables[col].family, col);
  const mvFam = familyOf(p.cables.mv.family, 'mv');
  const dev = col === 'dcMain' ? '접속반' : '인버터';
  const rows = [['구분', '회로', '출발', '도착', '케이블', '굵기(㎟)', '병렬(조)', '설계전류(A)', '회로 길이(m)', '같은 트렌치 회선', '다조 저감계수', '전압강하(%)', '비고']];
  for (const d of r.devices) {
    if (!(d.colLen > 0)) continue;
    rows.push([colName, `${dev} ${d.id + 1}`, `${dev} ${d.id + 1}`, stationName(d.station), colFam.short, d.colSize, d.colN, d.colI.toFixed(0), d.colLen.toFixed(1), d.colGroup, d.colGf.toFixed(2), d.vdCol.toFixed(2), `스트링 ${d.strings}개`]);
  }
  for (const g of r.mvSegs) {
    const from = g.from < 0 ? 'S/S' : stationName(g.from);
    const to = g.to < 0 ? 'S/S' : stationName(g.to);
    rows.push([r.mvName, `F${g.feeder + 1}-${g.k + 1}`, from, to, mvFam.short, g.size, g.parallel, g.Idesign.toFixed(0), g.oneWay.toFixed(1), g.inBank, g.gf.toFixed(2), g.vdPct.toFixed(3), `${(g.kvaDesign / 1000).toFixed(2)} MVA`]);
  }
  for (const d of r.devices) {
    rows.push(['DC 스트링', `${dev} ${d.id + 1} 의 스트링 ${d.strings}회로`, '어레이', r.atStation ? stationName(d.station) : `${dev} ${d.id + 1}`, familyOf(p.cables.dcString.family, 'dcString').short, '', '', (1.25 * p.module.isc).toFixed(1), (d.dcLen / Math.max(1, d.strings)).toFixed(1), '', '', d.vdDc.toFixed(2), `평균 길이 · 최장 ${d.dcMax.toFixed(1)} m`]);
  }
  return rows;
}

/**
 * 배선도를 DXF(R12 ASCII)로. 단위는 m, 원점은 부지 좌표 그대로.
 * 도면에서 읽은 배치면 그 도면의 좌표와 단위로 되돌려 적고, 레이어 이름 앞에 PV_ 를 붙인다(그 도면에 겹쳐 붙여도 제자리에 앉고 레이어가 섞이지 않게).
 * @param full true 면 구조물과 DC 스트링 경로까지, false 면 부지·도로·집전·내부망·기기만
 */
export function toDxf(r, full = true) {
  const out = [];
  const w = (code, value) => out.push(String(code), String(value));
  const n = (v) => (Math.round(v * 1000) / 1000).toString();
  const tf = (r.site.drawing && r.site.drawing.tf) || null;
  const pre = tf ? 'PV_' : '';
  const [cos, sin] = tf ? [Math.cos(tf[2]), Math.sin(tf[2])] : [1, 0];
  const at = (x, y) => (tf ? [tf[0] + tf[3] * (x * cos - y * sin), tf[1] + tf[3] * (x * sin + y * cos)] : [x, y]);
  const LAYERS = [
    ['SITE', 7],
    ['ROAD', 8],
    ['PARCEL', 32],
    ['PARCEL_OUT', 8],
    ['BUND', 42],
    ['DRAIN', 140],
    ['TABLE', 9],
    ['DC', 5],
    ['COLLECTOR', 30],
    ['MV', 3],
    ['DEVICE', 7],
    ['STATION', 7],
    ['SUBSTATION', 1],
    ['LABEL', 7],
  ];
  w(0, 'SECTION');
  w(2, 'TABLES');
  w(0, 'TABLE');
  w(2, 'LAYER');
  w(70, LAYERS.length);
  for (const [name, color] of LAYERS) {
    w(0, 'LAYER');
    w(2, pre + name);
    w(70, 0);
    w(62, color);
    w(6, 'CONTINUOUS');
  }
  w(0, 'ENDTAB');
  w(0, 'ENDSEC');
  w(0, 'SECTION');
  w(2, 'ENTITIES');
  const line = (layer, x1, y1, x2, y2) => {
    const a = at(x1, y1);
    const b = at(x2, y2);
    w(0, 'LINE');
    w(8, pre + layer);
    w(10, n(a[0]));
    w(20, n(a[1]));
    w(11, n(b[0]));
    w(21, n(b[1]));
  };
  const text = (layer, x, y, hgt, str) => {
    const a = at(x, y);
    w(0, 'TEXT');
    w(8, pre + layer);
    w(10, n(a[0]));
    w(20, n(a[1]));
    w(40, n(tf ? hgt * tf[3] : hgt));
    w(1, str);
    if (tf) w(50, n((tf[2] * 180) / Math.PI));
  };
  const box = (layer, x, y, half) => {
    line(layer, x - half, y - half, x + half, y - half);
    line(layer, x + half, y - half, x + half, y + half);
    line(layer, x + half, y + half, x - half, y + half);
    line(layer, x - half, y + half, x - half, y - half);
  };

  // 부지 경계와 제외 구역 둘레
  for (const ring of [r.site.poly, ...(r.site.holes || []), ...(r.site.more || [])]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      line('SITE', a[0], a[1], b[0], b[1]);
    }
  }
  const bb = r.site.bbox;
  if (r.site.parcels) {
    // 필지로 나눈 배치: 필지 사이 틈(둑·농로·배수로)은 양쪽 가장자리 선으로, 필지는 사각형으로, 빠진 필지는 사각형에 X 표로
    const layerOf = { bund: 'BUND', road: 'ROAD', drain: 'DRAIN' };
    for (const g of r.site.stripsV) for (const x of g.w > 0 ? [g.at - g.w / 2, g.at + g.w / 2] : [g.at]) line(layerOf[g.kind], x, bb.minY, x, bb.maxY);
    for (const g of r.site.stripsH) for (const y of g.w > 0 ? [g.at - g.w / 2, g.at + g.w / 2] : [g.at]) line(layerOf[g.kind], bb.minX, y, bb.maxX, y);
    const rect = (layer, c) => {
      line(layer, c.x0, c.y0, c.x1, c.y0);
      line(layer, c.x1, c.y0, c.x1, c.y1);
      line(layer, c.x1, c.y1, c.x0, c.y1);
      line(layer, c.x0, c.y1, c.x0, c.y0);
    };
    for (const c of r.site.parcels) rect('PARCEL', c);
    for (const c of r.site.skipped) {
      rect('PARCEL_OUT', c);
      line('PARCEL_OUT', c.x0, c.y0, c.x1, c.y1);
      line('PARCEL_OUT', c.x0, c.y1, c.x1, c.y0);
    }
  } else if (r.site.roadSegs) {
    // 도면에서 읽은 배치: 길은 선분 그대로, 구역끼리 잇는 선도 함께
    for (const q of r.site.roadSegs) line('ROAD', q[0], q[1], q[2], q[3]);
    for (const q of r.site.links || []) line('ROAD', q[0], q[1], q[2], q[3]);
  } else {
    for (const x of r.site.roadsV) line('ROAD', x, bb.minY, x, bb.maxY);
    for (const y of r.site.roadsH) line('ROAD', bb.minX, y, bb.maxX, y);
  }

  if (full) {
    for (const T of r.tables) {
      const hd = (T.d || r.dims.tableDepth) / 2;
      line('TABLE', T.x0, T.y - hd, T.x1, T.y - hd);
      line('TABLE', T.x1, T.y - hd, T.x1, T.y + hd);
      line('TABLE', T.x1, T.y + hd, T.x0, T.y + hd);
      line('TABLE', T.x0, T.y + hd, T.x0, T.y - hd);
    }
    const a = r.dcPolys;
    for (let i = 0; i < a.length; i += 6) {
      if (a[i] !== a[i + 2] || a[i + 1] !== a[i + 3]) line('DC', a[i], a[i + 1], a[i + 2], a[i + 3]);
      if (a[i + 2] !== a[i + 4] || a[i + 3] !== a[i + 5]) line('DC', a[i + 2], a[i + 3], a[i + 4], a[i + 5]);
    }
    const b = r.dcRows;
    for (let i = 0; i < b.length; i += 4) line('DC', b[i], b[i + 1], b[i + 2], b[i + 3]);
  }
  for (const e of r.edges) {
    if (e.dc > 0) line('DC', e.x1, e.y1, e.x2, e.y2);
    if (e.lv > 0) line('COLLECTOR', e.x1, e.y1, e.x2, e.y2);
  }
  for (const g of r.mvSegs) {
    for (let i = 2; i < g.pts.length; i += 2) line('MV', g.pts[i - 2], g.pts[i - 1], g.pts[i], g.pts[i + 1]);
    // 구간 가운데쯤에 피더·굵기 표기
    const mid = Math.max(0, Math.floor(g.pts.length / 4) * 2 - 2);
    if (g.pts.length >= 4) text('LABEL', (g.pts[mid] + g.pts[mid + 2]) / 2 + 2, (g.pts[mid + 1] + g.pts[mid + 3]) / 2 + 2, 3, `F${g.feeder + 1} ${g.size}SQ x${g.parallel}`);
  }
  if (!r.atStation) for (const d of r.devices) box('DEVICE', d.x, d.y, 1);
  for (const S of r.stations) {
    box('STATION', S.x, S.y, 4);
    text('LABEL', S.x + 6, S.y + 5, 5, `${stationName(S.id)} ${(S.kva / 1000).toFixed(2)}MVA`);
  }
  if (r.substation) {
    box('SUBSTATION', r.substation.x, r.substation.y, 8);
    text('LABEL', r.substation.x + 10, r.substation.y - 14, 6, 'S/S');
  }
  w(0, 'ENDSEC');
  w(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}
