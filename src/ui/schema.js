// 입력 패널 정의. 각 항목의 path 는 시나리오 파라미터의 경로다.

import { CABLE_FAMILIES, drawingMode, familiesFor, familyOf, isApart, mvName, parcelMode } from '../engine/index.js';
import { num } from './dom.js';

const isCentral = (p) => p.inverter.type === 'central';
// 단위 발전소로 나눈 단지이고 부지가 자동 직사각형일 때(필지로 나눠 배치할 수 있는 경우)
const splitSite = (p) => p.station.plants > 0 && p.site.mode !== 'polygon' && !drawingMode(p);
// 도면에서 읽은 배치가 아닐 때만 보이는 항목(구조물의 자리와 크기를 여기서 정하는 값들)
const generated = (p) => !drawingMode(p);
const atStation = (p) => !isCentral(p) && p.inverter.placement === 'station';
// 떨어진 구역이 여럿인 도면 배치: 수배전반을 구역에 맞춰 나누므로 크기를 고르게 맞추는 값은 쓰지 않는다
const apart = (p, r) => !!r && isApart(p, r.site.drawing);
const kvOf = (p) => mvName(p.mv.voltageKv);
const feederAmps = (p) => (p.mv.feederMaxMva * 1000) / (Math.sqrt(3) * p.mv.voltageKv);

const MODE_OPTIONS = [
  { v: 'min', label: '최소 굵기' },
  { v: 'econ', label: '경제 굵기' },
  { v: 'fixed', label: '고정 굵기' },
];

function familyOptions(cat) {
  return () => familiesFor(cat).map((f) => ({ v: f.id, label: f.label }));
}
function sizeOptions(cat) {
  return (p) => familyOf(p.cables[cat].family, cat).sizes.map((z) => ({ v: z.s, label: `${z.s}㎟` }));
}
function installOptions(cat) {
  return (p) => {
    const fam = familyOf(p.cables[cat].family, cat);
    return Object.entries(fam.installs).map(([v, label]) => ({ v, label }));
  };
}

/** 케이블 구분 하나의 입력 묶음 */
function cableFields(cat, title, show, extra = []) {
  const k = `cables.${cat}`;
  const on = (fn) => (p) => show(p) && (!fn || fn(p));
  return [
    { type: 'group', label: title, show },
    { path: `${k}.family`, label: '종류', type: 'select', options: familyOptions(cat), wide: true, show },
    { path: `${k}.mode`, label: '굵기 선정', type: 'select', options: MODE_OPTIONS, show, hint: '최소: 허용전류와 전압강하를 만족하는 가장 가는 굵기(한 조로 안 될 때만 병렬). 경제: 케이블비와 손실비의 합이 가장 작은 굵기. 고정: 지정한 굵기를 쓰고 병렬 수만 늘림.' },
    { path: `${k}.size`, label: '굵기', type: 'select', numeric: true, options: sizeOptions(cat), show: on((p) => p.cables[cat].mode === 'fixed') },
    { path: `${k}.minSize`, label: '최소 굵기', type: 'select', numeric: true, options: sizeOptions(cat), show: on((p) => p.cables[cat].mode !== 'fixed') },
    { path: `${k}.vdLimit`, label: '전압강하 한도', unit: '%', step: 0.1, show },
    {
      path: `${k}.derate`,
      label: (p) => (p.cables.grouping.auto && cat !== 'dcString' ? '온도·토양 보정계수' : '허용전류 저감계수'),
      step: 0.05,
      show,
      hint:
        cat === 'dcString'
          ? '다발 포설·주위 온도 보정을 한꺼번에 곱하는 값입니다.'
          : '트렌치 회선 수에 따른 저감을 자동 계산할 때는 지중 온도와 토양 열저항 보정만 넣습니다(다조 저감은 따로 곱해집니다). 저압 기준표는 20℃·2.5 K·m/W 조건이라 국내 통상 조건(25℃, 1.0~1.5 K·m/W)에서는 1.05~1.13, 내부망(22.9kV·33kV) 기준표는 이미 25℃·1.0 K·m/W 조건이라 1.0 입니다. 자동 계산을 끄면 다조 저감까지 포함한 전체 계수를 넣습니다.',
    },
    { path: `${k}.install`, label: '포설 방식', type: 'select', options: installOptions(cat), show, adv: true },
    { path: `${k}.maxParallel`, label: '최대 병렬 조수', unit: '조', step: 1, show: on(() => cat !== 'dcString'), adv: true },
    { path: `${k}.endAllow`, label: '단말 여유', unit: 'm', step: 1, show, adv: true, hint: '회로 한쪽 방향마다 더하는 길이(입상·단말 처리).' },
    { path: `${k}.maxSizes`, label: '굵기 종류 수 제한 (0 = 없음)', unit: '종', step: 1, show, adv: true, hint: '자재·시공을 표준화하려고 쓰는 굵기의 가짓수를 제한합니다. 회로별 필요 굵기를 구한 뒤, 케이블비가 가장 덜 늘어나는 굵기 조합을 남기고 나머지 회로는 한 단계 위 굵기로 올립니다.' },
    ...extra.map((f) => ({ ...f, show: on(f.show) })),
  ];
}

export const SECTIONS = [
  {
    id: 'site',
    title: '부지 · 어레이',
    summary: (p, r) => `${num(r.totals.dcKwp / 1000, 1)} MWp · ${num(r.totals.areaHa, 0)} ha`,
    fields: [
      { type: 'custom', id: 'siteShape', show: generated },
      { type: 'custom', id: 'siteHoles', show: generated },
      {
        type: 'readout',
        show: (p) => drawingMode(p),
        text: (p, r) => {
          const d = r.site.drawing;
          if (!d) return '';
          const parts = [`도면 배치${d.name ? ` (${d.name})` : ''}: 구조물 ${num(d.tables)}개 · 모듈 ${num(d.modules)}장 · 줄 ${num(d.rows)}개`];
          if (d.zones > 1) parts.push(`떨어진 구역 ${num(d.zones)}곳`);
          parts.push(`줄 간격 ${num(d.pitch, 2)} m`);
          const turned = Math.abs(d.rot) > 0.5 ? ` 행이 가로가 되게 도면을 ${num(Math.abs(d.rot), 0)}° 돌려 놓았습니다.` : '';
          const skew = Math.abs(d.skew) > 0.5 ? ` 행과 통로는 직각에서 ${num(Math.abs(d.skew), 0)}° 어긋나 있습니다.` : '';
          return `${parts.join(' · ')}.${turned}${skew} 구조물은 도면 자리 그대로이고, 길(통로·도로)과 둘레는 구조물 사이 빈 곳에서 잡은 것입니다.`;
        },
      },
      { path: 'site.aspect', label: '부지 가로세로비', step: 0.1, show: (p) => p.site.mode !== 'polygon' && generated(p), hint: '동서 길이 ÷ 남북 길이' },
      { path: 'site.capToTarget', label: '목표 용량까지만 배치', type: 'check', show: (p) => p.site.mode === 'polygon' },
      { path: 'layout.dcMWp', label: 'DC 용량', unit: 'MWp', step: 5 },
      { path: 'layout.rowPitch', label: '행 간격(피치)', unit: 'm', step: 0.1, show: generated },
      { path: 'layout.tablesPerBand', label: '남북 도로 사이 구조물', unit: '개', step: 1, show: (p) => !parcelMode(p) && generated(p), hint: '남북 방향 관리도로 사이에 동서로 놓이는 구조물 수. 도로 간격을 정합니다.' },
      { path: 'layout.rowsPerBlock', label: '동서 도로 사이 행', unit: '행', step: 1, show: (p) => !parcelMode(p) && generated(p) },
      {
        type: 'readout',
        show: generated,
        text: (p, r) => {
          const base = `구조물 ${num(r.dims.tableLen, 1)} × ${num(r.dims.tableDepth, 1)} m · ${num(r.dims.tableKwp, 1)} kWp`;
          if (r.site.parcels) return `${base} · ${num(r.totals.mwpPerHa, 2)} MWp/ha (필지 면적 기준)`;
          return `${base} · 남북 도로 간격 ${num(r.dims.bandW + p.layout.roadWidth, 0)} m · ${num(r.totals.mwpPerHa, 2)} MWp/ha`;
        },
      },
      // 단위 발전소로 나눈 단지: 땅을 경지정리 필지로 나눠 필지 하나에 발전소 하나씩.
      // 자주 고르는 것(방향 · 한 줄의 필지 수 · 빠진 필지)만 앞에 두고, 필지 크기와 사이 간격은 세부 설정에 둔다
      { type: 'group', label: '필지 (경지정리 구획)', show: (p) => splitSite(p) },
      { path: 'layout.parcel', label: '필지마다 발전소 하나씩 배치', type: 'check', show: (p) => splitSite(p) },
      { path: 'layout.parcelRoads', label: '농로·수로 방향', type: 'seg', options: [{ v: 'ew', label: '동서' }, { v: 'ns', label: '남북' }], show: (p) => parcelMode(p), hint: '농로와 용·배수로가 뻗은 방향. 필지의 한쪽 끝은 농로(+용수로), 반대쪽 끝은 배수로에 닿고, 나머지 두 변은 이웃 필지와 둑으로 나뉩니다.' },
      { path: 'layout.parcelCols', label: '가로로 놓는 필지 수 (0 = 자동)', unit: '개', step: 1, show: (p) => parcelMode(p), hint: '한 줄에 동서로 늘어놓는 필지 수. 0 이면 부지 가로세로비에 맞춥니다.' },
      { type: 'custom', id: 'parcelSkip' },
      {
        type: 'readout',
        show: (p) => parcelMode(p),
        text: (p, r) => {
          const sp = r.site.parcel;
          if (!sp) return '';
          return `필지 ${num(sp.w, 0)} × ${num(sp.h, 0)} m (${num((sp.w * sp.h) / 1e4, 2)} ha) · 구조물 가로 ${num(sp.cols)}개 × 세로 ${num(sp.rows)}행 가운데 ${num(sp.per)}개 · 농로 ${num(sp.road, 1)} m · 배수로 ${num(sp.drain, 1)} m · 둑 ${num(sp.bund, 1)} m (크기와 간격은 세부 설정에서 바꿉니다)`;
        },
      },
      { type: 'group', label: '필지 크기 · 간격', adv: true, show: (p) => parcelMode(p) },
      { path: 'layout.parcelTables', label: '필지 가로 (구조물 수 · 0 = 자동)', unit: '개', step: 1, adv: true, show: (p) => parcelMode(p), hint: '필지 하나에 동서로 놓는 구조물 수. 0 이면 가로 약 100 m 에서 시작해 세로가 150 m 를 넘지 않게 잡습니다(경지정리 구획의 긴 변 100~150 m).' },
      { path: 'layout.parcelRows', label: '필지 세로 (행 수 · 0 = 자동)', unit: '행', step: 1, adv: true, show: (p) => parcelMode(p), hint: '필지 하나에 남북으로 놓는 행 수. 0 이면 발전소 하나의 구조물이 다 들어가는 만큼 잡습니다.' },
      { path: 'layout.parcelMargin', label: '필지 경계 이격', unit: 'm', step: 0.5, adv: true, show: (p) => parcelMode(p), hint: '필지 경계에서 어레이 구역까지. 울타리와 점검 통로 자리입니다. 남북으로는 행 사이 띄움의 절반만큼 구조물이 더 안쪽에 놓입니다.' },
      { path: 'layout.farmRoadWidth', label: '농로(+용수로) 폭', unit: 'm', step: 0.5, adv: true, show: (p) => parcelMode(p), hint: '필지 사이 농로와 그 옆 용수로를 더한 폭. 기본 8 m = 지선농도 차도 5 m + 길어깨 0.75 m × 2(KDS 67 35 10) + 용수로 약 1.5 m.' },
      { path: 'layout.drainWidth', label: '배수로 폭', unit: 'm', step: 0.5, adv: true, show: (p) => parcelMode(p), hint: '농로 반대쪽 끝의 배수로 폭. 설계기준에 정해진 숫자가 없어 어림값(4 m)이 기본입니다. 현장 값으로 고치세요.' },
      { path: 'layout.bundWidth', label: '둑 폭', unit: 'm', step: 0.5, adv: true, show: (p) => parcelMode(p), hint: '이웃 필지 사이의 둑(논두렁). 설계기준에 정해진 숫자가 없어 어림값(1 m)이 기본입니다.' },
      {
        type: 'readout',
        adv: true,
        show: (p) => parcelMode(p),
        text: (p, r) => {
          const sp = r.site.parcel;
          if (!sp) return '';
          // 구조물 끝에서 이웃 필지 구조물 끝까지: 남북으로 이웃한 쪽은 행 사이 띄움(행 간격 − 구조물 깊이)이 더해진다
          const ns = sp.rowGap || 0;
          const gapRoad = 2 * sp.margin + sp.road + (sp.roadsNS ? 0 : ns);
          const gapDrain = 2 * sp.margin + sp.drain + (sp.roadsNS ? 0 : ns);
          const gapBund = 2 * sp.margin + sp.bund + (sp.roadsNS ? ns : 0);
          return `이웃 필지 구조물과의 거리: 둑 쪽 ${num(gapBund, 1)} m, 농로 쪽 ${num(gapRoad, 1)} m, 배수로 쪽 ${num(gapDrain, 1)} m (남북으로는 행 사이 띄움 ${num(ns, 1)} m 포함)`;
        },
      },
      { type: 'group', label: '모듈', adv: true },
      { path: 'module.watt', label: '모듈 출력', unit: 'W', step: 5, adv: true },
      { path: 'module.length', label: '모듈 길이', unit: 'm', step: 0.001, adv: true },
      { path: 'module.width', label: '모듈 폭', unit: 'm', step: 0.001, adv: true },
      { path: 'module.vmp', label: 'Vmp', unit: 'V', step: 0.1, adv: true },
      { path: 'module.imp', label: 'Imp', unit: 'A', step: 0.01, adv: true },
      { path: 'module.isc', label: 'Isc', unit: 'A', step: 0.01, adv: true },
      { type: 'group', label: '구조물', adv: true },
      { path: 'table.modulesPerString', label: '스트링당 모듈', unit: '장', step: 1, adv: true },
      { path: 'table.stringsPerTable', label: '구조물당 스트링', unit: '개', step: 1, adv: true, show: generated },
      { path: 'table.tiers', label: '모듈 단수', unit: '단', step: 1, adv: true, show: generated },
      { path: 'table.orientation', label: '모듈 방향', type: 'select', options: [{ v: 'portrait', label: '세로' }, { v: 'landscape', label: '가로' }], adv: true, show: generated },
      { path: 'layout.tilt', label: '경사각', unit: '°', step: 1, adv: true },
      { path: 'layout.tableGap', label: '구조물 사이 간격', unit: 'm', step: 0.1, adv: true, show: generated },
      { path: 'layout.roadWidth', label: '도로 폭', unit: 'm', step: 0.5, adv: true, show: (p) => !parcelMode(p) && generated(p) },
      { path: 'layout.setback', label: (p) => (drawingMode(p) ? '경계 이격 (구조물 끝 → 둘레 선)' : '경계 이격'), unit: 'm', step: 1, adv: true, show: (p) => !parcelMode(p), hint: '부지 경계에서 어레이까지. 외곽 도로와 울타리 여유를 포함합니다. 도면에서 읽은 배치에서는 구조물 바깥 끝에서 이만큼 띄워 둘레 선을 긋습니다.' },
    ],
  },
  {
    id: 'inverter',
    title: '인버터',
    summary: (p, r) => (isCentral(p) ? `센트럴 · 접속반 ${num(r.totals.nDevices)}대` : `${num(p.inverter.ratedKw)} kW × ${num(r.totals.nDevices)}대`),
    fields: [
      { path: 'inverter.type', label: '형식', type: 'seg', options: [{ v: 'string', label: '스트링 인버터' }, { v: 'central', label: '센트럴 + 접속반' }] },
      {
        path: 'inverter.placement',
        label: (p) => (isCentral(p) ? '접속반 위치' : '인버터 배치'),
        type: 'seg',
        options: (p) =>
          isCentral(p)
            ? [{ v: 'center', label: '어레이 내부' }, { v: 'roadside', label: '도로변' }, { v: 'auto', label: '비용 최적' }]
            : [{ v: 'center', label: '어레이 내부' }, { v: 'roadside', label: '도로변' }, { v: 'auto', label: '비용 최적' }, { v: 'station', label: '수배전반 옆' }],
        hint: '어레이 내부: 묶음 중심의 구조물에 설치. 도로변: 남북 도로 옆 행 끝에 설치. 비용 최적: 기기마다 묶음 중심과 도로 사이에서 DC 스트링 비용과 집전 케이블·트렌치 비용의 합이 가장 작은 자리를 고름. 수배전반 옆: 인버터를 변압기 옆에 모으고 DC 스트링을 거기까지 끌어옴.',
      },
      {
        type: 'readout',
        show: (p) => p.inverter.placement === 'auto',
        text: (p, r) => `${num(r.totals.nDevices)}대 중 ${num(r.totals.onRoadDevices)}대가 도로변, 나머지는 어레이 안쪽. 기준 단가: DC 스트링 ${num(r.unit ? r.unit.dcPerM : 0)} 원/m·회로, 집전 ${num(r.unit ? r.unit.colPerM : 0)} 원/m (‘단가 · 손실’에서 총비용에 넣은 항목 기준)`,
      },
      { path: 'inverter.ratedKw', label: '정격 출력', unit: 'kW', step: 5, show: (p) => !isCentral(p) },
      { path: 'inverter.maxKva', label: '최대 피상전력', unit: 'kVA', step: 1, show: (p) => !isCentral(p), hint: '저압 케이블 전류 계산에 쓰는 값입니다.' },
      { path: 'inverter.acVoltage', label: 'AC 출력 전압', unit: 'V', step: 10, show: (p) => !isCentral(p) },
      { path: 'inverter.combinerStrings', label: '접속반당 스트링', unit: '개', step: 1, show: isCentral },
      { path: 'inverter.dcAcRatio', label: 'DC/AC 비', step: 0.01 },
      {
        type: 'readout',
        text: (p, r) => {
          // 기기마다 물린 스트링 수는 고르게 나눠도 하나쯤 다를 수 있으므로 범위로 보여 준다
          const per = r.devices.map((d) => d.strings);
          const lo = per.length ? Math.min(...per) : r.stringsPerDevice;
          const hi = per.length ? Math.max(...per) : r.stringsPerDevice;
          const each = lo === hi ? `${num(hi)}개` : `${num(lo)}~${num(hi)}개`;
          const kwp = lo === hi ? `${num(hi * r.dims.stringKwp, 0)} kWp` : `${num(lo * r.dims.stringKwp, 0)}~${num(hi * r.dims.stringKwp, 0)} kWp`;
          return isCentral(p)
            ? `접속반 1대에 스트링 ${each} · 단지 AC ${num(r.totals.acKw / 1000, 1)} MW`
            : `인버터 ${num(r.totals.nDevices)}대 · 1대에 스트링 ${each} (${kwp}) · 단지 AC ${num(r.totals.acKw / 1000, 1)} MW · 실제 DC/AC ${num(r.totals.dcAcRatio, 2)}`;
        },
      },
    ],
  },
  {
    id: 'station',
    title: (p) => `${kvOf(p)} 수배전반`,
    summary: (p, r) => `${num(r.totals.nStations)}대 × ${num(r.totals.stationKva / 1000, 2)} MVA`,
    fields: [
      { path: 'station.count', label: '수배전반(변압기) 수', unit: '대', step: 1, range: [1, 80] },
      { type: 'readout', text: (p, r) => `1대 평균 ${num(r.totals.stationKva / 1000, 2)} MVA · 최대 ${num(r.totals.stationKvaMax / 1000, 2)} MVA · 기기 ${num(r.totals.nDevices / Math.max(1, r.totals.nStations), 1)}대씩` },
      {
        type: 'readout',
        show: apart,
        text: (p, r) => {
          const fit = p.station.fit;
          const n = fit && fit.key === r.site.drawing.key ? fit.n : 0;
          return `떨어진 구역 ${num(r.site.drawing.zones)}곳에 맞춰 나눔(크기가 서로 다름)${n ? ` · 도면을 넣을 때 총비용이 가장 낮던 대수 ${num(n)}대` : ''}`;
        },
      },
      { path: 'station.balanceTol', label: '용량 편차 허용', unit: '%', step: 5, show: (p, r) => !apart(p, r), hint: '0 이면 모든 수배전반에 같은 수의 기기를 물립니다. 값을 키우면 가까운 기기끼리 묶기 쉬워져 저압 케이블이 줄어듭니다.' },
      { path: 'station.lvAtStation', label: '인버터~변압기 저압 길이', unit: 'm', step: 1, show: atStation },
      { type: 'custom', id: 'stationOverrides' },
    ],
  },
  {
    id: 'mv',
    title: '내부망 (집전선로)',
    summary: (p, r) => `${kvOf(p)} · ${{ radial: '방사형', chain: '직렬', loop: '루프' }[p.mv.topology]} · 피더 ${num(r.totals.nFeeders)}`,
    fields: [
      { path: 'mv.topology', label: '구성', type: 'seg', options: [{ v: 'radial', label: '방사형' }, { v: 'chain', label: '직렬' }, { v: 'loop', label: '루프' }], hint: '방사형: 수배전반마다 변전소까지 단독 회선. 직렬: 피더 한도 안에서 수배전반을 차례로 연결. 루프: 직렬로 이은 끝을 변전소로 되돌려 양쪽에서 공급.' },
      { path: 'mv.feederMaxMva', label: '피더 1회선 한도', unit: 'MVA', step: 1, hint: '피더 한 회선에 물리는 수배전반 용량 합의 상한. 개폐기 정격과 케이블 허용전류로 정해지는 값입니다.' },
      { type: 'readout', text: (p) => `${kvOf(p)} 에서 ${num(p.mv.feederMaxMva, 1)} MVA = ${num(feederAmps(p), 0)} A` },
      {
        path: 'mv.substation.preset',
        label: '변전소(연계점) 위치',
        type: 'select',
        // 도면에서 읽은 배치는 행이 가로가 되게 돌려 놓았으므로 동서남북 대신 화면의 위아래·왼쪽 오른쪽으로 부른다
        options: (p) =>
          drawingMode(p)
            ? [
                { v: 'S', label: '아래쪽 가운데' },
                { v: 'N', label: '위쪽 가운데' },
                { v: 'E', label: '오른쪽 가운데' },
                { v: 'W', label: '왼쪽 가운데' },
                { v: 'SW', label: '왼쪽 아래 모서리' },
                { v: 'SE', label: '오른쪽 아래 모서리' },
                { v: 'NW', label: '왼쪽 위 모서리' },
                { v: 'NE', label: '오른쪽 위 모서리' },
                { v: 'C', label: '어레이 중심' },
                { v: 'custom', label: '직접 지정' },
              ]
            : [
                { v: 'S', label: '남측 중앙' },
                { v: 'N', label: '북측 중앙' },
                { v: 'E', label: '동측 중앙' },
                { v: 'W', label: '서측 중앙' },
                { v: 'SW', label: '남서 모서리' },
                { v: 'SE', label: '남동 모서리' },
                { v: 'NW', label: '북서 모서리' },
                { v: 'NE', label: '북동 모서리' },
                { v: 'C', label: '어레이 중심' },
                { v: 'custom', label: '직접 지정' },
              ],
        hint: '배선도에서 S/S 표시를 끌어 옮겨도 됩니다.',
      },
      { path: 'mv.faultKa', label: '단락전류 (0 = 검토 안 함)', unit: 'kA', step: 0.5, adv: true, hint: '내부망 모선의 단락전류를 넣으면 S ≥ I·√t / k (동 143, 알루미늄 94)로 구한 굵기보다 가는 케이블을 쓰지 않습니다.' },
      { path: 'mv.faultSec', label: '단락 지속시간', unit: 's', step: 0.1, adv: true, show: (p) => p.mv.faultKa > 0 },
      { type: 'readout', adv: true, show: (p) => p.mv.faultKa > 0, text: (p, r) => `단락 강도로 정해지는 최소 굵기: ${num(Math.ceil(r.scMin))}㎟ 이상` },
      { path: 'mv.pf', label: '역률', step: 0.01, adv: true },
    ],
  },
  {
    id: 'cables',
    title: '케이블',
    summary: (p) => {
      const col = isCentral(p) ? 'dcMain' : 'lv';
      return `${CABLE_FAMILIES[familyOf(p.cables[col].family, col).id].material === 'Al' ? '집전 알루미늄' : '집전 동'} · ${kvOf(p)} ${familyOf(p.cables.mv.family, 'mv').material === 'Al' ? '알루미늄' : '동'}`;
    },
    fields: [
      ...cableFields('dcString', 'DC 스트링', () => true, [
        { path: 'cables.dcString.returnRun', label: '일자 결선(리턴 케이블 포함)', type: 'check', adv: true, hint: '스트링 양 끝이 구조물 반대편에 있어 한쪽 극을 되돌려 와야 하는 결선이면 켭니다.' },
      ]),
      ...cableFields('lv', '저압 AC (인버터 → 변압기)', (p) => !isCentral(p), [{ path: 'cables.lv.margin', label: '설계전류 여유율', step: 0.05, adv: true }]),
      ...cableFields('dcMain', 'DC 간선 (접속반 → 인버터)', isCentral),
      ...cableFields('mv', (p) => `${kvOf(p)} 내부망`, () => true, [
        {
          path: 'cables.mv.stdOnly',
          label: (p) => `한전 표준 굵기만 사용 (${familyOf(p.cables.mv.family, 'mv').sizes.filter((z) => z.std).map((z) => z.s).join('·')}㎟)`,
          type: 'check',
          show: (p) => familyOf(p.cables.mv.family, 'mv').sizes.some((z) => !z.std),
        },
        { path: 'cables.mv.taper', label: '구간별로 굵기 줄이기', type: 'check', hint: '끄면 한 피더의 모든 구간에 가장 굵은 구간의 굵기를 씁니다.' },
        { path: 'cables.mv.margin', label: '설계전류 여유율', step: 0.05, adv: true },
      ]),
      { type: 'group', label: '트렌치 · 다조 포설' },
      { path: 'cables.grouping.auto', label: '트렌치 회선 수로 저감 자동 계산', type: 'check', hint: '경로를 깐 뒤 회로마다 가장 붐비는 구간의 회선 수를 세어 다조 포설 저감계수를 정합니다. 수배전반이 적거나 기기가 몰릴수록 케이블이 굵어지고 트렌치가 늘어나는 효과가 반영됩니다.' },
      { path: 'cables.grouping.lvPerTrench', label: (p) => `트렌치 1열 ${isCentral(p) ? 'DC 간선' : '저압'} 회선`, unit: '회선', step: 1, show: (p) => p.cables.grouping.auto, hint: '트렌치(관로 뱅크) 한 열에 함께 넣는 최대 회선 수. 넘치는 회선은 옆에 트렌치를 한 열 더 판다고 봅니다.' },
      { path: 'cables.grouping.mvPerTrench', label: (p) => `트렌치 1열 ${kvOf(p)} 회선`, unit: '회선', step: 1, show: (p) => p.cables.grouping.auto },
      { path: 'cables.grouping.dcPerTrench', label: '트렌치 1열 DC 스트링', unit: '회로', step: 10, show: (p) => p.cables.grouping.auto && atStation(p) },
      { path: 'cables.grouping.spacing', label: '관로 간격', type: 'select', numeric: true, options: [{ v: 0, label: '밀착' }, { v: 0.25, label: '0.25 m' }, { v: 0.5, label: '0.5 m' }], show: (p) => p.cables.grouping.auto },
      {
        type: 'readout',
        show: (p) => p.cables.grouping.auto,
        text: (p, r) => {
          const col = r.stat[r.collector];
          return `가장 붐비는 구간: ${r.collector === 'dcMain' ? 'DC 간선' : '저압'} ${num(r.trench.maxLv)}회선 · ${kvOf(p)} ${num(r.trench.maxMv)}회선 → 트렌치 최대 ${num(r.trench.maxLines)}열. 다조 저감계수 ${num(col.gfMin, 2)}~1.00 (평균 ${num(col.gfAvg, 2)})`;
        },
      },
      { type: 'group', label: '공통' },
      { path: 'cables.slack', label: '경로 여유율', step: 0.01, hint: '도면상 경로 길이에 곱하는 값(굴곡·처짐·오차).' },
      { path: 'cables.tempC', label: '계산 도체 온도', unit: '℃', step: 5, adv: true, hint: '전압강하와 손실을 계산할 때의 도체 온도. 20℃ 는 KEC 간이식(35.6·30.8)과 같은 기준입니다.' },
    ],
  },
  {
    id: 'econ',
    title: '단가 · 손실',
    summary: (p) => `동 ${num(p.econ.cuPrice)} · 알루미늄 ${num(p.econ.alPrice)} 원/kg`,
    fields: [
      { path: 'econ.cuPrice', label: '전기동 단가', unit: '원/kg', step: 500 },
      { path: 'econ.alPrice', label: '알루미늄 단가', unit: '원/kg', step: 100 },
      { type: 'readout', text: () => '케이블 단가는 금속 단가에 가공비를 얹어 추정합니다. 굵기별 단가는 아래 ‘케이블 DB’ 탭에서 직접 넣을 수 있습니다.' },
      { type: 'group', label: '손실 평가' },
      { path: 'econ.energyPrice', label: '전력 판매 단가', unit: '원/kWh', step: 5 },
      { path: 'econ.lossHours', label: '손실 등가시간', unit: 'h/년', step: 50, hint: '피크 손실(kW)에 곱해 연간 손실량을 구하는 시간. 일사 분포를 반영하면 연간 발전시간의 절반 안팎입니다.' },
      { path: 'econ.years', label: '평가 기간', unit: '년', step: 1 },
      { path: 'econ.discount', label: '할인율', unit: '%', step: 0.5 },
      { type: 'group', label: '총비용에 넣을 항목' },
      { type: 'readout', text: () => '총비용은 케이블비에 아래에서 켠 항목을 더한 값입니다. 비교·스윕·최적화와 ‘비용 최적’ 인버터 배치가 이 기준을 씁니다. 단가는 가정값이니 프로젝트 값으로 바꿔 쓰세요.' },
      { path: 'econ.includeTrench', label: '트렌치 공사비', type: 'check' },
      { path: 'econ.trenchCost', label: '트렌치 단가 (1열)', unit: '원/m', step: 5000, show: (p) => p.econ.includeTrench },
      { path: 'econ.includeStation', label: '수배전반 설비비', type: 'check', hint: '이 항목을 빼면 수배전반을 많이 나눌수록 총비용이 줄어드는 것으로만 나옵니다.' },
      { path: 'econ.stationFixed', label: '수배전반 1대 고정비', unit: '백만원', step: 10, show: (p) => p.econ.includeStation, hint: '특고압 개폐기, 저압반, 함체·기초처럼 용량과 무관하게 대수만큼 드는 비용.' },
      { path: 'econ.transformerPerKva', label: '변압기 등 용량 비례분', unit: '원/kVA', step: 1000, show: (p) => p.econ.includeStation },
      { path: 'econ.includeLoss', label: '손실 현재가치', type: 'check' },
      { path: 'econ.install.include', label: '포설·단말 공사비', type: 'check', hint: '케이블을 까는 공사비(가닥·m 당)와 단말 처리비(도체 끝 1개소 당). 가늘고 긴 케이블이 많은 안과 굵고 짧은 케이블이 많은 안을 공정하게 비교하려면 필요합니다.' },
      { path: 'econ.install.dcPerM', label: 'DC 스트링 포설', unit: '원/m', step: 50, show: (p) => p.econ.install.include, adv: true },
      { path: 'econ.install.lvPerM', label: '저압·DC 간선 포설', unit: '원/m', step: 500, show: (p) => p.econ.install.include, adv: true },
      { path: 'econ.install.mvPerM', label: '내부망 포설', unit: '원/m', step: 500, show: (p) => p.econ.install.include, adv: true },
      { path: 'econ.install.dcTerm', label: 'DC 단말(커넥터)', unit: '원/개', step: 500, show: (p) => p.econ.install.include, adv: true },
      { path: 'econ.install.lvTerm', label: '저압 단말', unit: '원/개', step: 1000, show: (p) => p.econ.install.include, adv: true },
      { path: 'econ.install.mvTerm', label: '22.9kV 종단접속', unit: '원/개', step: 10000, show: (p) => p.econ.install.include, adv: true },
      { type: 'readout', text: (p, r) => `지금 총비용 ${num(r.cost.total / 1e8, 1)} 억원 = 케이블 ${num(r.cost.cable / 1e8, 1)}${p.econ.install.include ? ` + 포설·단말 ${num(r.cost.install / 1e8, 1)}` : ''}${p.econ.includeTrench ? ` + 트렌치 ${num(r.cost.trench / 1e8, 1)}` : ''}${p.econ.includeStation ? ` + 설비 ${num(r.cost.station / 1e8, 1)}` : ''}${p.econ.includeLoss ? ` + 손실 ${num(r.cost.loss / 1e8, 1)}` : ''}` },
    ],
  },
];

/** 스윕에 쓸 수 있는 변수 */
export const SWEEP_AXES = [
  { id: 'stations', label: '수배전반 수', path: 'station.count', unit: '대', defaults: '6, 8, 10, 12, 16, 20, 25, 32, 40, 50' },
  {
    id: 'inverterKw',
    label: '인버터 정격 (kW)',
    unit: 'kW',
    defaults: '125, 200, 250, 320, 350',
    apply: (p, v) => {
      p.inverter.maxKva = Math.round(v * (p.inverter.maxKva / Math.max(1, p.inverter.ratedKw)));
      p.inverter.ratedKw = v;
    },
    current: (p) => p.inverter.ratedKw,
  },
  {
    id: 'dcSize',
    label: 'DC 스트링 굵기 (㎟, 고정)',
    unit: '㎟',
    defaults: '4, 6, 10, 16',
    apply: (p, v) => {
      p.cables.dcString.mode = 'fixed';
      p.cables.dcString.size = v;
    },
    current: (p) => (p.cables.dcString.mode === 'fixed' ? p.cables.dcString.size : null),
  },
  {
    id: 'colSize',
    label: '집전 케이블 굵기 (㎟, 고정)',
    unit: '㎟',
    defaults: '185, 240, 300, 400, 500, 630',
    apply: (p, v) => {
      for (const cat of ['lv', 'dcMain']) {
        p.cables[cat].mode = 'fixed';
        p.cables[cat].size = v;
      }
    },
    current: (p) => {
      const c = p.cables[isCentral(p) ? 'dcMain' : 'lv'];
      return c.mode === 'fixed' ? c.size : null;
    },
  },
  { id: 'trenchCap', label: '트렌치 1열 저압 회선 수', path: 'cables.grouping.lvPerTrench', unit: '회선', defaults: '2, 4, 6, 9, 12' },
  { id: 'kinds', label: '굵기 종류 수 제한 (모든 구분)', path: 'cables.dcString.maxSizes|cables.lv.maxSizes|cables.dcMain.maxSizes|cables.mv.maxSizes', unit: '종', defaults: '1, 2, 3, 4' },
  { id: 'band', label: '남북 도로 사이 구조물 수', path: 'layout.tablesPerBand', unit: '개', defaults: '4, 6, 8, 10, 14' },
  { id: 'vd', label: '전압강하 한도 (%)', path: 'cables.dcString.vdLimit|cables.lv.vdLimit|cables.dcMain.vdLimit', unit: '%', defaults: '1, 1.5, 2, 3' },
  { id: 'feeder', label: '피더 1회선 한도 (MVA)', path: 'mv.feederMaxMva', unit: 'MVA', defaults: '10, 15, 20, 25' },
  { id: 'pitch', label: '행 간격 (m)', path: 'layout.rowPitch', unit: 'm', defaults: '7, 8, 9, 10, 12' },
];

export const SWEEP_SERIES = [
  { id: 'none', label: '나누지 않음' },
  { id: 'placement', label: '인버터 배치', path: 'inverter.placement', values: ['center', 'roadside', 'auto', 'station'], names: { center: '어레이 내부', roadside: '도로변', auto: '비용 최적', station: '수배전반 옆' } },
  { id: 'lvMetal', label: '저압 도체 재질', path: 'cables.lv.family|cables.dcMain.family', values: ['lv-al', 'lv-cu'], names: { 'lv-al': '알루미늄', 'lv-cu': '동' } },
  {
    id: 'mvMetal',
    label: '내부망 도체 재질',
    path: 'cables.mv.family',
    values: ['mv-cu', 'mv-al'],
    names: { 'mv-cu': '동', 'mv-al': '알루미늄' },
    current: (p) => (familyOf(p.cables.mv.family, 'mv').material === 'Al' ? 'mv-al' : 'mv-cu'),
  },
  { id: 'topology', label: '내부망 구성', path: 'mv.topology', values: ['radial', 'chain', 'loop'], names: { radial: '방사형', chain: '직렬', loop: '루프' } },
  { id: 'mode', label: '굵기 선정 방식', path: 'cables.dcString.mode|cables.lv.mode|cables.dcMain.mode|cables.mv.mode', values: ['min', 'econ'], names: { min: '최소 굵기', econ: '경제 굵기' } },
  { id: 'type', label: '인버터 형식', path: 'inverter.type', values: ['string', 'central'], names: { string: '스트링', central: '센트럴' } },
];

/** 비교·스윕 차트에 쓰는 지표 묶음. parts 의 순서가 누적 순서이자 색 순서다. */
export const METRIC_VIEWS = [
  {
    id: 'cost',
    label: '케이블비',
    unit: '억원',
    scale: 1e-8,
    parts: [
      { key: 'costDcString', series: 'dc' },
      { key: 'costCollector', series: 'col' },
      { key: 'costMv', series: 'mv' },
    ],
  },
  {
    id: 'len',
    label: '케이블 연장',
    unit: 'km',
    scale: 1,
    parts: [
      { key: 'kmDcString', series: 'dc' },
      { key: 'kmCollector', series: 'col' },
      { key: 'kmMv', series: 'mv' },
    ],
  },
  {
    id: 'total',
    label: '총비용 (포함 항목 합계)',
    unit: '억원',
    scale: 1e-8,
    parts: [
      { key: 'costDcString', series: 'dc' },
      { key: 'costCollector', series: 'col' },
      { key: 'costMv', series: 'mv' },
      { key: 'costLossInc', series: 'loss' },
      { key: 'costTrench', series: 'trench' },
      { key: 'costStation', series: 'equip' },
      { key: 'costInstall', series: 'install' },
    ],
  },
  {
    id: 'metal',
    label: '도체 중량',
    unit: 't',
    scale: 1,
    parts: [
      { key: 'cuTon', series: 'cu' },
      { key: 'alTon', series: 'al' },
    ],
  },
];

/** 차트 계열의 이름과 색(CSS 변수). 색은 항상 대상에 고정된다. */
export const SERIES = {
  dc: { label: 'DC 스트링', color: '--s-dc' },
  col: { label: '집전 (저압 AC · DC 간선)', color: '--s-col' },
  mv: { label: '내부망 (22.9kV)', color: '--s-mv' },
  loss: { label: '손실 (현재가치)', color: '--s-loss' },
  trench: { label: '트렌치', color: '--s-trench' },
  equip: { label: '수배전반 설비', color: '--s-equip' },
  install: { label: '포설·단말 공사', color: '--s-install' },
  cu: { label: '동', color: '--s-cu' },
  al: { label: '알루미늄', color: '--s-al' },
};
