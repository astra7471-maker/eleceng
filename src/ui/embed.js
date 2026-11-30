// 다른 프로그램(PV 원가견적기)의 화면 안에 iframe 으로 들어갔을 때의 통신.
// 주소에 ?embed 가 붙어 있고 바깥 창이 있으면 내장 모드다.
// 내장 모드에서는 시나리오 저장과 공통 설계 조건을 바깥 프로그램이 맡는다.
//
// 주고받는 메시지(모두 { pvcp: 1, type, ... } 모양):
//   안 → 밖  ready   { catalog }            준비됨. 단가를 매겨 줄 케이블 계열·굵기 목록
//   밖 → 안  init    { state, design, prices }  저장해 둔 화면 상태(없으면 null), 설계 조건, 케이블 단가표
//   밖 → 안  design  { design, prices }     설계 조건이나 단가가 바뀜
//   안 → 밖  state   { state }              화면 상태가 바뀜(바깥에서 저장)
//   안 → 밖  result  { id, export }         지금 보고 있는 안의 물량 요약
//   밖 → 안  eval    { id, name?, ref? }    그 안(지금 보고 있지 않아도 된다)의 물량 요약을 달라
//   안 → 밖  evaluated { id, ask, ref, export }  eval 의 답. 그런 안이 없으면 id 가 비고, 계산하지 못하면 export 가 null

const TAG = 'pvcp';

export function isEmbedded() {
  try {
    return new URLSearchParams(location.search).has('embed') && !!window.parent && window.parent !== window;
  } catch {
    return false;
  }
}

/**
 * 바깥 프로그램과 연결한다.
 * @param handlers {Record<string, (msg: object) => void>} 메시지 종류별 처리기
 * @returns {{ post(type: string, body?: object): void }}
 */
export function connectHost(handlers) {
  window.addEventListener('message', (e) => {
    // 바깥 창이 보낸 것만 받는다(파일로 열면 출처가 비어 있어 출처 문자열로는 가릴 수 없다)
    if (e.source !== window.parent) return;
    const d = e.data;
    if (!d || d[TAG] !== 1 || typeof d.type !== 'string') return;
    const fn = Object.prototype.hasOwnProperty.call(handlers, d.type) ? handlers[d.type] : null;
    if (typeof fn === 'function') fn(d);
  });
  return {
    post(type, body) {
      try {
        window.parent.postMessage({ [TAG]: 1, type, ...(body || {}) }, '*');
      } catch {
        /* 바깥 창이 사라졌으면 무시 */
      }
    },
  };
}
