// 사용법: node scripts/cli.mjs [시나리오.json] [--set path=value ...]
// 시나리오 하나를 계산해 요약을 출력한다.
import { readFileSync } from 'node:fs';
import { evaluate, summarize, setPath, DEFAULT_PARAMS, clone } from '../src/engine/index.js';

const args = process.argv.slice(2);
let params = clone(DEFAULT_PARAMS);
const sets = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--set') sets.push(args[++i]);
  else params = JSON.parse(readFileSync(args[i], 'utf8'));
}
for (const kv of sets) {
  const eq = kv.indexOf('=');
  const raw = kv.slice(eq + 1);
  let v;
  try { v = JSON.parse(raw); } catch { v = raw; }
  setPath(params, kv.slice(0, eq), v);
}
const r = evaluate(params);
const s = summarize(r);
const f = (v, d = 1) => Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d });
console.log(`[${s.name}] DC ${f(s.dcMWp)} MWp / AC ${f(s.acMW)} MW · 부지 ${f(r.totals.areaHa)} ha (${f(r.totals.mwpPerHa, 2)} MWp/ha) · 계산 ${r.ms} ms`);
console.log(`  구조물 ${r.totals.nTables.toLocaleString()} · 스트링 ${r.totals.nStrings.toLocaleString()} · 기기 ${s.nDevices} (스트링 ${r.stringsPerDevice}/대) · 수배전반 ${s.nStations} × ${f(s.stationMva, 2)} MVA · 피더 ${s.nFeeders}`);
console.log(`  케이블 연장 km  DC스트링 ${f(s.kmDcString)} | DC간선 ${f(s.kmDcMain)} | 저압 ${f(s.kmLv)} | 22.9kV ${f(s.kmMv)} | 합계 ${f(s.kmTotal)}`);
console.log(`  도체 중량 t     동 ${f(s.cuTon)} | 알루미늄 ${f(s.alTon)}   트렌치 km ${f(s.kmTrench)} (저압 ${f(s.kmTrenchLv)}, 22.9kV ${f(s.kmTrenchMv)})`);
console.log(`  케이블비 억원   DC ${f(s.costDcString / 1e8)} | 집전 ${f(s.costCollector / 1e8)} | 22.9kV ${f(s.costMv / 1e8)} | 합계 ${f(s.costCable / 1e8)}   손실 현재가치 ${f(s.costLoss / 1e8)}`);
console.log(`  전압강하 최대 % DC ${f(s.vdDc, 2)} | 집전 ${f(s.vdCollector, 2)} | 22.9kV ${f(s.vdMv, 2)} | 경로 합 ${f(s.vdWorst, 2)}   피크 손실 ${f(s.lossKw, 0)} kW (${f(s.lossPct, 2)} %)`);
console.log('  물량표');
for (const b of r.boq) {
  console.log(`    ${b.cat.padEnd(9)} ${b.type.padEnd(13)} ${String(b.size).padStart(4)}㎟ ×${b.parallel}  ${String(b.circuits).padStart(5)}회로  ${f(b.cableLen / 1000, 2).padStart(10)} km  ${f(b.cost / 1e8, 2).padStart(8)} 억원`);
}
for (const w of r.warnings) console.log(`  ! [${w.level}] ${w.text}`);
