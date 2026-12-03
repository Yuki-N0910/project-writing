// 스크리브너(.scriv) 가져오기.
// .scriv는 폴더라서 아이패드에서는 고를 수 없음 → 스크리브너 백업(.scriv.zip)이나 .scriv를 압축한 zip을 받는다.
// 맥 브라우저에서는 .scriv 폴더를 그대로 골라도 된다.
import { unzipSync, strFromU8 } from './vendor-zip.js';

// RTF → 일반 텍스트. 스크리브너는 한글을 \uc0呢0 같은 유니코드 이스케이프로 저장한다.
export function rtfToText(rtf) {
  let out = '', i = 0, depth = 0, uc = 1, skip = 0;
  const skipDepth = []; // 이 깊이 이상은 버림 (글꼴표, 색상표, \* 그룹 등)
  const ignoreDest = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer', 'listtable', 'listoverridetable', 'expandedcolortbl', 'generator', 'themedata', 'datastore', 'latentstyles', 'xmlnstbl', 'rsidtbl', 'mmathPr']);
  const skipping = () => skipDepth.length && depth >= skipDepth[skipDepth.length - 1];
  const emit = s => { if (!skipping()) out += s; };
  while (i < rtf.length) {
    const c = rtf[i];
    if (c === '{') { depth++; i++; if (rtf.startsWith('\\*', i)) { skipDepth.push(depth); } continue; }
    if (c === '}') { if (skipDepth.length && depth === skipDepth[skipDepth.length - 1]) skipDepth.pop(); depth--; i++; continue; }
    if (c === '\\') {
      const n = rtf[i + 1];
      if (n === '\\' || n === '{' || n === '}') { if (skip > 0) skip--; else emit(n); i += 2; continue; }
      if (n === '\n' || n === '\r') { emit('\n'); i += 2; continue; }
      if (n === '~') { emit(' '); i += 2; continue; }
      if (n === "'") {
        const hex = rtf.substr(i + 2, 2); i += 4;
        if (skip > 0) { skip--; continue; }
        emit(String.fromCharCode(parseInt(hex, 16))); continue;
      }
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i, i + 40));
      if (!m) { i++; continue; }
      i += m[0].length;
      const word = m[1], arg = m[2] !== undefined ? Number(m[2]) : null;
      if (ignoreDest.has(word)) { skipDepth.push(depth); continue; }
      if (word === 'uc') { uc = arg ?? 1; continue; }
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
  return out.replace(/ /g, ' ').replace(/\n{3,}/g, '\n\n').replace(/^\s+|\s+$/g, '');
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
