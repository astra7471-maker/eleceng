// src 를 묶어 단일 HTML 두 가지를 만든다.
//   dist/pv-cable-planner.html : 더블클릭으로 여는 단독 파일 (CSV·JSON 파일 저장 버튼 포함)
//   dist/artifact.html         : Claude 아티팩트 게시용 조각 (doctype/html/head/body 없이 내용만)
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TITLE = '태양광 단지 배선 비교기';
const FONTS = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans+KR:wght@400;500;600&display=swap';

async function bundle(standalone) {
  const out = await build({
    entryPoints: [resolve(root, 'src/ui/main.js')],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    write: false,
    charset: 'utf8',
    define: { __STANDALONE__: standalone ? 'true' : 'false' },
  });
  // 인라인 스크립트 안에서 태그로 오해될 수 있는 문자열을 피한다
  return out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
}

const css = readFileSync(resolve(root, 'src/ui/style.css'), 'utf8');
const fallback = `<div id="app"><p style="padding:24px">배선 비교기를 불러오는 중입니다. 화면이 계속 비어 있으면 브라우저의 자바스크립트 설정을 확인하세요.</p></div>`;

mkdirSync(resolve(root, 'dist'), { recursive: true });

const jsStandalone = await bundle(true);
writeFileSync(
  resolve(root, 'dist/pv-cable-planner.html'),
  `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${TITLE}</title>
<link rel="stylesheet" href="${FONTS}">
<style>
${css}
</style>
</head>
<body>
${fallback}
<script>
${jsStandalone}
</script>
</body>
</html>
`,
);

const jsArtifact = await bundle(false);
writeFileSync(
  resolve(root, 'dist/artifact.html'),
  `<title>${TITLE}</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="${FONTS}">
<style>
${css}
</style>
${fallback}
<script>
${jsArtifact}
</script>
`,
);

const kb = (s) => `${(Buffer.byteLength(s) / 1024).toFixed(0)} KB`;
console.log(`dist/pv-cable-planner.html  (스크립트 ${kb(jsStandalone)}, 스타일 ${kb(css)})`);
console.log(`dist/artifact.html          (스크립트 ${kb(jsArtifact)})`);
