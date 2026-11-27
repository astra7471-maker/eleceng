// 입력 패널 정의. 각 항목의 path 는 시나리오 파라미터의 경로다.

import { CABLE_FAMILIES, familiesFor, familyOf } from '../engine/index.js';
import { num } from './dom.js';

const isCentral = (p) => p.inverter.type === 'central';
const atStation = (p) => !isCentral(p) && p.inverter.placement === 'station';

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
    { path: `${k}.derate`, label: '허용전류 저감계수', step: 0.05, show, hint: '다조 포설·지중 온도·토양 열저항 보정을 한꺼번에 곱하는 값입니다.' },
    { path: `${k}.install`, label: '포설 방식', type: 'select', options: installOptions(cat), show, adv: true },
    { path: `${k}.maxParallel`, label: '최대 병렬 조수', unit: '조', step: 1, show: on(() => cat !== 'dcString'), adv: true },
    { path: `${k}.endAllow`, label: '단말 여유', unit: 'm', step: 1, show, adv: true, hint: '회로 한쪽 방향마다 더하는 길이(입상·단말 처리).' },
    ...extra.map((f) => ({ ...f, show: on(f.show) })),
  ];
}

export const SECTIONS = [
  {
    id: 'site',
    title: '부지 · 어레이',
    summary: (p, r) => `${num(r.totals.dcKwp / 1000, 1)} MWp · ${num(r.totals.areaHa, 0)} ha`,
    fields: [
      { type: 'custom', id: 'siteShape' },
      { path: 'site.aspect', label: '부지 가로세로비', step: 0.1, show: (p) => p.site.mode !== 'polygon', hint: '동서 길이 ÷ 남북 길이' },
      { path: 'site.capToTarget', label: '목표 용량까지만 배치', type: 'check', show: (p) => p.site.mode === 'polygon' },
      { path: 'layout.dcMWp', label: 'DC 용량', unit: 'MWp', step: 5 },
      { path: 'layout.rowPitch', label: '행 간격(피치)', unit: 'm', step: 0.1 },
      { path: 'layout.tablesPerBand', label: '남북 도로 사이 구조물', unit: '개', step: 1, hint: '남북 방향 관리도로 사이에 동서로 놓이는 구조물 수. 도로 간격을 정합니다.' },
      { path: 'layout.rowsPerBlock', label: '동서 도로 사이 행', unit: '행', step: 1 },
      { type: 'readout', text: (p, r) => `구조물 ${num(r.dims.tableLen, 1)} × ${num(r.dims.tableDepth, 1)} m · ${num(r.dims.tableKwp, 1)} kWp · 남북 도로 간격 ${num(r.dims.bandW + p.layout.roadWidth, 0)} m · ${num(r.totals.mwpPerHa, 2)} MWp/ha` },
      { type: 'group', label: '모듈', adv: true },
      { path: 'module.watt', label: '모듈 출력', unit: 'W', step: 5, adv: true },
      { path: 'module.length', label: '모듈 길이', unit: 'm', step: 0.001, adv: true },
      { path: 'module.width', label: '모듈 폭', unit: 'm', step: 0.001, adv: true },
      { path: 'module.vmp', label: 'Vmp', unit: 'V', step: 0.1, adv: true },
      { path: 'module.imp', label: 'Imp', unit: 'A', step: 0.01, adv: true },
      { path: 'module.isc', label: 'Isc', unit: 'A', step: 0.01, adv: true },
      { type: 'group', label: '구조물', adv: true },
      { path: 'table.modulesPerString', label: '스트링당 모듈', unit: '장', step: 1, adv: true },
      { path: 'table.stringsPerTable', label: '구조물당 스트링', unit: '개', step: 1, adv: true },
      { path: 'table.tiers', label: '모듈 단수', unit: '단', step: 1, adv: true },
      { path: 'table.orientation', label: '모듈 방향', type: 'select', options: [{ v: 'portrait', label: '세로' }, { v: 'landscape', label: '가로' }], adv: true },
      { path: 'layout.tilt', label: '경사각', unit: '°', step: 1, adv: true },
      { path: 'layout.tableGap', label: '구조물 사이 간격', unit: 'm', step: 0.1, adv: true },
      { path: 'layout.roadWidth', label: '도로 폭', unit: 'm', step: 0.5, adv: true },
      { path: 'layout.setback', label: '경계 이격', unit: 'm', step: 1, adv: true, hint: '부지 경계에서 어레이까지. 외곽 도로와 울타리 여유를 포함합니다.' },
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
            ? [{ v: 'center', label: '어레이 내부' }, { v: 'roadside', label: '도로변' }]
            : [{ v: 'center', label: '어레이 내부' }, { v: 'roadside', label: '도로변' }, { v: 'station', label: '수배전반 옆' }],
        hint: '어레이 내부: 묶음 중심의 구조물에 설치. 도로변: 남북 도로 옆 행 끝에 설치. 수배전반 옆: 인버터를 변압기 옆에 모으고 DC 스트링을 거기까지 끌어옴.',
      },
      { path: 'inverter.ratedKw', label: '정격 출력', unit: 'kW', step: 5, show: (p) => !isCentral(p) },
      { path: 'inverter.maxKva', label: '최대 피상전력', unit: 'kVA', step: 1, show: (p) => !isCentral(p), hint: '저압 케이블 전류 계산에 쓰는 값입니다.' },
      { path: 'inverter.acVoltage', label: 'AC 출력 전압', unit: 'V', step: 10, show: (p) => !isCentral(p) },
      { path: 'inverter.combinerStrings', label: '접속반당 스트링', unit: '개', step: 1, show: isCentral },
      { path: 'inverter.dcAcRatio', label: 'DC/AC 비', step: 0.01 },
      {
        type: 'readout',
        text: (p, r) =>
          isCentral(p)
            ? `접속반 1대에 스트링 ${num(r.stringsPerDevice)}개 · 단지 AC ${num(r.totals.acKw / 1000, 1)} MW`
            : `인버터 1대에 스트링 ${num(r.stringsPerDevice)}개 (${num(r.stringsPerDevice * r.dims.stringKwp, 0)} kWp) · 단지 AC ${num(r.totals.acKw / 1000, 1)} MW · 실제 DC/AC ${num(r.totals.dcAcRatio, 2)}`,
      },
    ],
  },
  {
    id: 'station',
    title: '22.9kV 수배전반',
    summary: (p, r) => `${num(r.totals.nStations)}대 × ${num(r.totals.stationKva / 1000, 2)} MVA`,
    fields: [
      { path: 'station.count', label: '수배전반(변압기) 수', unit: '대', step: 1, range: [1, 80] },
      { type: 'readout', text: (p, r) => `1대 평균 ${num(r.totals.stationKva / 1000, 2)} MVA · 최대 ${num(r.totals.stationKvaMax / 1000, 2)} MVA · 기기 ${num(r.totals.nDevices / Math.max(1, r.totals.nStations), 1)}대씩` },
      { path: 'station.balanceTol', label: '용량 편차 허용', unit: '%', step: 5, hint: '0 이면 모든 수배전반에 같은 수의 기기를 물립니다. 값을 키우면 가까운 기기끼리 묶기 쉬워져 저압 케이블이 줄어듭니다.' },
      { path: 'station.lvAtStation', label: '인버터~변압기 저압 길이', unit: 'm', step: 1, show: atStation },
      { type: 'custom', id: 'stationOverrides' },
    ],
  },
  {
    id: 'mv',
    title: '22.9kV 집전선로',
    summary: (p, r) => `${{ radial: '방사형', chain: '직렬', loop: '루프' }[p.mv.topology]} · 피더 ${num(r.totals.nFeeders)}`,
    fields: [
      { path: 'mv.topology', label: '구성', type: 'seg', options: [{ v: 'radial', label: '방사형' }, { v: 'chain', label: '직렬' }, { v: 'loop', label: '루프' }], hint: '방사형: 수배전반마다 변전소까지 단독 회선. 직렬: 피더 한도 안에서 수배전반을 차례로 연결. 루프: 직렬로 이은 끝을 변전소로 되돌려 양쪽에서 공급.' },
      { path: 'mv.feederMaxMva', label: '피더 1회선 한도', unit: 'MVA', step: 1 },
      {
        path: 'mv.substation.preset',
        label: '변전소(연계점) 위치',
        type: 'select',
        options: [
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
      { path: 'mv.voltageKv', label: '집전 전압', unit: 'kV', step: 0.1, adv: true },
      { path: 'mv.pf', label: '역률', step: 0.01, adv: true },
    ],
  },
  {
    id: 'cables',
    title: '케이블',
    summary: (p) => {
      const col = isCentral(p) ? 'dcMain' : 'lv';
      return `${CABLE_FAMILIES[familyOf(p.cables[col].family, col).id].material === 'Al' ? '집전 알루미늄' : '집전 동'} · ${familyOf(p.cables.mv.family, 'mv').material === 'Al' ? '22.9kV 알루미늄' : '22.9kV 동'}`;
    },
    fields: [
      ...cableFields('dcString', 'DC 스트링', () => true, [
        { path: 'cables.dcString.returnRun', label: '일자 결선(리턴 케이블 포함)', type: 'check', adv: true, hint: '스트링 양 끝이 구조물 반대편에 있어 한쪽 극을 되돌려 와야 하는 결선이면 켭니다.' },
      ]),
      ...cableFields('lv', '저압 AC (인버터 → 변압기)', (p) => !isCentral(p), [{ path: 'cables.lv.margin', label: '설계전류 여유율', step: 0.05, adv: true }]),
      ...cableFields('dcMain', 'DC 간선 (접속반 → 인버터)', isCentral),
      ...cableFields('mv', '22.9kV', () => true, [
        { path: 'cables.mv.stdOnly', label: '한전 표준 굵기만 사용', type: 'check', show: (p) => familyOf(p.cables.mv.family, 'mv').sizes.some((z) => !z.std) },
        { path: 'cables.mv.taper', label: '구간별로 굵기 줄이기', type: 'check', hint: '끄면 한 피더의 모든 구간에 가장 굵은 구간의 굵기를 씁니다.' },
        { path: 'cables.mv.margin', label: '설계전류 여유율', step: 0.05, adv: true },
      ]),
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
      { type: 'group', label: '부대 비용 (선택)' },
      { path: 'econ.includeTrench', label: '트렌치 공사비 포함', type: 'check' },
      { path: 'econ.trenchCost', label: '트렌치 단가', unit: '원/m', step: 5000, show: (p) => p.econ.includeTrench },
      { path: 'econ.includeStation', label: '수배전반 설비비 포함', type: 'check' },
      { path: 'econ.stationFixed', label: '수배전반 1대 고정비', unit: '백만원', step: 10, show: (p) => p.econ.includeStation },
      { path: 'econ.transformerPerKva', label: '변압기 단가', unit: '원/kVA', step: 1000, show: (p) => p.econ.includeStation },
    ],
  },
];

/** 스윕에 쓸 수 있는 변수 */
export const SWEEP_AXES = [
  { id: 'stations', label: '22.9kV 수배전반 수', path: 'station.count', unit: '대', defaults: '6, 8, 10, 12, 16, 20, 25, 32, 40, 50' },
  {
    id: 'inverterKw',
    label: '인버터 정격 (kW)',
    unit: 'kW',
    defaults: '125, 200, 250, 320, 350',
    apply: (p, v) => {
      p.inverter.maxKva = Math.round(v * (p.inverter.maxKva / Math.max(1, p.inverter.ratedKw)));
      p.inverter.ratedKw = v;
    },
  },
  { id: 'band', label: '남북 도로 사이 구조물 수', path: 'layout.tablesPerBand', unit: '개', defaults: '4, 6, 8, 10, 14' },
  { id: 'vd', label: '전압강하 한도 (%)', path: 'cables.dcString.vdLimit|cables.lv.vdLimit|cables.dcMain.vdLimit', unit: '%', defaults: '1, 1.5, 2, 3' },
  { id: 'feeder', label: '피더 1회선 한도 (MVA)', path: 'mv.feederMaxMva', unit: 'MVA', defaults: '10, 15, 20, 25' },
  { id: 'pitch', label: '행 간격 (m)', path: 'layout.rowPitch', unit: 'm', defaults: '7, 8, 9, 10, 12' },
];

export const SWEEP_SERIES = [
  { id: 'none', label: '나누지 않음' },
  { id: 'placement', label: '인버터 배치', path: 'inverter.placement', values: ['center', 'roadside', 'station'], names: { center: '어레이 내부', roadside: '도로변', station: '수배전반 옆' } },
  { id: 'lvMetal', label: '저압 도체 재질', path: 'cables.lv.family|cables.dcMain.family', values: ['lv-al', 'lv-cu'], names: { 'lv-al': '알루미늄', 'lv-cu': '동' } },
  { id: 'mvMetal', label: '22.9kV 도체 재질', path: 'cables.mv.family', values: ['mv-cu', 'mv-al'], names: { 'mv-cu': '동 (CNCV-W)', 'mv-al': '알루미늄 (TR-CNCE-W/AL)' } },
  { id: 'topology', label: '22.9kV 구성', path: 'mv.topology', values: ['radial', 'chain', 'loop'], names: { radial: '방사형', chain: '직렬', loop: '루프' } },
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
    label: '총비용 (케이블 + 손실 + 부대)',
    unit: '억원',
    scale: 1e-8,
    parts: [
      { key: 'costDcString', series: 'dc' },
      { key: 'costCollector', series: 'col' },
      { key: 'costMv', series: 'mv' },
      { key: 'costLoss', series: 'loss' },
      { key: 'costTrench', series: 'trench' },
      { key: 'costStation', series: 'equip' },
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
  mv: { label: '22.9kV', color: '--s-mv' },
  loss: { label: '손실 (현재가치)', color: '--s-loss' },
  trench: { label: '트렌치', color: '--s-trench' },
  equip: { label: '수배전반 설비', color: '--s-equip' },
  cu: { label: '동', color: '--s-cu' },
  al: { label: '알루미늄', color: '--s-al' },
};
