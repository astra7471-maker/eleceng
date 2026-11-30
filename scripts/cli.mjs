// 사용법: node scripts/cli.mjs [시나리오.json] [--set path=value ...] [--kv 33]
// 시나리오 하나를 계산해 요약을 출력한다. --kv 는 내부망 전압(피더 한도·케이블 계열을 함께 맞춘다).
import { readFileSync } from 'node:fs';
import { evaluate, summarize, setPath, setMvVoltage, DEFAULT_PARAMS, clone } from '../src/engine/index.js';

const args = process.argv.slice(2);
let params = clone(DEFAULT_PARAMS);
const sets = [];
let kvArg = 0;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--set') sets.push(args[++i]);
  else if (args[i] === '--kv') kvArg = Number(args[++i]);
  else params = JSON.parse(readFileSync(args[i], 'utf8'));
}
for (const kv of sets) {
  const eq = kv.indexOf('=');
  const raw = kv.slice(eq + 1);
  let v;
  try { v = JSON.parse(raw); } catch { v = raw; }
  setPath(params, kv.slice(0, eq), v);
}
if (kvArg > 0) setMvVoltage(params, kvArg);
const r = evaluate(params);
const s = summarize(r);
const mv = r.mvName;
const f = (v, d = 1) => Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d });
console.log(`[${s.name}] DC ${f(s.dcMWp)} MWp / AC ${f(s.acMW)} MW · 부지 ${f(r.totals.areaHa)} ha (${f(r.totals.mwpPerHa, 2)} MWp/ha) · 계산 ${r.ms} ms`);
console.log(`  구조물 ${r.totals.nTables.toLocaleString()} · 스트링 ${r.totals.nStrings.toLocaleString()} · 기기 ${s.nDevices} (스트링 ${r.stringsPerDevice}/대) · 수배전반 ${s.nStations} × ${f(s.stationMva, 2)} MVA · 내부망 ${mv} · 피더 ${s.nFeeders} (한도 ${r.params.mv.feederMaxMva} MVA)`);
console.log(`  케이블 연장 km  DC스트링 ${f(s.kmDcString)} | DC간선 ${f(s.kmDcMain)} | 저압 ${f(s.kmLv)} | ${mv} ${f(s.kmMv)} | 합계 ${f(s.kmTotal)}`);
console.log(`  도체 중량 t     동 ${f(s.cuTon)} | 알루미늄 ${f(s.alTon)}   트렌치 km ${f(s.kmTrench)} (노선 ${f(s.kmTrenchRoute)})`);
console.log(`  케이블비 억원   DC ${f(s.costDcString / 1e8)} | 집전 ${f(s.costCollector / 1e8)} | ${mv} ${f(s.costMv / 1e8)} | 합계 ${f(s.costCable / 1e8)}   손실 현재가치 ${f(s.costLoss / 1e8)}`);
console.log(`  총비용 억원     ${f(s.costTotal / 1e8)} = 케이블 ${f(s.costCable / 1e8)} + 포설·단말 ${f(s.costInstall / 1e8)} + 트렌치 ${f(s.costTrench / 1e8)} + 수배전반 설비 ${f(s.costStation / 1e8)}${s.costStationPremium > 0 ? `(33kV 할증 ${f(s.costStationPremium / 1e8)} 포함)` : ''} + 손실 ${f(s.costLossInc / 1e8)}   (트렌치 최대 ${s.trenchLines}열, 다조 저감 최저 ${f(s.groupFactor, 2)})`);
console.log(`  전압강하 최대 % DC ${f(s.vdDc, 2)} | 집전 ${f(s.vdCollector, 2)} | ${mv} ${f(s.vdMv, 2)} | 경로 합 ${f(s.vdWorst, 2)}   피크 손실 ${f(s.lossKw, 0)} kW (${f(s.lossPct, 2)} %)`);
console.log('  물량표');
for (const b of r.boq) {
  console.log(`    ${b.cat.padEnd(9)} ${b.type.padEnd(13)} ${String(b.size).padStart(4)}㎟ ×${b.parallel}  ${String(b.circuits).padStart(5)}회로  ${f(b.cableLen / 1000, 2).padStart(10)} km  ${f(b.cost / 1e8, 2).padStart(8)} 억원`);
}
for (const w of r.warnings) console.log(`  ! [${w.level}] ${w.text}`);
