// 스크리브너(.scriv) 가져오기.
// .scriv는 폴더라서 아이패드에서는 고를 수 없음 → 스크리브너 백업(.scriv.zip)이나 .scriv를 압축한 zip을 받는다.
// 맥 브라우저에서는 .scriv 폴더를 그대로 골라도 된다.
import { unzipSync, strFromU8 } from './vendor-zip.js';

// RTF → 일반 텍스트. 스크리브너는 한글을 \uc0呢0 같은 유니코드 이스케이프로 저장한다.
// RTF의 \'hh는 '코드 페이지' 바이트. 한글 윈도·옛 맥 스크리브너는 EUC-KR(CP949)로 저장해서
// 바이트를 모아 그 인코딩으로 풀어야 한글이 됨 (하나씩 서양 문자로 바꾸면 'ÀÌ¹ø'처럼 깨짐)
const CP = { 949: 'euc-kr', 10003: 'euc-kr', 932: 'shift_jis', 10001: 'shift_jis', 936: 'gbk', 950: 'big5', 65001: 'utf-8', 10000: 'macintosh',
  1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253', 1254: 'windows-1254', 1255: 'windows-1255', 1256: 'windows-1256', 1257: 'windows-1257', 1258: 'windows-1258', 874: 'windows-874' };
const CHARSET = { 77: 'macintosh', 128: 'shift_jis', 129: 'euc-kr', 130: 'euc-kr', 134: 'gbk', 136: 'big5', 161: 'windows-1253', 162: 'windows-1254',
  177: 'windows-1255', 178: 'windows-1256', 186: 'windows-1257', 204: 'windows-1251', 222: 'windows-874', 238: 'windows-1250' };
const decoders = {};
const decode = (bytes, enc) => { try { return (decoders[enc] ||= new TextDecoder(enc)).decode(new Uint8Array(bytes)); } catch { return String.fromCharCode(...bytes); } };
export function rtfToText(rtf) {
  let out = '', i = 0, depth = 0, uc = 1, skip = 0;
  // 기본 코드 페이지와 글꼴별 문자 집합 ({\f1\fnil\fcharset129 AppleMyungjo;} 같은 것)
  const baseEnc = CP[Number(/\\ansicpg(\d+)/.exec(rtf)?.[1])] || 'windows-1252';
  const fontEnc = {};
  for (const m of rtf.matchAll(/\\f(\d+)(?:\\[a-z]+-?\d* ?)*?\\fcharset(\d+)/g)) fontEnc[m[1]] = CHARSET[m[2]];
  let enc = baseEnc, bytes = []; const encStack = [];
  const flush = () => { if (bytes.length) { const t = decode(bytes, enc); bytes = []; if (!skipping()) out += t; } };
  const skipDepth = []; // 이 깊이 이상은 버림 (글꼴표, 색상표, \* 그룹 등)
  const ignoreDest = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer', 'listtable', 'listoverridetable', 'expandedcolortbl', 'generator', 'themedata', 'datastore', 'latentstyles', 'xmlnstbl', 'rsidtbl', 'mmathPr']);
  const skipping = () => skipDepth.length && depth >= skipDepth[skipDepth.length - 1];
  const emit = s => { if (!skipping()) out += s; };
  while (i < rtf.length) {
    const c = rtf[i];
    if (c !== '\\') flush();
    if (c === '{') { encStack.push(enc); depth++; i++; if (rtf.startsWith('\\*', i)) { skipDepth.push(depth); } continue; }
    if (c === '}') { if (skipDepth.length && depth === skipDepth[skipDepth.length - 1]) skipDepth.pop(); depth--; if (encStack.length) enc = encStack.pop(); i++; continue; }
    if (c === '\\') {
      const n = rtf[i + 1];
      if (n !== "'") flush(); // 모아 둔 글자를 먼저 씀 (줄바꿈보다 늦게 쓰면 '”'가 다음 문단 앞으로 밀림)
      if (n === '\\' || n === '{' || n === '}') { if (skip > 0) skip--; else emit(n); i += 2; continue; }
      if (n === '\n' || n === '\r') { emit('\n'); i += 2; continue; }
      if (n === '~') { emit('\u00a0'); i += 2; continue; }
      if (n === '_') { emit('\u2011'); i += 2; continue; }
      if (n === '-') { i += 2; continue; } // 줄 끝 선택 하이픈: 글자에는 없음
      if (n === "'") {
        const hex = rtf.substr(i + 2, 2); i += 4;
        if (skip > 0) { skip--; continue; }
        if (!skipping()) bytes.push(parseInt(hex, 16)); // 이어지는 바이트를 모았다가 한 번에 풂
        continue;
      }
      flush();
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i, i + 40));
      if (!m) { i++; continue; }
      i += m[0].length;
      const word = m[1], arg = m[2] !== undefined ? Number(m[2]) : null;
      if (ignoreDest.has(word)) { skipDepth.push(depth); continue; }
      if (word === 'uc') { uc = arg ?? 1; continue; }
      if (word === 'f' && arg != null) { enc = fontEnc[arg] || baseEnc; continue; } // 글꼴이 바뀌면 그 글꼴의 문자 집합으로
      if (word === 'u') { let code = arg; if (code < 0) code += 65536; emit(String.fromCharCode(code)); skip = uc; continue; }
      if (word === 'par' || word === 'line') { emit('\n'); continue; }
      if (word === 'tab') { emit('\t'); continue; }
      if (word === 'emdash') { emit('—'); continue; }
      if (word === 'endash') { emit('–'); continue; }
      if (word === 'lquote') { emit('‘'); continue; }
      if (word === 'rquote') { emit('’'); continue; }
      if (word === 'ldblquote') { emit('“'); continue; }
      if (word === 'rdblquote') { emit('”'); continue; }
      if (word === 'bullet') { emit('•'); continue; }
      continue;
    }
    if (c === '\r' || c === '\n') { i++; continue; }
    if (skip > 0) { skip--; i++; continue; }
    emit(c); i++;
  }
  flush();
  // 원문 그대로: 빈 줄·공백을 줄이거나 바꾸지 않음. 파일 끝에 붙은 줄바꿈만 뗌
  return out.replace(/\n+$/, '');
}

// 파일 목록 { '경로': Uint8Array } 로 통일
async function filesFromZip(file) {
  const all = unzipSync(new Uint8Array(await file.arrayBuffer()));
  return all;
}
async function filesFromFolder(fileList) {
  const out = {};
  for (const f of fileList) {
    if (!/\.scrivx$|content\.rtf$|content\.txt$/i.test(f.name)) continue; // 필요한 것만 읽음
    out[f.webkitRelativePath || f.name] = new Uint8Array(await f.arrayBuffer());
  }
  return out;
}

export async function readScrivener(input) {
  const files = input instanceof File ? await filesFromZip(input) : await filesFromFolder(input);
  const paths = Object.keys(files);
  const scrivxPath = paths.find(p => /\.scrivx$/i.test(p) && !p.includes('__MACOSX'));
  if (!scrivxPath) throw new Error('스크리브너 프로젝트(.scrivx)를 찾지 못했어요. .scriv 폴더를 압축한 zip이나 스크리브너 백업 파일을 골라주세요.');
  const base = scrivxPath.slice(0, scrivxPath.lastIndexOf('/') + 1); // xxx.scriv/
  const projectTitle = (scrivxPath.split('/').slice(-2, -1)[0] || scrivxPath).replace(/\.scriv$/i, '').replace(/\.scrivx$/i, '');
  const xml = new DOMParser().parseFromString(strFromU8(files[scrivxPath]), 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('프로젝트 파일을 읽지 못했어요.');

  const textOf = uuid => {
    const p3 = files[`${base}Files/Data/${uuid}/content.rtf`];          // 스크리브너 3
    const p3t = files[`${base}Files/Data/${uuid}/content.txt`];
    const p2 = files[`${base}Files/Docs/${uuid}.rtf`];                   // 스크리브너 2 (ID가 숫자)
    if (p3) return rtfToText(strFromU8(p3, true));
    if (p3t) return strFromU8(p3t);
    if (p2) return rtfToText(strFromU8(p2, true));
    return '';
  };
  const conv = item => {
    const type = item.getAttribute('Type') || '';
    const uuid = item.getAttribute('UUID') || item.getAttribute('ID');
    const title = item.querySelector(':scope > Title')?.textContent?.trim() || '제목 없음';
    const kids = [...(item.querySelector(':scope > Children')?.children || [])].filter(c => c.tagName === 'BinderItem');
    if (type === 'TrashFolder') return null;
    const isFolder = /Folder/.test(type) || kids.length > 0;
    if (!isFolder) {
      if (type && !/Text/.test(type)) return null; // PDF, 이미지, 웹페이지 같은 자료는 건너뜀
      return { type: 'doc', title, text: textOf(uuid) };
    }
    const children = kids.map(conv).filter(Boolean);
    const own = textOf(uuid);
    if (own) children.unshift({ type: 'doc', title: `${title} (폴더 메모)`, text: own });
    if (type === 'ResearchFolder' && !children.length) return null; // 글이 없는 자료 폴더는 건너뜀
    // 스크리브너 아이콘(예: 'Book Green', 'Notebook')이 책이면 책 모양 + 색으로
    const iconName = item.querySelector(':scope > MetaData > IconFileName')?.textContent || '';
    let icon = '', color = '';
    if (/book/i.test(iconName)) {
      icon = 'book';
      const m = iconName.toLowerCase();
      color = /red|pink/.test(m) ? 'red' : /orange|brown/.test(m) ? 'orange' : /yellow|gold/.test(m) ? 'yellow' : /green/.test(m) ? 'green'
        : /blue|cyan|teal/.test(m) ? 'blue' : /purple|violet/.test(m) ? 'purple' : '';
    }
    return { type: 'folder', title, children, icon, color };
  };
  const binder = xml.querySelector('Binder');
  if (!binder) throw new Error('바인더를 찾지 못했어요.');
  const tree = [...binder.children].filter(c => c.tagName === 'BinderItem').map(conv).filter(Boolean);
  let docs = 0, chars = 0;
  const count = n => { if (n.type === 'doc') { docs++; chars += n.text.length; } else n.children.forEach(count); };
  tree.forEach(count);
  return { title: projectTitle, tree, docs, chars };
}
