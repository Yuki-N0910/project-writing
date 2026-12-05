// 글쓰기 도우미: 여닫는 기호 짝 넣기, 이름 바꿀 때 조사 맞추기, 작품별 집필 기록
import { EditorView, keymap } from './vendor-cm.js';

/* ───────────── 여닫는 기호: 여는 것을 치면 닫는 것도 같이 ───────────── */
export const PAIRS = {
  '(': ')', '[': ']', '{': '}', '<': '>', '“': '”', '‘': '’', '「': '」', '『': '』', '《': '》', '〈': '〉',
  '【': '】', '〔': '〕', '«': '»', '（': '）', '［': '］', '｛': '｝', '＜': '＞',
};
const CLOSERS = new Set(Object.values(PAIRS));
const OPEN_BEFORE = /[\s(\[{<“‘「『《〈【〔«（［｛＜—–-]/; // 이 글자 뒤의 곧은 따옴표는 여는 따옴표
const PAIR_BEFORE = /^$|[\s)\]}>”’」』》〉】〕»）］｝＞,.!?…~·:;]/; // 이 글자 앞에서만 닫는 짝을 같이 넣음 (낱말 앞에선 안 넣음)

// 곧은 따옴표(" ')를 둥근 따옴표로: 앞이 줄 처음·공백·여는 기호면 여는 것, 아니면 닫는 것
export function curlyQuote(ch, prev) {
  const open = !prev || OPEN_BEFORE.test(prev);
  return ch === '"' ? (open ? '“' : '”') : (open ? '‘' : '’');
}

const pairInput = EditorView.inputHandler.of((view, from, to, text) => {
  if ([...text].length !== 1 || view.state.readOnly) return false;
  const { state } = view;
  let ch = text;
  if (ch === '"' || ch === "'") ch = curlyQuote(ch, from > 0 ? state.sliceDoc(from - 1, from) : '');
  const next = state.sliceDoc(to, to + 1);
  // 닫는 기호를 쳤는데 바로 뒤가 같은 닫는 기호면 넘어가기만 (짝으로 들어간 것을 두 번 치지 않게)
  if (CLOSERS.has(ch) && from === to && next === ch) {
    view.dispatch({ selection: { anchor: from + 1 }, scrollIntoView: true, userEvent: 'input.type' });
    return true;
  }
  const close = PAIRS[ch];
  if (close) {
    if (from !== to) { // 고른 글을 감쌈
      view.dispatch({ changes: [{ from, insert: ch }, { from: to, insert: close }], selection: { anchor: from + 1, head: to + 1 }, userEvent: 'input.type' });
      return true;
    }
    if (PAIR_BEFORE.test(next)) {
      view.dispatch({ changes: { from, to, insert: ch + close }, selection: { anchor: from + 1 }, scrollIntoView: true, userEvent: 'input.type' });
      return true;
    }
  }
  if (ch !== text) { // 둥근 따옴표로 바꿔 넣기만
    view.dispatch({ changes: { from, to, insert: ch }, selection: { anchor: from + 1 }, scrollIntoView: true, userEvent: 'input.type' });
    return true;
  }
  return false;
});
// 빈 짝 사이에서 지우면 둘 다 지움: “|” → |
export function deletePair(view) {
  const { state } = view; const r = state.selection.main;
  if (!r.empty || r.head === 0) return false;
  const a = state.sliceDoc(r.head - 1, r.head), b = state.sliceDoc(r.head, r.head + 1);
  if (!PAIRS[a] || PAIRS[a] !== b) return false;
  view.dispatch({ changes: { from: r.head - 1, to: r.head + 1 }, scrollIntoView: true, userEvent: 'delete.backward' });
  return true;
}
export const autoPairs = [pairInput, keymap.of([{ key: 'Backspace', run: deletePair }])];

/* ───────────── 조사 맞추기: 루시아는 → 루시안은 ───────────── */
const HANGUL = /[가-힣]/;
// 마지막 글자 받침: null(한글 아님) | 0(없음) | 받침 번호 (8 = ㄹ)
export function finalConsonant(word) {
  const c = word.charCodeAt(word.length - 1);
  if (!(c >= 0xac00 && c <= 0xd7a3)) return null;
  return (c - 0xac00) % 28;
}
// [받침 있을 때, 없을 때, 뒤에 무엇이 와도 되는지(어미가 붙는 것)]
const JOSA = [
  ['이에요', '예요'], ['이었', '였', true], ['이지만', '지만'], ['이라고', '라고'], ['이라는', '라는'], ['이라도', '라도'], ['이나마', '나마'],
  ['으로서', '로서'], ['으로써', '로써'], ['으로', '로'], ['이랑', '랑'], ['이라', '라'], ['이란', '란'], ['이며', '며'], ['이고', '고'],
  ['이든', '든'], ['이여', '여'], ['이다', '다'], ['이야', '야'], ['이나', '나'], ['은', '는'], ['을', '를'], ['과', '와'], ['이', '가'], ['아', '야'],
];
const FOLLOW_OK = /^$|^[^가-힣]|^[의도만요은는을를]/; // 조사 뒤에 와도 되는 것
const forms = (pair, fc) => {
  // 받침 있음/없음에 맞는 모양. (으)로는 ㄹ 받침이면 '로'
  if (pair[0].startsWith('으로')) return fc && fc !== 8 ? pair[0] : pair[1];
  return fc ? pair[0] : pair[1];
};
// 바꾼 낱말 바로 뒤의 조사를 새 낱말에 맞게: { len: 원래 조사 길이, text: 바뀐 조사 } 또는 null
export function fixJosa(oldWord, newWord, after) {
  const fo = finalConsonant(oldWord), fn = finalConsonant(newWord);
  if (fn == null) return null; // 새 이름이 한글로 안 끝나면(Lucy 등) 그대로
  for (const pair of JOSA) {
    // 원래 이름이 한글이 아니면(Lucia 등) 받침을 모르니 어느 모양이든 붙어 있는 조사를 봄
    const cur = fo == null ? [pair[0], pair[1]].find(f => after.startsWith(f)) : forms(pair, fo);
    if (!cur || !after.startsWith(cur)) continue;
    const rest = after.slice(cur.length);
    if (!pair[2] && !FOLLOW_OK.test(rest)) continue;
    let p = pair;
    // '야': 받침 없는 이름 뒤 '야'는 부르는 말(아/야)일 수도, '~이야'일 수도 → 뒤가 문장 끝이면 '이야'
    if (cur === '야' && pair[0] === '이야' && !/^($|[.?…"”’'」』)]|\s*$)/.test(rest)) continue;
    const want = forms(p, fn);
    return want === cur ? null : { len: cur.length, text: want };
  }
  return null;
}
// 바꾸기 한 곳: text[i..i+old.length]를 new로, 조사까지 맞춤 → { from, to, insert }
export function replaceAt(text, i, oldWord, newWord) {
  const j = fixJosa(oldWord, newWord, text.slice(i + oldWord.length, i + oldWord.length + 6));
  return j ? { from: i, to: i + oldWord.length + j.len, insert: newWord + j.text } : { from: i, to: i + oldWord.length, insert: newWord };
}
export function findAll(text, q) {
  const out = []; if (!q) return out;
  for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) out.push(i);
  return out;
}
export const isHangul = ch => HANGUL.test(ch);

/* ───────────── 작품별 집필 기록 ─────────────
   writer.writeLog = { 작품id: { 'YYYY-MM-DD': { 기기id: [그 기기가 그날 직접 쓴 글자 수(늘어난 만큼 − 지운 만큼), 마지막 시각] } } }
   기기마다 자기 칸에만 적음 → 합칠 때 칸마다 늦은 것을 쓰고, 그날 쓴 양 = 모든 기기 칸의 합.
   (다른 기기에서 넘어온 글은 세지 않으니, 기기마다 전체 글자 수가 잠깐 달라도 틀리지 않음) */
const dayCells = v => {
  if (Array.isArray(v)) return {}; // 1.5.0~1.5.1 기록(전체 글자 수 기준점 방식)은 기기마다 어긋날 수 있어 버림
  const out = {};
  for (const [k, c] of Object.entries(v || {})) if (Array.isArray(c) && c.length === 2 && typeof c[0] === 'number') out[k] = c;
  return out;
};
export function mergeLog(a, b) {
  const out = {};
  for (const src of [a || {}, b || {}]) for (const [w, days] of Object.entries(src)) {
    const o = out[w] ||= {};
    for (const [d, v] of Object.entries(days || {})) {
      const cur = o[d] ||= {};
      for (const [dev, c] of Object.entries(dayCells(v))) if (!cur[dev] || c[1] > cur[dev][1]) cur[dev] = [...c];
    }
  }
  return out;
}
export const daySum = v => Object.values(dayCells(v)).reduce((a, c) => a + c[0], 0);
export const localDay = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
