import { store, countChars, deviceName, isHidden } from './store.js';
import { sync, merge3 } from './sync.js';
import { drive, redirectUri } from './drive.js';
import { initChat, chatPrefs, MODELS } from './chat.js';
import { readScrivener } from './scriv.js';
import { images, IMG_RE } from './images.js';
import { initTalk } from './talk.js';
import { autoPairs, curlyQuote, replaceAt, findAll, localDay, daySum } from './writing.js';
import { EditorView, EditorState, StateField, StateEffect, Transaction, Decoration, WidgetType, keymap, drawSelection, history, historyKeymap, defaultKeymap, search, searchKeymap, openSearchPanel, closeSearchPanel, searchPanelOpen, highlightSelectionMatches } from './vendor-cm.js';

// 이 앱의 구글 OAuth 클라이언트 ID (공개돼도 되는 값). 기기마다 붙여넣지 않아도 되게 기본값으로 넣어둠.
const DEFAULT_CLIENT_ID = '798038494695-7kgng1r128t78jqqk5017iji1tikh0af.apps.googleusercontent.com';
if (!localStorage.getItem('writer.clientId')) localStorage.setItem('writer.clientId', DEFAULT_CLIENT_ID);

const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  kids.flat().forEach(k => k != null && e.append(k));
  return e;
};
const fmt = n => n.toLocaleString('ko-KR');
// 아이폰: 화면 맨 위에 시스템 블러가 걸려서, 휴대폰 위쪽 띠(사이드바 버튼·제목)를 그 아래로 내림
if (/iPhone|iPod/.test(navigator.userAgent)) document.documentElement.classList.add('iphone');
const narrow = () => matchMedia('(max-width: 759px)').matches;
const SVG = {
  chev: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg>',
  folder: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M2 5.2c0-.9.7-1.7 1.7-1.7h3.2l1.6 1.8h5.8c.9 0 1.7.7 1.7 1.7v6.3c0 .9-.8 1.7-1.7 1.7H3.7c-1 0-1.7-.8-1.7-1.7z"/></svg>',
  doc: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M4.5 2.5h5.7l3.3 3.3v8c0 .9-.7 1.7-1.7 1.7H4.5c-.9 0-1.7-.8-1.7-1.7V4.2c0-.9.8-1.7 1.7-1.7z"/><path d="M10 2.6v3.4h3.4M6 9.5h6M6 12h4"/></svg>',
  // 책: 표지 + 책갈피. 모든 책이 같은 모양이고 색만 다름 (표지는 같은 색을 옅게 채움)
  book: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M4.2 2.5H14v10.8H5.1c-.6 0-1.1.5-1.1 1.1s.5 1.1 1.1 1.1H14" /><path d="M4.2 2.5h9.8v10.8H5.1c-.4 0-.8.1-1.1.3V3.3c0-.4.4-.8.8-.8z" fill="currentColor" fill-opacity=".2" stroke="none"/><path d="M4 14.4V3.3c0-.4.4-.8.8-.8"/><path d="M7.5 2.6v5.2l1.4-1 1.4 1V2.6"/></svg>',
  trash: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h12M7.2 5V3.6c0-.6.5-1.1 1.1-1.1h1.4c.6 0 1.1.5 1.1 1.1V5M4.6 5l.7 9.3c.1.9.8 1.7 1.7 1.7h4c.9 0 1.6-.8 1.7-1.7L13.4 5M7.5 8v5M10.5 8v5"/></svg>',
  more: '<svg viewBox="0 0 18 18" fill="currentColor"><circle cx="4" cy="9" r="1.4"/><circle cx="9" cy="9" r="1.4"/><circle cx="14" cy="9" r="1.4"/></svg>',
};
// 책 색: 어느 테마에서나 잘 보이는 차분한 일곱 가지
const BOOK_COLORS = [['gray', '', '회색'], ['red', '#e0524f', '빨강'], ['orange', '#ee8a3c', '주황'], ['yellow', '#d9a915', '노랑'], ['green', '#3fa45b', '초록'], ['blue', '#3d82e6', '파랑'], ['purple', '#8b68d2', '보라']];
const bookColor = c => BOOK_COLORS.find(x => x[0] === c)?.[1] || '';
const nodeIcon = n => {
  if (n.type !== 'folder') return svgEl(SVG.doc, 'ico');
  if (n.icon !== 'book') return svgEl(SVG.folder, 'ico');
  const s = svgEl(SVG.book, 'ico book'); const c = bookColor(n.color); if (c) s.style.color = c; return s;
};
const svgEl = (html, cls) => { const s = document.createElement('span'); s.className = cls; s.innerHTML = html; return s; };

const ui = {
  selected: localStorage.getItem('writer.selected') || null,
  expanded: new Set(JSON.parse(localStorage.getItem('writer.expanded') || '[]')),
  segs: [],      // 지금 편집기에 열린 문서들
  focused: null, // 커서가 있는 문서
};

/* ───────────── 트리 ───────────── */
let treeQueued = false;
function renderTreeSoon() {
  if (treeQueued) return;
  treeQueued = true;
  requestAnimationFrame(() => { treeQueued = false; renderTree(); });
}

function renderTree() {
  const tree = $('#tree');
  const scroll = tree.scrollTop;
  const frag = document.createDocumentFragment();
  // 같은 폴더 안에 같은 이름이 있으면 이름 뒤에 어느 기기에서 언제 만들었는지 붙여서 구분
  const ymd = t => { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };
  const origin = n => ` by ${n.origin || '이전 기기'}${n.createdAt ? '_' + ymd(n.createdAt) : ''}`;
  const walk = (pid, depth) => {
    const kids = store.children(pid);
    const counts = new Map(); kids.forEach(k => counts.set(k.title, (counts.get(k.title) || 0) + 1));
    for (const n of kids) {
      const isFolder = n.type === 'folder';
      const open = ui.expanded.has(n.id);
      const row = el('div', { class: 'row' + (n.id === ui.selected ? ' selected' : '') + (drag?.id === n.id ? ' drag-src' : ''), role: 'treeitem', 'data-id': n.id },
        isFolder ? svgEl(SVG.chev, 'caret' + (open ? ' open' : '')) : el('span', { class: 'caret' }),
        nodeIcon(n),
        el('span', { class: 'name' }, n.title, counts.get(n.title) > 1 ? el('span', { class: 'origin', text: origin(n) }) : null),
        n.dirty && drive.isConnected() ? el('span', { class: 'dot', title: '아직 드라이브에 안 올라감' }) : null,
        el('span', { class: 'cnt', text: isFolder ? '' : (n.chars ? fmt(n.chars) : '') }),
        (() => { const b = el('button', { class: 'more', 'data-more': '1', title: '메뉴', 'aria-label': `${n.title} 메뉴` }); b.innerHTML = SVG.more; return b; })(),
      );
      row.style.paddingLeft = (4 + depth * 16) + 'px';
      frag.append(row);
      if (isFolder && open) walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  // 휴지통: 목록 맨 아래의 특별한 폴더
  const trashed = store.trash();
  const tOpen = ui.expanded.has(TRASH);
  frag.append(el('div', { class: 'row trash-row', role: 'treeitem', 'data-id': TRASH },
    svgEl(SVG.chev, 'caret' + (tOpen ? ' open' : '')), svgEl(SVG.trash, 'ico'),
    el('span', { class: 'name', text: '휴지통' }), el('span', { class: 'cnt', text: trashed.length ? String(trashed.length) : '' })));
  if (tOpen) {
    if (!trashed.length) frag.append(el('div', { class: 'row empty-row', text: '비어 있음' }));
    for (const n of trashed) {
      const row = el('div', { class: 'row trashed', role: 'treeitem', 'data-id': n.id, 'data-trash': '1' },
        el('span', { class: 'caret' }), nodeIcon(n),
        el('span', { class: 'name', text: n.title }),
        (() => { const b = el('button', { class: 'more', 'data-more': '1', title: '메뉴', 'aria-label': `${n.title} 메뉴` }); b.innerHTML = SVG.more; return b; })());
      row.style.paddingLeft = '20px';
      frag.append(row);
    }
  }
  tree.replaceChildren(frag);
  tree.scrollTop = scroll;
  if (drag?.on) { drag.tg = dropTarget(drag.x, drag.y); showDrop(drag.tg); } // 끄는 중에 다시 그려져도 놓을 자리 표시 유지
}

const TRASH = '__trash__';
// 제목은 모두 두 번 연속 눌러야(0.4초 안, 같은 자리) 고치는 상태가 됨. 한 번 누르면 고르기·열기만
const dblTap = (() => { let last = null; return (key, e) => {
  const now = Date.now(), d = last && last.key === key && now - last.t < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 24;
  last = d ? null : { key, t: now, x: e.clientX, y: e.clientY }; return d; }; })();
let treeLast = null;
$('#tree').addEventListener('click', e => {
  if (Date.now() - (ui.suppressClick || 0) < 300) return; // 방금 끌어서 놓은 것
  const row = e.target.closest('.row'); if (!row || !row.dataset.id) return;
  const id = row.dataset.id;
  if (id === TRASH) { toggle(TRASH); return; }
  if (row.dataset.trash) { openTrashMenu(id, row.querySelector('.more') || row); return; }
  const n = store.get(id);
  if (e.target.closest('[contenteditable=true]')) return;
  if (e.target.closest('[data-more]')) { openRowMenu(id, e.target.closest('[data-more]')); return; }
  // 이름을 두 번 연속 누르면 그 자리에서 이름 바꾸기 (첫 번째 누름에 폴더가 접히거나 펼쳐졌으면 되돌림)
  if (e.target.closest('.name') && dblTap('tree:' + id, e)) {
    if (treeLast?.id === id && treeLast.toggled) toggle(id);
    treeLast = null;
    if (id !== ui.selected) select(id, { focusEditor: false });
    // 목록이 다시 그려진 뒤의 줄에서 이름 바꾸기 시작
    requestAnimationFrame(() => { const r = document.querySelector(`#tree .row[data-id="${CSS.escape(id)}"]`); if (r) startRename(r, id); });
    return;
  }
  if (e.target.closest('.caret') && n.type === 'folder') { toggle(id); return; }
  const toggled = n.type === 'folder' && id === ui.selected;
  if (toggled) toggle(id);
  treeLast = { id, toggled };
  select(id, { focusEditor: false });
  $('#tree').focus({ preventScroll: true });
  if (narrow() && n.type === 'doc') document.body.classList.remove('side-open');
});

// 사이드바 맨 위 프로젝트 이름: 눌러서 바로 바꾸기
const projectName = $('#project-name');
projectName.textContent = localStorage.getItem('writer.projectName') || '원고';
projectName.addEventListener('click', e => {
  if (projectName.isContentEditable || !dblTap('project', e)) return; // 두 번 연속 눌러야 이름 바꾸기
  const before = projectName.textContent;
  projectName.contentEditable = 'true'; projectName.focus();
  const r = document.createRange(); r.selectNodeContents(projectName);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  let done = false;
  const finish = save => {
    if (done) return; done = true;
    projectName.contentEditable = 'false';
    const v = projectName.textContent.trim();
    if (save && v && v !== before) { localStorage.setItem('writer.projectName', v); localStorage.setItem('writer.projectNamePending', '1'); projectName.textContent = v; sync.soon(500); }
    else if (save && v) projectName.textContent = v;
    else projectName.textContent = before;
    projectName.scrollLeft = 0;
  };
  const key = e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); projectName.removeEventListener('keydown', key); finish(true); projectName.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); projectName.removeEventListener('keydown', key); finish(false); projectName.blur(); }
  };
  projectName.addEventListener('keydown', key);
  projectName.addEventListener('blur', () => { projectName.removeEventListener('keydown', key); finish(true); }, { once: true });
});

function startRename(row, id, { thenEditor = false } = {}) {
  const name = row.querySelector('.name'); const n = store.get(id);
  if (!name || !n) return;
  name.querySelector('.origin')?.remove(); // 이름만 고치게 출처 표시는 잠시 뺌
  name.contentEditable = 'true';
  name.focus();
  const r = document.createRange(); r.selectNodeContents(name);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  let done = false;
  const finish = async save => {
    if (done) return; done = true;
    name.contentEditable = 'false';
    const v = name.textContent.trim();
    if (save && v && v !== n.title) { await store.rename(id, v); refreshTitle(); sync.soon(); }
    renderTreeSoon();
  };
  name.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return; // 한글 조합 중 엔터는 무시
    if (e.key === 'Enter') { e.preventDefault(); finish(true); if (thenEditor) ui.segs[0]?.focus(); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); if (thenEditor) ui.segs[0]?.focus(); }
  });
  name.addEventListener('blur', () => finish(true), { once: true });
}

function toggle(id, force) {
  const open = force ?? !ui.expanded.has(id);
  open ? ui.expanded.add(id) : ui.expanded.delete(id);
  localStorage.setItem('writer.expanded', JSON.stringify([...ui.expanded]));
  renderTreeSoon();
}

/* ───────────── 끌어서 순서 바꾸기 ─────────────
   손가락: 0.35초 누르고 있으면 들어 올려짐 / 마우스·트랙패드: 누른 채 6px 움직이면 시작.
   들린 줄은 손가락을 1:1로 따라오고, 놓을 자리는 선(앞·뒤) 또는 폴더 강조(안으로)로 보여줌.
   닫힌 폴더 위에 0.7초 머물면 열림. 위·아래 끝에 가면 목록이 저절로 스크롤. Esc로 취소. */
let drag = null;
const dragLine = el('div', { class: 'drop-line', hidden: '' });
document.body.append(dragLine);
function dropTarget(x, y) {
  const hit = document.elementFromPoint(x, y)?.closest('#tree .row');
  if (!hit || hit.classList.contains('empty-row') || hit.dataset.trash) return null;
  if (hit.dataset.id === TRASH) return { row: hit, pos: 'trash' };
  const t = store.get(hit.dataset.id); if (!t) return null;
  if (t.id === drag.id || isUnder(t.id, drag.id)) return null; // 자기 자신·자기 안으로는 못 감
  const r = hit.getBoundingClientRect(); const f = (y - r.top) / r.height;
  const pos = t.type === 'folder' && f > .25 && f < .75 ? 'into' : f < .5 ? 'before' : 'after';
  return { row: hit, node: t, pos };
}
function showDrop(tg) {
  document.querySelectorAll('#tree .drop-into').forEach(r => r.classList.remove('drop-into'));
  dragLine.hidden = true;
  if (!tg) return;
  if (tg.pos === 'into' || tg.pos === 'trash') { tg.row.classList.add('drop-into'); return; }
  const r = tg.row.getBoundingClientRect(); const ico = tg.row.querySelector('.ico').getBoundingClientRect();
  dragLine.hidden = false;
  dragLine.style.left = ico.left + 'px'; dragLine.style.width = (r.right - ico.left - 6) + 'px';
  dragLine.style.top = (tg.pos === 'before' ? r.top : r.bottom) - 1 + 'px';
}
function startDrag(row, x, y) {
  const r = row.getBoundingClientRect();
  const ghost = row.cloneNode(true); ghost.classList.add('drag-ghost'); ghost.classList.remove('selected');
  ghost.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;padding-left:${row.style.paddingLeft}`;
  document.body.append(ghost);
  drag.ghost = ghost; drag.ox = x - r.left; drag.oy = y - r.top; drag.on = true;
  row.classList.add('drag-src'); document.body.classList.add('dragging');
  ghost.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.03)' }], { duration: 160, easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'forwards' });
  navigator.vibrate?.(8);
}
function moveDrag(x, y) {
  drag.x = x; drag.y = y;
  drag.ghost.style.left = (x - drag.ox) + 'px'; drag.ghost.style.top = (y - drag.oy) + 'px';
  const tg = dropTarget(x, y); drag.tg = tg; showDrop(tg);
  // 닫힌 폴더 위에 머물면 열기
  const fid = tg?.pos === 'into' && !ui.expanded.has(tg.node.id) ? tg.node.id : null;
  if (fid !== drag.hoverFolder) { clearTimeout(drag.openTimer); drag.hoverFolder = fid; if (fid) drag.openTimer = setTimeout(() => { toggle(fid, true); }, 700); }
}
function autoScroll() {
  if (!drag?.on) return;
  const t = $('#tree'), r = t.getBoundingClientRect(), edge = 44;
  const v = drag.y < r.top + edge ? -(r.top + edge - drag.y) : drag.y > r.bottom - edge ? drag.y - (r.bottom - edge) : 0;
  if (v) { t.scrollTop += Math.max(-14, Math.min(14, v / 3)); moveDrag(drag.x, drag.y); }
  requestAnimationFrame(autoScroll);
}
async function endDrag(cancel) {
  const d = drag; drag = null;
  clearTimeout(d.pressTimer); clearTimeout(d.openTimer);
  if (!d.on) return;
  showDrop(null); document.body.classList.remove('dragging');
  d.ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120 }).onfinish = () => d.ghost.remove();
  document.querySelectorAll('#tree .drag-src').forEach(r => r.classList.remove('drag-src'));
  ui.suppressClick = Date.now();
  const tg = d.tg;
  if (cancel || !tg) return;
  if (tg.pos === 'trash') {
    await flushAll(); await store.remove(d.id); trashUndo.push(d.id);
    if (ui.selected === d.id || isUnder(ui.selected, d.id)) select(null);
  } else if (tg.pos === 'into') { await store.move(d.id, tg.node.id); toggle(tg.node.id, true); }
  else {
    const sibs = store.children(tg.node.parentId).filter(s => s.id !== d.id);
    const i = sibs.findIndex(s => s.id === tg.node.id);
    await store.move(d.id, tg.node.parentId, tg.pos === 'before' ? i : i + 1);
  }
  sync.soon(); renderTreeSoon();
}
$('#tree').addEventListener('pointerdown', e => {
  if (e.button > 0 || drag) return;
  const row = e.target.closest('.row');
  if (!row || !row.dataset.id || row.dataset.id === TRASH || row.dataset.trash || row.classList.contains('empty-row')) return;
  if (e.target.closest('[data-more], [contenteditable=true]')) return;
  drag = { id: row.dataset.id, row, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, pid: e.pointerId, touch: e.pointerType === 'touch', on: false };
  if (drag.touch) drag.pressTimer = setTimeout(() => { if (drag && !drag.on) { startDrag(row, drag.x, drag.y); autoScroll(); } }, 350);
});
window.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.pid) return;
  drag.x = e.clientX; drag.y = e.clientY;
  if (drag.on) { moveDrag(e.clientX, e.clientY); return; }
  const dist = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy);
  if (drag.touch) { if (dist > 8) { clearTimeout(drag.pressTimer); drag = null; } return; } // 누르기 전에 움직이면 스크롤
  if (dist > 6) { startDrag(drag.row, drag.sx, drag.sy); moveDrag(e.clientX, e.clientY); autoScroll(); }
});
window.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.pid) endDrag(false); });
window.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.pid) endDrag(!drag.on); });
// 들고 있는 동안 목록이 손가락을 따라 스크롤되지 않게
document.addEventListener('touchmove', e => { if (drag?.on) e.preventDefault(); }, { passive: false });
window.addEventListener('keydown', e => { if (drag?.on && e.key === 'Escape') { e.preventDefault(); endDrag(true); } }, true);

/* ───────────── 메뉴 / 모달 ───────────── */
function openMenu(anchor, items) {
  const m = $('#menu');
  if (!m.hidden && m._anchor === anchor) { closeMenu(); return; } // 같은 버튼을 다시 누르면 닫힘
  m._anchor = anchor;
  // 설정 같은 창이 열려 있으면 그 창 안에 띄움 (창이 맨 위 층이라 밖에 두면 창 뒤에 가려짐)
  const host = $('#modal').open ? $('#modal') : document.body;
  if (m.parentElement !== host) host.append(m);
  m.replaceChildren(...items.map(it => it === '-' ? el('hr') : it instanceof Node ? it : el('button', {
    class: it.danger ? 'danger' : '', text: it.label,
    onclick: () => { closeMenu(); it.run(); },
  })));
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  const mh = m.offsetHeight, mw = m.offsetWidth;
  // 아래쪽 버튼이면 위로 펼침
  m.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
  m.style.left = Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8)) + 'px';
  // 누른 버튼 쪽에서 펼쳐지게 (모션 줄이기 설정이면 흐려지기만)
  const up = parseFloat(m.style.top) < r.top;
  m.style.setProperty('--origin', `${up ? 'bottom' : 'top'} right`);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  m.animate(reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'scale(1)' }],
    { duration: 140, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' });
  setTimeout(() => document.addEventListener('pointerdown', outside, { once: true, capture: true }), 0);
}
function outside(e) {
  const m = $('#menu');
  // 메모 안이나 메뉴를 연 버튼을 누른 거면 그대로 둠 (버튼은 눌러서 닫기)
  if (m.contains(e.target) || m._anchor?.contains(e.target)) document.addEventListener('pointerdown', outside, { once: true, capture: true });
  else closeMenu();
}
function closeMenu() { const m = $('#menu'); m.hidden = true; m._anchor = null; document.removeEventListener('pointerdown', outside, { capture: true }); } // 편집기가 누름을 먼저 잡아도 알 수 있게 capture 단계에서

function modal(build) {
  return new Promise(resolve => {
    const d = $('#modal'); const f = $('#modal-form');
    const done = v => { d.close(); resolve(v); };
    d.classList.remove('settings', 'stats'); // 설정·통계 창 모양은 거기서만
    f.replaceChildren(...build(done).filter(x => x != null && x !== false)); // 빈 항목이 'null' 글자로 찍히지 않게
    d.onclose = () => resolve(undefined);
    // 창 바깥(어두운 배경)을 누르면 닫힘. 닫기·취소 버튼은 두지 않음
    d.onclick = e => { if (e.target === d) d.close(); };
    d.showModal();
    const inp = f.querySelector('[data-autofocus]');
    if (inp) { inp.focus(); inp.select(); } else document.activeElement?.blur(); // 설정 열 때 입력칸에 자동 포커스 → 아이패드 키보드 튀어나옴 방지
  });
}
function ask(title, value = '', okLabel = '확인') {
  return modal(done => {
    const inp = el('input', { type: 'text', value, 'data-autofocus': '1' });
    return [el('h3', { text: title }), inp, el('div', { class: 'btns' },
      el('button', { class: 'primary', type: 'submit', text: okLabel, onclick: e => { e.preventDefault(); done(inp.value); } }))];
  });
}
function confirmBox(title, text, okLabel = '확인') {
  return modal(done => [el('h3', { text: title }), el('p', { text }), el('div', { class: 'btns' },
    el('button', { class: 'primary', type: 'submit', text: okLabel, onclick: e => { e.preventDefault(); done(true); } }))]);
}

function openRowMenu(id, anchor) {
  const n = store.get(id);
  const items = [];
  if (n.type === 'folder') {
    items.push(lookPicker(n));
    items.push('-');
    items.push({ label: '이 폴더에 새 문서', run: () => newNode('doc', id) });
    items.push({ label: '이 폴더에 새 폴더', run: () => newNode('folder', id) });
    items.push('-');
  } else {
    items.push({ label: '아래에 새 문서', run: () => newNode('doc', n.parentId, id) });
  }
  items.push({ label: '이름 바꾸기', run: async () => { const t = await ask('이름 바꾸기', n.title); if (t) { await store.rename(id, t); refreshTitle(); sync.soon(); } } });
  items.push({ label: '위로', run: async () => { await store.shift(id, -1); sync.soon(); } });
  items.push({ label: '아래로', run: async () => { await store.shift(id, 1); sync.soon(); } });
  items.push({ label: '다른 폴더로 이동…', run: () => moveDialog(id) });
  items.push({ label: n.type === 'folder' ? '문단 앞에 넣기… (안의 문서 전체)' : '문단 앞에 넣기…', run: () => prefixDialog(id) });
  items.push({ label: '텍스트 파일로 내보내기', run: async () => download(`${n.title}.txt`, await store.exportPlainText(id), 'text/plain') });
  items.push('-');
  items.push({ label: '휴지통으로', danger: true, run: async () => {
    await flushAll(); await store.remove(id);
    if (ui.selected === id || isUnder(ui.selected, id)) select(null);
    sync.soon();
  } });
  openMenu(anchor, items);
}

// 폴더 메뉴 맨 위: 폴더 / 책(색 일곱 가지) 중 고르기. 누르면 바로 바뀜
function lookPicker(n) {
  const cur = n.icon === 'book' ? n.color || 'gray' : 'folder';
  const opt = (key, html, color, label, look) => {
    const b = el('button', { type: 'button', class: 'look' + (cur === key ? ' on' : ''), title: label, 'aria-label': label });
    b.innerHTML = html; if (color) b.style.color = color;
    b.onclick = async () => { closeMenu(); await store.setLook(n.id, look); sync.soon(); };
    return b;
  };
  return el('div', { class: 'look-row', role: 'group', 'aria-label': '모양' },
    opt('folder', SVG.folder, '', '폴더', { icon: '' }),
    ...BOOK_COLORS.map(([k, c, label]) => opt(k, SVG.book, c, `책 (${label})`, { icon: 'book', color: k === 'gray' ? '' : k })));
}

/* 문단 앞에 넣기: 위·아래 줄이 비어 있는(또는 문서 처음·끝인) 줄을 문단으로 보고, 그 맨 앞에 같은 내용을 붙임.
   이미 그 내용으로 시작하는 문단은 건너뜀(두 번 눌러도 두 칸이 되지 않게). 열린 문서는 ⌘Z로 되돌릴 수 있음 */
function paragraphStarts(text, prefix) {
  const lines = text.split('\n'); const out = []; let pos = 0;
  lines.forEach((l, i) => {
    const blank = x => x === undefined || x.trim() === '';
    if (l.trim() !== '' && blank(lines[i - 1]) && blank(lines[i + 1]) && !l.startsWith(prefix)) out.push(pos);
    pos += l.length + 1;
  });
  return out;
}
const addPrefix = (text, prefix) => { const at = paragraphStarts(text, prefix); let r = text; for (let k = at.length - 1; k >= 0; k--) r = r.slice(0, at[k]) + prefix + r.slice(at[k]); return [r, at.length]; };
async function prefixDialog(id) {
  const n = store.get(id);
  const docs = n.type === 'doc' ? [n] : store.descendantsDocs(id);
  await flushAll();
  const texts = new Map(await Promise.all(docs.map(async d => [d.id, await store.getText(d.id)])));
  // 위 묶음에서 고르거나(기본: 한 칸), 아래 칸에 직접 입력. 직접 입력하면 그 내용이 우선
  let picked = ' ';
  const inp = el('input', { type: 'text', placeholder: '직접 입력', 'aria-label': '넣을 내용 직접 입력' });
  const go = el('button', { type: 'submit', class: 'primary wide' });
  const prefix = () => inp.value || picked;
  const count = () => { const p = prefix(); let c = 0; if (p) for (const t of texts.values()) c += paragraphStarts(t, p).length; go.textContent = c ? `문단 ${fmt(c)}개 앞에 넣기` : '넣을 문단 없음'; go.disabled = !c; return c; };
  const quick = segButtons([[' ', '한 칸'], ['  ', '두 칸'], ['\u3000', '전각 한 칸']], ' ', v => { picked = v; inp.value = ''; count(); });
  inp.oninput = () => { quick.querySelectorAll('button').forEach(b => b.classList.toggle('on', !inp.value && b.textContent === { ' ': '한 칸', '  ': '두 칸', '\u3000': '전각 한 칸' }[picked])); count(); };
  count();
  const ok = await modal(done => {
    go.onclick = e => { e.preventDefault(); done(true); };
    return [el('h3', { text: n.type === 'doc' ? '문단 앞에 넣기' : `"${n.title}" 문단 앞에 넣기` }), quick, inp, go];
  });
  if (!ok || !prefix()) return;
  const p = prefix();
  for (const d of docs) {
    const seg = ui.segs.find(s => s.id === d.id && s.loaded && s.view);
    if (seg) {
      // 열려 있는 문서: 한 번의 편집으로 넣어서 ⌘Z 한 번에 되돌아감
      const at = paragraphStarts(seg.get(), p);
      if (at.length) { seg.view.dispatch({ changes: at.map(from => ({ from, insert: p })), userEvent: 'input' }); seg.pending = true; await flush(seg); }
    } else {
      const [r, c] = addPrefix(texts.get(d.id), p);
      if (c) await store.setText(d.id, r);
    }
  }
  updateCounts(); sync.soon();
}

function isUnder(id, ancestor) { for (let p = store.get(id)?.parentId; p; p = store.get(p)?.parentId) if (p === ancestor) return true; return false; }

async function moveDialog(id) {
  const folders = [];
  const walk = (pid, d) => store.children(pid).forEach(c => {
    if (c.type === 'folder' && c.id !== id && !isUnder(c.id, id)) { folders.push([c, d]); walk(c.id, d + 1); }
  });
  walk(null, 0);
  const target = await modal(done => [
    el('h3', { text: `"${store.get(id).title}" 옮기기` }),
    el('div', { class: 'list' },
      el('button', { type: 'button', text: '맨 위 (최상위)', onclick: () => done({ to: null }) }),
      folders.map(([f, d]) => el('button', { type: 'button', onclick: () => done({ to: f.id }) },
        el('span', { text: '  '.repeat(d) + f.title })))),
  ]);
  if (!target) return;
  await store.move(id, target.to);
  if (target.to) toggle(target.to, true);
  sync.soon();
}

async function newNode(type, parentId, afterId) {
  await flushAll();
  const n = await store.create(type, parentId, null, { afterId });
  if (parentId) toggle(parentId, true);
  select(n.id);
  sync.soon();
  if (type === 'folder') { const t = await ask('폴더 이름', '새 폴더'); if (t) { await store.rename(n.id, t); refreshTitle(); } }
  else setTimeout(() => {
    const row = document.querySelector(`#tree .row[data-id="${CSS.escape(n.id)}"]`);
    if (row && row.offsetParent) startRename(row, n.id, { thenEditor: true });
    else if ($('#title').offsetParent) editTitle();
  }, 60);
}

function insertionPoint() {
  const s = store.get(ui.selected);
  if (!s || s.deleted) return [null, null];
  if (s.type === 'folder') return [s.id, null];
  return [s.parentId, s.id];
}
$('#btn-new-folder').onclick = () => { const [p, a] = insertionPoint(); newNode('folder', p, a); };

function openTrashMenu(id, anchor) {
  openMenu(anchor, [
    { label: '복원', run: async () => { await store.restore(id); sync.soon(); renderTreeSoon(); } },
  ]);
}

/* ───────────── 편집기 ───────────── */
const io = new IntersectionObserver(entries => {
  for (const en of entries) if (en.isIntersecting) { const seg = en.target._seg; io.unobserve(en.target); loadSeg(seg); }
}, { root: $('#editor-wrap'), rootMargin: '1500px 0px' });

function makeSeg(node, single) {
  const ta = el('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', class: 'loading' });
  ta.readOnly = true;
  // 불러오기 전 자리 잡기: 글자 수로 높이를 대충 맞춰서 스크롤이 튀지 않게
  if (!single) ta.style.height = Math.max(60, Math.round((node.chars || 0) / 32) * 30) + 'px';
  const seg = { id: node.id, ta, el: ta, timer: null, composing: false, loaded: false, pending: false, single,
    get: () => ta.value, set: v => { ta.value = v; }, ready: () => { ta.readOnly = false; ta.classList.remove('loading'); },
    focus: () => ta.focus({ preventScroll: true }), isComposing: () => seg.composing,
    getCursor: () => ta.selectionStart, setCursor: p => ta.setSelectionRange(p, p) };
  ta._seg = seg;
  ta.addEventListener('keydown', e => {
    if (!isRepeatChar(e) || seg.composing || ta.readOnly) return;
    e.preventDefault();
    ta.setRangeText(e.key, ta.selectionStart, ta.selectionEnd, 'end');
    ta.dispatchEvent(new Event('input'));
  });
  ta.addEventListener('compositionstart', () => { seg.composing = true; });
  ta.addEventListener('compositionend', () => { seg.composing = false; schedule(seg); });
  ta.addEventListener('input', () => { seg.pending = true; if (!single) resizeSoon(seg); schedule(seg); });
  ta.addEventListener('focus', () => { ui.focused = seg; updateCounts(); });
  ta.addEventListener('blur', () => flush(seg));
  return seg;
}

// 아이패드 사파리는 키를 누르고 있으면 반복 신호(repeat)만 보내고 글자는 안 넣는다 → 직접 넣는다.
// preventDefault로 브라우저 기본 입력을 막으니 원래 반복이 되는 브라우저에서도 두 번 들어가지 않는다.
const isRepeatChar = e => e.repeat && e.key && [...e.key].length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;

// 한 문서 편집: CodeMirror (화면에 보이는 줄만 그려서 아주 긴 문서도 안 밀림)
const cmTheme = EditorView.theme({
  '&': { height: '100%', fontSize: 'var(--font-size)', color: 'var(--text)', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--editor-font, inherit)', lineHeight: 'var(--line-height)', overflowX: 'hidden' },
  '.cm-content': { padding: '0 0 40vh', caretColor: 'var(--accent)', wordBreak: 'keep-all', overflowWrap: 'anywhere' },
  '.cm-line': { padding: '0' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent) !important' },
});
// 찾기/바꾸기 창 한국어
const cmPhrases = EditorState.phrases.of({
  'Find': '찾기', 'Replace': '바꾸기', 'next': '다음', 'previous': '이전', 'all': '모두 선택', 'match case': '대소문자 구분',
  'by word': '단어 단위', 'regexp': '정규식', 'replace': '바꾸기', 'replace all': '모두 바꾸기', 'close': '닫기',
  'current match': '현재', 'on line': '줄', 'Go to line': '줄로 이동', 'go': '이동',
});
// 아이패드 트랙패드(마우스) 클릭을 앱이 직접 처리: 커서 놓기·끌어서 선택·두 번(단어)·세 번(줄) 클릭.
// 아이패드에 클릭을 넘기지 않으므로 Paste/Select/Select All/Writing Tools 메뉴가 뜨지 않음. 손가락 터치는 그대로.
let lastPointerMouse = false;
function attachMouseControl(view) {
  const dom = view.contentDOM;
  // 편집기를 닫으면 창·여백에 붙인 감지기도 같이 뗌
  const ac = new AbortController(), sig = { capture: true, signal: ac.signal };
  const destroy = view.destroy.bind(view); view.destroy = () => { ac.abort(); destroy(); };
  let dragAnchor = null, last = { t: 0, x: 0, y: 0, n: 0 };
  const posAt = e => view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
  // 끌어서 선택: 어느 방향으로 끌든 줄바꿈은 잡지 않음.
  // 뒤쪽 끝이 다음 줄 맨 앞(빈 줄 포함)에 걸리면 앞 문장 끝으로, 앞쪽 끝이 줄 끝(빈 줄 포함)에 걸리면 다음 줄 처음으로 당김
  const trimSel = (anchor, head) => {
    const doc = view.state.doc;
    let lo = Math.min(anchor, head), hi = Math.max(anchor, head);
    while (hi > lo) { const l = doc.lineAt(hi); if (hi === l.from && l.number > 1) hi = l.from - 1; else break; }
    while (lo < hi) { const l = doc.lineAt(lo); if (lo === l.to && l.number < doc.lines) lo = l.to + 1; else break; }
    if (lo > hi) lo = hi;
    return anchor <= head ? { anchor: lo, head: hi } : { anchor: hi, head: lo };
  };
  // 포인터 이벤트는 브라우저마다 클릭 횟수(detail)를 안 주기도 해서 직접 셈
  const clickCount = e => {
    const near = Math.abs(e.clientX - last.x) < 5 && Math.abs(e.clientY - last.y) < 5 && e.timeStamp - last.t < 450;
    last = { t: e.timeStamp, x: e.clientX, y: e.clientY, n: near ? last.n + 1 : 1 };
    return last.n;
  };
  const down = e => {
    lastPointerMouse = e.pointerType === 'mouse';
    if (e.target.closest?.('.cm-img')) return; // 메모 속 그림은 눌러서 크게 보기
    if (e.target.closest?.('.note-chars')) return; // 폴더 메모 맨 아래 인물 타일은 버튼으로
    if (e.button === 2 || (e.buttons & 2)) { secondaryGuard(e); return; }
    if (!lastPointerMouse || dom.getAttribute('contenteditable') !== 'true') return;
    e.preventDefault(); e.stopPropagation();
    if (e.button !== 0) return;
    const pos = posAt(e); if (pos == null) return;
    view.focus();
    const n = clickCount(e);
    if (n === 2) { const w = view.state.wordAt(pos); if (w) view.dispatch({ selection: { anchor: w.from, head: w.to } }); dragAnchor = null; return; }
    if (n >= 3) { const l = view.state.doc.lineAt(pos); view.dispatch({ selection: { anchor: l.from, head: l.to } }); dragAnchor = null; return; }
    const anchor = e.shiftKey ? view.state.selection.main.anchor : pos;
    view.dispatch({ selection: trimSel(anchor, pos) });
    dragAnchor = anchor;
    try { dom.setPointerCapture(e.pointerId); } catch {}
  };
  dom.addEventListener('pointerdown', down, true);
  // 글자 칸 바깥 여백(양옆·아래)에서 시작해도 같은 규칙으로 선택 (편집기 기본 선택은 줄바꿈까지 잡아서 줄 끝까지 칠해짐)
  const wrapEl = document.getElementById('main'); // 편집 영역 + 양옆 폭 손잡이 자리까지
  const marginDown = e => {
    if (dom.contains(e.target) || e.target.closest('.cm-panels, .folder-head, #bottombar, #doc-head, button, input')) return;
    if (e.target.closest('.measure-handle')) return; // 폭 손잡이: 손가락이든 마우스든 폭 조절 (1.6.2: 마우스는 글자 선택으로 빠져 PC에서 안 되던 것)
    down(e);
  };
  wrapEl.addEventListener('pointerdown', marginDown, sig);
  view.dom.addEventListener('pointerdown', e => { if (!dom.contains(e.target) && !e.target.closest('.cm-panels')) down(e); }, true);
  // 끄는 중에는 포인터가 어디로 가든 따라감
  window.addEventListener('pointermove', e => {
    if (dragAnchor == null || e.pointerType !== 'mouse') return;
    const pos = posAt(e); if (pos != null) view.dispatch({ selection: trimSel(dragAnchor, pos), scrollIntoView: true });
  }, sig);
  const up = () => { dragAnchor = null; };
  window.addEventListener('pointerup', up, sig); window.addEventListener('pointercancel', up, sig);
  for (const t of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu']) {
    dom.addEventListener(t, e => {
      if (t === 'contextmenu' || (t === 'mousedown' && e.button === 2)) { secondaryGuard(e); return; }
      if (lastPointerMouse && !e.target.closest?.('.note-chars')) { e.preventDefault(); e.stopPropagation(); } // 폴더 메모 맨 아래 인물 타일은 그대로 누르게
    }, true);
  }
  // 두 손가락 클릭(보조 클릭): 그 순간 글자 영역을 잠깐 '편집 불가'로 바꿔서
  // 아이패드가 편집 메뉴·Writing Tools를 띄울 대상이 없게 한 뒤, 커서 위치 그대로 되돌림
  let guardTimer = null, saved = null;
  function secondaryGuard(e) {
    e.preventDefault(); e.stopPropagation();
    if (!guardTimer) {
      saved = view.state.selection;
      dom.setAttribute('contenteditable', 'false');
      // 포커스·선택까지 완전히 빼서, 입력칸이 없는 것처럼 만듦 (AutoFill 메뉴도 입력칸이 있어야 뜸)
      document.activeElement?.blur?.();
      getSelection()?.removeAllRanges();
      document.documentElement.classList.add('no-select');
    }
    clearTimeout(guardTimer);
    guardTimer = setTimeout(() => {
      guardTimer = null;
      document.documentElement.classList.remove('no-select');
      dom.setAttribute('contenteditable', 'true');
      view.focus();
      if (saved) view.dispatch({ selection: saved });
    }, 450);
  }
}

/* 다른 기기에서 들어온 글 표시: 들어온 부분에 사이드바 선택색을 칠했다가 1.6초에 걸쳐 빠짐.
   화면 밖이 바뀌었으면 아래 바에 '위쪽/아래쪽에 새 글'을 잠깐 띄우고, 누르면 그 자리로 감 */
const flashAdd = StateEffect.define(), flashClear = StateEffect.define();
const flashMark = Decoration.mark({ class: 'cm-remote-flash' });
const flashField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(flashAdd)) deco = deco.update({ add: e.value.filter(r => r.to > r.from).map(r => flashMark.range(r.from, r.to)) });
      if (e.is(flashClear)) deco = Decoration.none;
    }
    return deco;
  },
  provide: f => EditorView.decorations.from(f),
});
let flashTimer = null, offTimer = null;
function flashRemote(seg, from, to) {
  const v = seg.view; if (!v || to <= from) return;
  v.dispatch({ effects: flashAdd.of([{ from, to }]) });
  clearTimeout(flashTimer); flashTimer = setTimeout(() => v.dispatch({ effects: flashClear.of(null) }), 1800);
  // 화면 밖이면 아래 바에 알림
  // 멀리 떨어진 곳은 아직 그려지지 않아서 좌표가 없음 → 지금 보이는 범위와 위치로 판단
  const wrap = $('#editor-wrap').getBoundingClientRect(); const c = v.coordsAtPos(from);
  const vis = v.visibleRanges, first = vis[0]?.from ?? 0, last = vis[vis.length - 1]?.to ?? v.state.doc.length;
  const where = c ? (c.bottom < wrap.top ? 'up' : c.top > wrap.bottom ? 'down' : null) : (from < first ? 'up' : from > last ? 'down' : null);
  const chip = $('#remote-chip');
  if (!where) { chip.hidden = true; return; }
  chip.textContent = where === 'up' ? '위쪽에 새 글 ↑' : '아래쪽에 새 글 ↓';
  // 본문 가운데: 위쪽이면 본문 맨 위, 아래쪽이면 아래 바(제목) 바로 위
  const main = $('#main').getBoundingClientRect(), w = $('#editor-wrap').getBoundingClientRect(), col = v.contentDOM.getBoundingClientRect();
  chip.style.left = (col.left + col.width / 2 - main.left) + 'px';
  chip.style.top = where === 'up' ? (w.top - main.top + 12) + 'px' : '';
  chip.style.bottom = where === 'down' ? (main.bottom - w.bottom + 12) + 'px' : '';
  chip.className = where;
  chip.hidden = false;
  chip.onclick = () => { chip.hidden = true; v.dispatch({ effects: [EditorView.scrollIntoView(from, { y: 'center' }), flashAdd.of([{ from, to: Math.min(to, v.state.doc.length) }])] }); clearTimeout(flashTimer); flashTimer = setTimeout(() => v.dispatch({ effects: flashClear.of(null) }), 1800); };
  clearTimeout(offTimer); offTimer = setTimeout(() => { chip.hidden = true; }, 8000);
}
// 타자기 스크롤: 치는 줄을 늘 화면 가운데에 (설정 > 화면 > 편집). 마우스로 누른 곳으로는 튀지 않음
const typewriter = EditorState.transactionExtender.of(tr => {
  if (!document.body.classList.contains('typewriter') || (!tr.docChanged && !tr.selection)) return null;
  const byKeys = ['input', 'delete', 'undo', 'redo'].some(t => tr.isUserEvent(t)) || (tr.isUserEvent('select') && !tr.isUserEvent('select.pointer'));
  return byKeys ? { effects: EditorView.scrollIntoView(tr.newSelection.main.head, { y: 'center' }) } : null;
});
// 작품에서 찾기: 열린 문서 안의 찾은 말에 옅은 칠
const setFindHL = StateEffect.define();
const findMarkDeco = Decoration.mark({ class: 'cm-find-hit' });
const buildFindHL = (doc, q) => { if (!q) return Decoration.none; const t = doc.toString(); return Decoration.set(findAll(t, q).slice(0, 3000).map(i => findMarkDeco.range(i, i + q.length))); };
const searchHL = StateField.define({
  create: st => ({ q: find.q, deco: buildFindHL(st.doc, find.q) }),
  update(v, tr) {
    let q = v.q; for (const e of tr.effects) if (e.is(setFindHL)) q = e.value;
    return q === v.q && !tr.docChanged ? v : { q, deco: buildFindHL(tr.state.doc, q) };
  },
  provide: f => EditorView.decorations.from(f, v => v.deco),
});
var find = { q: '', open: false }; // 찾기 화면 상태 (아래 '작품에서 찾기·바꾸기')

// 폴더 메모 = 시놉시스 + ('-- 트리트먼트' 줄) + 트리트먼트 + ('-- 이름' 줄) + 직접 만든 구역 …
// 구역 목록은 모든 폴더·기기에 공통 (드라이브 '앱 설정.json'). 빈 구역은 파일에 구분 줄도 남기지 않음
const TRT_MARK = '-- 트리트먼트';
function noteSections() {
  let custom = [];
  try { custom = JSON.parse(localStorage.getItem('writer.noteSections') || '[]'); } catch {}
  return [{ id: 'syn', panel: 'synopsis', label: 'Synopsis', mark: null }, { id: 'trt', panel: 'treatment', label: 'Treatment', mark: TRT_MARK },
    ...custom.filter(n => typeof n === 'string' && n.trim()).map(n => ({ id: 'c:' + n, panel: 'note:' + n, label: n, mark: '-- ' + n, custom: true }))];
}
function splitNote(raw) {
  const secs = noteSections(), byMark = new Map(secs.filter(x => x.mark).map(x => [x.mark, x.id]));
  const lines = {}; secs.forEach(x => { lines[x.id] = []; });
  let cur = 'syn';
  for (const line of (raw || '').split('\n')) {
    const k = line.replace(/[ \t]+$/, '');
    if (byMark.has(k)) { if (lines[cur].at(-1) === '') lines[cur].pop(); cur = byMark.get(k); continue; } // 구분 줄 앞 빈 줄 하나는 구분용
    lines[cur].push(line);
  }
  const out = {}; secs.forEach(x => { out[x.id] = lines[x.id].join('\n'); });
  return out;
}
function joinNote(parts) {
  let t = parts.syn || '';
  for (const x of noteSections()) if (x.mark && parts[x.id]) t += `\n\n${x.mark}\n${parts[x.id]}`;
  return t;
}
const withMark = raw => { const p = splitNote(raw); let t = p.syn; for (const x of noteSections()) if (x.mark) t += `\n${x.mark}\n${p[x.id]}`; return t; }; // 폴더 화면엔 늘 모든 구분 줄 (사이 빈 줄 없이, 간격은 화면에서만)
// 폴더 화면 편집기: 구분 줄은 '트리트먼트' 가로선으로 그리고, 지우거나 그 줄에 글을 쓸 수 없게 막음
const divEl = (label, id) => { const d = document.createElement('span'); d.className = 'cm-trt-div'; if (id) d.dataset.mark = id; d.append(Object.assign(document.createElement('span'), { textContent: label })); return d; };
class TrtDivider extends WidgetType {
  constructor(label, id) { super(); this.label = label; this.id = id; }
  toDOM() { return divEl(this.label, this.id); }
  eq(o) { return o.label === this.label; }
  ignoreEvent() { return false; }
}
// 메모 구역 추가: 이름을 받아 구역 목록 끝에 넣고(모든 폴더·기기 공통), 지금 폴더 화면 맨 아래 새 구역으로 커서를 옮김
async function addNoteSection() {
  const taken = new Set(['synopsis', 'treatment', '시놉시스', '트리트먼트', 'ai', ...noteSections().map(x => x.label.toLowerCase())]);
  const inp = el('input', { type: 'text', placeholder: '예: 인물, 세계관', autocomplete: 'off', spellcheck: 'false', maxlength: '20', 'aria-label': '메모 이름' });
  const msg = el('p', { class: 'set-sheet-msg', hidden: '' });
  const name = await modal(done => {
    const ok = () => {
      const v = inp.value.replace(/\s+/g, ' ').trim();
      if (!v) { inp.focus(); return; }
      if (taken.has(v.toLowerCase())) { msg.hidden = false; msg.className = 'set-sheet-msg bad'; msg.textContent = '이미 있는 이름이에요.'; return; }
      done(v);
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    setTimeout(() => inp.focus(), 50);
    // 입력칸 오른쪽에 붙은 '확인' (닫기·취소 버튼은 없음, 바깥을 누르면 닫힘)
    return [el('h3', { text: '메모 추가' }),
      el('p', { class: 'modal-desc', text: '모든 폴더 메모 맨 아래에 이 이름의 칸이 생겨요.' }),
      el('div', { class: 'inline-field' }, inp, el('button', { type: 'button', class: 'inline-ok', text: '확인', onclick: ok })), msg];
  });
  if (!name) return;
  let list = []; try { list = JSON.parse(localStorage.getItem('writer.noteSections') || '[]'); } catch {}
  list.push(name);
  localStorage.setItem('writer.noteSections', JSON.stringify(list));
  localStorage.setItem('writer.settingsPending', '1'); sync.soon(800);
  noteSectionsChanged();
  // 만들자마자 오른쪽 사이드바 두 번째 탭으로
  const p = panelEl('note:' + name), dock = $('#dock-right');
  if (p) {
    const panels = [...dock.querySelectorAll(':scope > .panel')];
    dock.insertBefore(p, panels[1] || null);
    p.classList.remove('folded'); p.querySelector('.caret')?.classList.add('open');
    if (!rsideOpen()) setRside(true);
    updateDocks({ user: true }); synopsis.load();
  }
  // 새 칸으로 커서
  const seg = ui.segs[0];
  if (seg?.noteFor && seg.view) { seg.view.focus(); seg.view.dispatch({ selection: { anchor: seg.view.state.doc.length }, scrollIntoView: true }); }
}
// 구역 목록이 바뀌면(여기서 추가, 다른 기기에서 들어옴): 탭을 만들고, 열린 폴더 화면에 구분선을 더함 (쓰던 글은 그대로)
function noteSectionsChanged() {
  ensureNotePanels();
  const seg = ui.segs[0];
  if (seg?.noteFor && seg.view && seg.loaded) { seg.quiet = true; seg.replace(seg.get()); seg.quiet = false; stickyNoteHead(seg); }
}
// 폴더 화면을 내려 읽을 때 지금 구역 이름(Synopsis/Treatment)을 위에 붙여 둠.
// 편집기는 화면 밖 줄을 지우므로 글 속 구분선을 붙이지 않고, 따로 띄운 머리줄의 이름을 스크롤 위치로 바꿈.
// Treatment 구분선이 올라오면 Synopsis 이름을 위로 밀어내고 바뀜 (아이폰 연락처 머리글처럼)
function stickyNoteHead(seg) {
  if (seg._stickyRaf) return;
  seg._stickyRaf = requestAnimationFrame(() => {
    seg._stickyRaf = 0;
    const v = seg.view; if (!v?.dom.isConnected) return;
    let bar = seg.el.querySelector(':scope > .note-sticky');
    if (!bar) { bar = el('div', { class: 'note-sticky', 'aria-hidden': 'true' }, divEl('Synopsis')); seg.el.append(bar); }
    const top = v.scrollDOM.getBoundingClientRect().top;
    const PAD = 8, H = bar.offsetHeight || 36;
    // 글 속 이름의 실제 위치 (화면 밖이라 지워졌으면 계산값)
    const synEl = v.dom.querySelector('.cm-syn-head .cm-trt-div');
    const synLabel = synEl ? synEl.getBoundingClientRect().top : -Infinity;
    if (synLabel >= top + PAD - 0.5) { bar.classList.remove('on'); bar.style.transform = ''; return; } // 글 속 Synopsis가 제자리에 보이면 띄우지 않음
    // 구분선마다 이름 위치: 지금 위에 걸린 마지막 구역 이름을 붙이고, 다음 구역 이름이 올라오면 밀어냄
    let label = 'Synopsis', next = Infinity;
    for (const m of findMarks(v.state.doc)) {
      const elx = v.dom.querySelector(`.cm-trt-line .cm-trt-div[data-mark="${CSS.escape(m.sec.id)}"]`);
      const y = elx ? elx.getBoundingClientRect().top : v.documentTop + v.lineBlockAt(m.line.from).top + 26;
      if (y <= top + PAD) label = m.sec.label; else { next = y; break; }
    }
    const ch = v.dom.querySelector('.note-chars:not([hidden]) .note-chars-div');
    if (ch) { const y = ch.getBoundingClientRect().top; if (y <= top + PAD) { label = 'Characters'; next = Infinity; } else if (y < next) next = y; }
    bar.firstChild.firstChild.textContent = label;
    const push = Math.min(0, next - (top + H));
    bar.style.transform = push ? `translateY(${push}px)` : '';
    bar.classList.add('on');
  });
}
// 맨 위 'Synopsis' 구분선: 글자가 아니라 화면에만 있는 머리줄
class SynHead extends WidgetType {
  toDOM() { const d = document.createElement('div'); d.className = 'cm-syn-head'; d.append(divEl('Synopsis')); return d; }
  eq() { return true; }
}

// 글 속 구분 줄들 (구역 목록에 있는 이름만)
function findMarks(doc) {
  const byMark = new Map(noteSections().filter(x => x.mark).map(x => [x.mark, x])), out = [];
  for (let i = 1; i <= doc.lines; i++) { const l = doc.line(i); const x = byMark.get(l.text.replace(/[ \t]+$/, '')); if (x) out.push({ line: l, sec: x }); }
  return out;
}
const findMark = doc => findMarks(doc)[0]?.line || null;
const trtDeco = StateField.define({
  create: st => buildTrtDeco(st.doc),
  update: (d, tr) => tr.docChanged ? buildTrtDeco(tr.state.doc) : d,
  provide: f => [EditorView.decorations.from(f), EditorView.atomicRanges.of(v => v.state.field(f))],
});
function buildTrtDeco(doc) {
  const ms = findMarks(doc); if (!ms.length) return Decoration.none;
  const r = [Decoration.widget({ widget: new SynHead(), side: -1, block: true }).range(0)];
  for (const m of ms) r.push(Decoration.line({ class: 'cm-trt-line' }).range(m.line.from), Decoration.replace({ widget: new TrtDivider(m.sec.label, m.sec.id) }).range(m.line.from, m.line.to));
  return Decoration.set(r, true);
}
// 폴더 메모 맨 아래 'Characters': 메모 글이 아니라 화면에만 있는 보기 (내용은 각 인물의 Who is, 여기서 고쳐도 같은 파일)
// 그래서 메모 칸 목록·사이드바 탭에는 없음. 작품 폴더에서만, 인물이 있을 때만 보임 (talk.charTiles가 채움)
const charsDom = new Map(); // 작품 폴더 id → Characters 화면
class CharsBlock extends WidgetType {
  constructor(w) { super(); this.w = w; }
  // 편집기가 줄을 다시 그릴 때(포커스·불러오기 등)마다 새로 만들면 누르는 도중 타일이 바뀌어 클릭이 사라짐 → 폴더마다 같은 화면을 다시 씀
  toDOM() {
    let d = charsDom.get(this.w);
    if (!d) {
      const body = el('div', { class: 'note-chars-body' });
      d = el('div', { class: 'note-chars' }, el('div', { class: 'cm-trt-line note-chars-div' }, divEl('Characters', 'chars')), body);
      charsDom.set(this.w, d); talk.charTiles(body, this.w);
    }
    return d;
  }
  destroy() {}
  eq(o) { return o.w === this.w; }
  ignoreEvent() { return true; } // 타일 누르기는 편집기가 받지 않음
}
const charsDeco = w => StateField.define({
  create: st => Decoration.set([Decoration.widget({ widget: new CharsBlock(w), side: 1, block: true }).range(st.doc.length)]),
  update: (d, tr) => tr.docChanged ? Decoration.set([Decoration.widget({ widget: new CharsBlock(w), side: 1, block: true }).range(tr.state.doc.length)]) : d,
  provide: f => EditorView.decorations.from(f),
});
// 구분선을 누르면 시놉시스 끝으로
const trtClick = EditorView.domEventHandlers({ mousedown(e, view) {
  const lineEl = e.target.closest?.('.cm-trt-line'); if (!lineEl) return false;
  let l; try { l = view.state.doc.lineAt(view.posAtDOM(lineEl)); } catch { return false; } // 누른 구분선 바로 앞 구역 끝으로
  e.preventDefault(); view.focus(); view.dispatch({ selection: { anchor: Math.max(0, l.from - 1) } }); return true;
} });
// 구분 줄(이름 줄)에는 커서가 머물지 않음: 아래로 가던 중이면 다음 줄 처음, 위로 가던 중이면 앞 줄 끝으로
const trtCaret = EditorState.transactionFilter.of(tr => {
  if (!tr.selection) return tr;
  const r = tr.selection.main; if (!r.empty) return tr;
  const doc = tr.newDoc, m = findMarks(doc).find(x => r.head >= x.line.from && r.head <= x.line.to);
  if (!m) return tr;
  const before = tr.changes.mapPos(tr.startState.selection.main.head);
  const pos = r.head >= before ? Math.min(doc.length, m.line.to + 1) : Math.max(0, m.line.from - 1);
  return [tr, { selection: { anchor: pos }, sequential: true }];
});
// 칸 경계에서 지우기: 이름 줄 바로 아래 줄 처음의 Backspace, 바로 위 줄 끝의 Delete는 우리가 직접 처리.
// (막기만 하면 아이패드 Safari가 지울 수 없는 이름 줄을 건너뛰어 그 위 칸의 글자를 지워 버림)
const isMarkLine = (doc, n) => n >= 1 && n <= doc.lines && findMarks(doc).some(m => m.line.number === n);
// 줄 맨 앞의 Backspace(윗줄과 합치기)는 모두 직접 처리: 아이패드 Safari가 한 번 더 지워 윗줄 끝 글자가 사라지는 걸 막음
function backAtMark(view, e) {
  if (view.composing) return false; // 한글 조합 중엔 건드리지 않음
  const r = view.state.selection.main; if (!r.empty) return false;
  const doc = view.state.doc, line = doc.lineAt(r.head);
  if (r.head !== line.from || line.number === 1) return false;
  if (!isMarkLine(doc, line.number - 1)) {
    const prev = doc.line(line.number - 1);
    if (IMG_RE.test(prev.text)) return false; // 윗줄이 그림이면 그림 줄을 통째로 지우는 원래 동작
    e.preventDefault();
    view.dispatch({ changes: { from: prev.to, to: line.from }, selection: { anchor: prev.to }, scrollIntoView: true, userEvent: 'delete.backward' });
    return true;
  }
  e.preventDefault();
  // 빈 줄이고 같은 칸에 아래 줄이 있으면 그 빈 줄만 없앰. 아니면 아무것도 지우지 않음
  if (!line.text && line.number < doc.lines && !isMarkLine(doc, line.number + 1)) view.dispatch({ changes: { from: line.from, to: line.to + 1 }, userEvent: 'delete.backward' });
  return true;
}
function delAtMark(view, e) {
  if (view.composing) return false;
  const r = view.state.selection.main; if (!r.empty) return false;
  const doc = view.state.doc, line = doc.lineAt(r.head);
  if (r.head !== line.to || !isMarkLine(doc, line.number + 1)) return false;
  e.preventDefault();
  if (!line.text && line.number > 1 && !isMarkLine(doc, line.number - 1)) view.dispatch({ changes: { from: line.from - 1, to: line.from }, userEvent: 'delete.forward' });
  return true;
}
const trtKeys = EditorView.domEventHandlers({
  keydown(e, view) {
    // ⌘Z: 방금 지운 탭이 있고 그 뒤로 고친 게 없으면 탭째로 되돌림
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.code === 'KeyZ' && lastTabDelete && view.state.doc.toString() === lastTabDelete.docAfter) { e.preventDefault(); restoreTabDelete(); return true; }
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === 'Backspace') return backAtMark(view, e);
    if (e.key === 'Delete') return delAtMark(view, e);
    return false;
  },
  beforeinput(e, view) {
    let done = false;
    if (e.inputType === 'deleteContentBackward') done = backAtMark(view, e);
    else if (e.inputType === 'deleteContentForward') done = delAtMark(view, e);
    // iPad: 에디터가 붙잡아 둔 지우기 키를 0.05초 뒤 다시 보내 한 칸 더 지움 → 앱이 처리했으면 버림
    if (done && view.inputState) view.inputState.pendingIOSKey = undefined;
    return done;
  },
});
const trtGuard = EditorState.changeFilter.of(tr => {
  if (!['input', 'delete', 'move'].some(t => tr.isUserEvent(t))) return true; // 다른 기기에서 받은 내용 등은 그대로
  const ms = findMarks(tr.startState.doc); if (!ms.length) return true;
  let ok = true;
  tr.changes.iterChanges((fa, ta) => {
    for (const { line: l } of ms) {
      if (ta > fa) { if (fa < l.to + 1 && ta > l.from - 1) ok = false; } // 구분 줄이나 그 앞뒤 줄바꿈을 지움
      else if (fa >= l.from && fa <= l.to) ok = false;                  // 구분 줄 안에 글을 넣음
    }
  });
  return ok;
});
// ── 폴더 메모 이미지: '[이미지: 이름 #img_…]' 줄을 그림으로 그림. 붙여 넣기·끌어다 놓기로 넣음
class ImgWidget extends WidgetType {
  constructor(id, name) { super(); this.id = id; this.name = name; }
  eq(o) { return o.id === this.id; }
  toDOM(view) {
    const d = el('div', { class: 'cm-img loading', 'data-img': this.id, title: this.name });
    d._view = view; // 누르면 크게 보기 (아래 문서 전체 감지기에서)
    const img = el('img', { alt: this.name, draggable: 'false' });
    d.append(img);
    images.url(this.id).then(u => { img.src = u; img.onload = () => d.classList.remove('loading'); })
      .catch(e => { d.classList.remove('loading'); d.classList.add('err'); d.replaceChildren(el('span', { text: `${this.name} · ${e.message || '이미지를 불러오지 못했어요'}` })); });
    return d;
  }
  ignoreEvent() { return true; }
}
function imgRanges(doc) {
  const out = [];
  for (let i = 1; i <= doc.lines; i++) { const l = doc.line(i); const m = IMG_RE.exec(l.text); if (m) out.push({ line: l, name: m[1], id: m[2] }); }
  return out;
}
const imgDeco = StateField.define({
  create: st => buildImgDeco(st.doc),
  update: (d, tr) => tr.docChanged ? buildImgDeco(tr.state.doc) : d,
  provide: f => [EditorView.decorations.from(f),
    // 그림 줄은 한 덩어리: 다음 줄 처음에서 지우면 그림 줄이 통째로 빠짐
    EditorView.atomicRanges.of(v => { const len = v.state.doc.length; return Decoration.set(imgRanges(v.state.doc).map(r => Decoration.mark({}).range(r.line.from, Math.min(len, r.line.to + 1)))); })],
});
function buildImgDeco(doc) {
  const rs = imgRanges(doc);
  return rs.length ? Decoration.set(rs.map(r => Decoration.replace({ widget: new ImgWidget(r.id, r.name), block: true }).range(r.line.from, r.line.to))) : Decoration.none;
}
// 이미지 파일들을 pos가 있는 줄 다음 줄에 넣음 (각자 한 줄)
async function insertImages(view, files, pos) {
  const lines = [];
  for (const f of files) { try { lines.push(await images.add(f)); } catch (e) { console.warn(e); } }
  if (!lines.length || !view.dom.isConnected) return;
  const doc = view.state.doc, line = doc.lineAt(Math.min(pos, doc.length));
  const blank = !line.text.trim() && !findMarks(doc).some(m => m.line.from === line.from);
  const change = blank ? { from: line.from, to: line.to, insert: lines.join('\n') } : { from: line.to, insert: '\n' + lines.join('\n') };
  view.dispatch({ changes: change, selection: { anchor: change.from + change.insert.length }, scrollIntoView: true, userEvent: 'image.insert' });
}
const imageFiles = list => [...(list || [])].filter(f => f.type?.startsWith('image/'));
const imgInput = EditorView.domEventHandlers({
  paste(e, view) { const fs = imageFiles(e.clipboardData?.files); if (!fs.length) return false; e.preventDefault(); insertImages(view, fs, view.state.selection.main.head); return true; },
  dragover(e) { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; return true; } return false; },
  drop(e, view) {
    const fs = imageFiles(e.dataTransfer?.files); if (!fs.length) return false;
    e.preventDefault(); insertImages(view, fs, view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head); return true;
  },
});
const imageExt = [imgDeco, imgInput];
// 그림을 눌렀다 같은 자리에서 떼면 크게 보기 (편집기가 누르는 순간 화면을 다시 그려서 click이 안 올 때가 있음)
{
  let down = null;
  document.addEventListener('pointerdown', e => { const d = e.target.closest?.('.cm-img'); down = d && !d.classList.contains('err') ? { id: d.dataset.img, x: e.clientX, y: e.clientY, view: d._view } : null; }, true);
  document.addEventListener('pointerup', e => {
    const p = down; down = null; if (!p) return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) return;
    const d = document.elementFromPoint(e.clientX, e.clientY)?.closest('.cm-img');
    if (d?.dataset.img === p.id) openLightbox(d._view || p.view, p.id);
  }, true);
}
// 크게 보기: 바깥을 누르면 닫힘. '메모에서 빼기'로 그 그림 줄을 지움
function openLightbox(view, id) {
  const wrap = el('div', { class: 'lightbox', role: 'dialog', 'aria-label': '이미지 크게 보기' });
  const img = el('img', { alt: '' });
  images.url(id).then(u => { img.src = u; });
  const remove = el('button', { type: 'button', class: 'lb-act', text: '메모에서 빼기' });
  const close = () => { wrap.classList.add('out'); setTimeout(() => wrap.remove(), 160); };
  remove.onclick = () => {
    const r = imgRanges(view.state.doc).find(x => x.id === id);
    if (r) { const len = view.state.doc.length; view.dispatch({ changes: { from: r.line.from > 0 && r.line.to >= len ? r.line.from - 1 : r.line.from, to: Math.min(len, r.line.to + (r.line.to < len ? 1 : 0)) }, userEvent: 'image.remove' }); }
    close();
  };
  wrap.append(el('div', { class: 'lb-box' }, img, remove));
  wrap.addEventListener('pointerdown', e => { if (e.target === wrap) close(); });
  document.body.append(wrap);
}
// 오른쪽 탭용 작은 편집기: 글과 작은 그림. 원래 쓰던 입력칸처럼 value·input·blur로 다룸
function noteMiniEditor(label) {
  const on = { input: [], blur: [] }; let setting = false;
  const view = new EditorView({ parent: el('div'), state: EditorState.create({ doc: '', extensions: [
    EditorView.lineWrapping, trtKeys, autoPairs, history(), keymap.of([...historyKeymap, ...defaultKeymap]), imageExt,
    EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
    EditorView.editorAttributes.of({ class: 'note-mini' }), // 편집기가 class를 다시 쓰므로 이렇게 붙여야 유지됨
    EditorView.updateListener.of(u => { if (u.docChanged && !setting) on.input.forEach(f => f()); if (u.focusChanged && !u.view.hasFocus) on.blur.forEach(f => f()); }),
  ] }) });
  Object.defineProperty(view.dom, 'value', { get: () => view.state.doc.toString() }); // 다른 곳(테스트 등)에서 글을 읽을 수 있게
  return {
    dom: view.dom, view,
    get value() { return view.state.doc.toString(); },
    set value(v) { if (v === view.state.doc.toString()) return; setting = true; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v } }); setting = false; },
    get hidden() { return view.dom.hidden; }, set hidden(b) { view.dom.hidden = b; },
    get hasFocus() { return view.hasFocus; },
    addEventListener(t, f) { (on[t] ||= []).push(f); },
    focus() { view.focus(); },
  };
}
function makeCmSeg(node, { treatment = false, chars = null } = {}) {
  const host = el('div', { class: 'cm-host loading' });
  const seg = { id: node.id, el: host, timer: null, loaded: false, pending: false, single: true, view: null };
  const listener = EditorView.updateListener.of(u => {
    if (u.docChanged) seg.onChange?.();
    if (u.docChanged && seg.loaded && !seg.settingValue) { sync.typed(); seg.pending = true; schedule(seg); if (seg === ui.focused || ui.segs.length === 1) updateCounts(); }
    if (u.focusChanged) { if (u.view.hasFocus) { ui.focused = seg; updateCounts(); sync.checkOne(seg.id); } else flush(seg); }
  });
  const repeatKeys = EditorView.domEventHandlers({
    keydown(e, view) {
      if (!isRepeatChar(e) || view.composing) return false;
      e.preventDefault();
      // 길게 눌러 반복되는 따옴표도 둥근 따옴표로
      let ch = e.key;
      if (ch === '"' || ch === "'") { const from = view.state.selection.main.from; ch = curlyQuote(ch, from > 0 ? view.state.sliceDoc(from - 1, from) : ''); }
      view.dispatch({ ...view.state.replaceSelection(ch), scrollIntoView: true, userEvent: 'input.type' });
      return true;
    },
  });
  // 곧은 따옴표는 둥근 따옴표로, 여는 기호(“ ‘ ( [ { < 「 『 …)는 닫는 짝까지 같이 (writing.js)
  // 순서 주의: 키 처리는 앞에 둔 것이 먼저 → 폴더 화면 키(trtKeys)가 짝 지우기·기본 단축키보다 먼저
  const make = doc => EditorState.create({ doc, extensions: [repeatKeys, treatment ? [trtKeys, trtDeco, trtGuard, trtCaret, trtClick, imageExt, chars ? charsDeco(chars) : []] : typewriter, autoPairs, searchHL,
    history(), drawSelection({ cursorBlinkRate: localStorage.getItem('writer.cursorBlink') === 'off' ? 0 : 1200 }), search({ top: true }), keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap]), flashField, EditorView.lineWrapping, cmTheme, listener, cmPhrases,
    EditorView.contentAttributes.of({ spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', writingsuggestions: 'false' }),
  ] });
  // 폴더 화면: 편집기엔 늘 구분 줄이 있고, 밖으로는(저장·비교) 트리트먼트가 비면 구분 줄 없는 글
  const inDoc = v => treatment ? withMark(v) : v;
  seg.view = new EditorView({ state: make(inDoc('')), parent: host });
  attachMouseControl(seg.view);
  seg.view.contentDOM.setAttribute('contenteditable', 'false');
  const docText = () => seg.view.state.doc.toString();
  seg.get = () => { const t = docText(); return treatment ? joinNote(splitNote(t)) : t; };
  seg.set = v => { seg.settingValue = true; seg.view.setState(make(inDoc(v))); seg.settingValue = false; seg.saved = v; };
  // 바뀐 부분만 바꿔 끼움: 커서·되돌리기 기록이 유지됨 (다른 기기에서 받은 내용을 넣을 때)
  seg.replace = (v, { history: keep = true } = {}) => {
    v = inDoc(v);
    const cur = docText(); if (cur === v) return;
    let a = 0; const max = Math.min(cur.length, v.length);
    while (a < max && cur.charCodeAt(a) === v.charCodeAt(a)) a++;
    let b = 0; while (b < max - a && cur.charCodeAt(cur.length - 1 - b) === v.charCodeAt(v.length - 1 - b)) b++;
    seg.settingValue = true;
    const ins = v.slice(a, v.length - b);
    seg.view.dispatch({ changes: { from: a, to: cur.length - b, insert: ins }, annotations: keep ? [] : Transaction.addToHistory.of(false) });
    seg.settingValue = false;
    if (ins && !seg.quiet) flashRemote(seg, a, a + ins.length); // 들어온 글자만 칠함
  };
  seg.ready = () => { seg.view.contentDOM.setAttribute('contenteditable', 'true'); host.classList.remove('loading'); };
  seg.focus = () => seg.view.focus();
  seg.isComposing = () => seg.view.composing;
  seg.getCursor = () => seg.view.state.selection.main.head;
  seg.setCursor = p => seg.view.dispatch({ selection: { anchor: Math.min(p, seg.view.state.doc.length) } });
  seg.destroy = () => seg.view.destroy();
  return seg;
}

async function loadSeg(seg) {
  try {
    const text = await store.getText(seg.id);
    if (seg.pending) return; // 불러오는 사이에 쳤으면 덮지 않음
    seg.set(text);
    seg.loaded = true;
    seg.ready();
    if (!seg.single) resize(seg);
    if (seg === ui.segs[0]) updateCounts();
  } catch (e) {
    seg.set('');
    if (seg.ta) seg.ta.placeholder = '이 문서를 불러오지 못했어요. 인터넷 연결 후 다시 열어주세요.';
  }
}

const resize = seg => {
  const wrap = $('#editor-wrap'); const top = wrap.scrollTop;
  seg.ta.style.height = 'auto'; seg.ta.style.height = seg.ta.scrollHeight + 'px';
  wrap.scrollTop = top;
};
// 칠 때는 늘어나기만 확인(가벼움), 줄어드는 건 손을 멈췄을 때 한 번에 계산
function resizeSoon(seg) {
  if (seg.rq) return;
  seg.rq = requestAnimationFrame(() => {
    seg.rq = 0;
    if (seg.ta.scrollHeight > seg.ta.clientHeight) seg.ta.style.height = seg.ta.scrollHeight + 'px';
  });
  clearTimeout(seg.shrinkTimer);
  seg.shrinkTimer = setTimeout(() => { if (!seg.composing) resize(seg); }, 1200);
}

// 입력이 잠깐 멈췄을 때만 저장·글자수 계산 (한글 조합 중에는 아무것도 안 함)
function setSaveState(t) { const e = $('#save-state'); if (e.textContent !== t) e.textContent = t; }
function schedule(seg) {
  clearTimeout(seg.timer);
  setSaveState('입력 중…');
  seg.timer = setTimeout(() => flush(seg), 700);
}

async function flush(seg) {
  clearTimeout(seg.timer);
  if (!seg.loaded || !seg.pending) return;
  if (seg.isComposing()) { schedule(seg); return; }
  seg.pending = false;
  const text = seg.get();
  if (seg.noteFor && !store.get(seg.id)) {
    if (!text) return; // 아무것도 안 썼으면 파일을 만들지 않음
    const node = store.noteOf(seg.noteFor) || await store.createNote(seg.noteFor);
    seg.id = node.id;
  }
  const node = store.get(seg.id), before = node && !isHidden(node) ? node.chars || 0 : null;
  await store.setText(seg.id, text);
  // 집필 기록: 이 기기에서 직접 늘린 만큼. 다른 기기 글을 받으면 그때 이미 문서 글자 수(before)가 받은 글 기준이라 그 몫은 안 셈
  if (before != null) addWritten(workOf(seg.id), (store.get(seg.id)?.chars || 0) - before);
  seg.saved = text; // 마지막으로 기기에 저장한 글 (다른 기기 글과 합칠 때 기준)
  if (seg.noteFor) store.notify('note-saved', seg.id); // 오른쪽 시놉시스에도 반영
  setSaveState('기기에 저장됨');
  updateCounts();
  sync.soon();
}
async function flushAll() { await Promise.all([...ui.segs.map(flush), talk?.flush()]); }

function select(id, { focusEditor = true } = {}) {
  ui.focusEditor = focusEditor;
  const hadEdits = ui.segs.some(s => s.pending);
  flushAll().then(() => { if (hadEdits) sync.now(); }); // 쓰던 글이 있으면 다른 문서로 옮길 때 바로 올림
  ui.selected = id;
  id ? localStorage.setItem('writer.selected', id) : localStorage.removeItem('writer.selected');
  renderTreeSoon();
  openEditor();
  if (id && store.get(id)?.type === 'doc') sync.checkOne(id); // 문서를 여는 순간 최신본 확인 시작
  synopsis.load();
}

function openEditor() {
  ui.segs.forEach(s => { if (s.ta) io.unobserve(s.ta); s.destroy?.(); });
  ui.segs = []; ui.focused = null;
  const ed = $('#editor');
  const n = store.get(ui.selected);
  refreshTitle();
  if (!n || n.deleted) { ed.replaceChildren(); $('#empty').hidden = false; updateCounts(); return; }
  $('#empty').hidden = true;
  $('#editor-wrap').scrollTop = 0;

  if (isGuide(n)) {
    // AI 지침: 폴더 화면과 같은 모양 (제목·설명 한 줄 + 편집기)
    ed.className = 'folder-page';
    const head = el('div', { class: 'folder-head' },
      el('div', { class: 'fh-title' }, svgEl(ICON_GUIDE, 'ico'), el('span', { text: 'AI 지침' })),
      el('div', { class: 'fh-meta', text: '모든 AI 대화에 항상 함께 보내요 · 드라이브 "AI 지침.md"' }));
    const seg = makeCmSeg(n); seg.el.classList.add('folder-note');
    ui.segs = [seg];
    ed.replaceChildren(head, seg.el);
    loadSeg(seg).then(() => { if (!narrow() && ui.focusEditor !== false) seg.focus(); });
  } else if (n.type === 'doc') {
    ed.className = 'single';
    const seg = makeCmSeg(n);
    ui.segs = [seg];
    ed.replaceChildren(seg.el);
    loadSeg(seg).then(() => { if (!narrow() && ui.focusEditor !== false) seg.focus(); });
  } else {
    // 폴더: 안의 문서 본문은 불러오지 않음. 이름·요약 한 줄 + 이 폴더에 대한 메모만
    ed.className = 'folder-page';
    const docs = store.descendantsDocs(n.id);
    let subs = 0; const count = pid => store.children(pid).forEach(c => { if (c.type === 'folder') { subs++; count(c.id); } }); count(n.id);
    const meta = [`문서 ${fmt(docs.length)}개`, subs ? `하위 폴더 ${fmt(subs)}개` : null, `${fmt(store.folderChars(n.id))}자`].filter(Boolean).join(' · ');
    // + : 메모에 구역 추가 (이름을 넣으면 맨 아래에 '이름' 구분선이 생김, 모든 폴더 공통)
    const addSec = el('button', { type: 'button', class: 'icon fh-add fh-sec', title: '메모 구역 추가', 'aria-label': '메모 구역 추가' },
      svgEl('<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M9 4v10M4 9h10"/></svg>'));
    addSec.onclick = () => addNoteSection();
    // 이미지: 사진 보관함·파일에서 골라 커서가 있던 줄 다음에 넣음 (끌어다 놓기·붙여 넣기도 됨)
    const addImg = el('button', { type: 'button', class: 'icon fh-add fh-img', title: '이미지 넣기', 'aria-label': '이미지 넣기' },
      svgEl('<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3.5" width="13" height="11" rx="2"/><circle cx="6.5" cy="7.5" r="1.3"/><path d="m3 13 3.8-3.6 2.7 2.4 2.2-2 3.3 3.2"/></svg>'));
    addImg.onclick = () => {
      const inp = el('input', { type: 'file', accept: 'image/*', multiple: '', hidden: '' });
      inp.onchange = () => { const v = ui.segs[0]?.view; if (v && inp.files.length) insertImages(v, [...inp.files], v.state.selection.main.head); inp.remove(); };
      document.body.append(inp); inp.click();
    };
    const head = el('div', { class: 'folder-head' },
      el('div', { class: 'fh-title' }, nodeIcon(n), el('span', { text: n.title }), addImg, addSec),
      el('div', { class: 'fh-meta', text: meta }));
    // 메모는 처음 쓸 때 만들어짐 (빈 폴더마다 파일이 생기지 않게)
    const note = store.noteOf(n.id);
    const seg = makeCmSeg(note || { id: 'note-draft:' + n.id }, { treatment: true, chars: !n.parentId ? n.id : null }); // 작품 폴더(맨 위 폴더)면 맨 아래 Characters
    seg.noteFor = n.id; seg.el.classList.add('folder-note');
    ui.segs = [seg];
    ed.replaceChildren(head, seg.el);
    const markEmpty = () => { seg.el.classList.toggle('is-empty', !splitNote(seg.get()).syn); stickyNoteHead(seg); };
    seg.onChange = markEmpty;
    seg.view.scrollDOM.addEventListener('scroll', () => stickyNoteHead(seg), { passive: true });
    if (note) loadSeg(seg).then(markEmpty);
    else { seg.set(''); seg.loaded = true; seg.ready(); markEmpty(); }
  }
  updateCounts();
}

function refreshTitle() {
  const n = store.get(ui.selected);
  $('#title').value = n && !n.deleted ? n.title : '';
  $('#title-top').textContent = n && !n.deleted ? n.title : '';
  $('#doc-head').hidden = !n || n.deleted;
  $('#title').disabled = !n || n.deleted;
}
$('#title').addEventListener('change', async () => {
  if (!ui.selected) return;
  await store.rename(ui.selected, $('#title').value);
  refreshTitle(); sync.soon();
});
// 글을 쓰는 동안 아래 바 제목을 숨기고, 포인터를 움직이거나 누르면 다시 보임
// 본문을 누르는 순간(키보드가 뜨기 전)부터 그 문서 최신본 확인을 시작
$('#editor-wrap').addEventListener('pointerdown', () => { const seg = ui.segs[0]; if (seg?.id) sync.checkOne(seg.id); }, true);
$('#editor-wrap').addEventListener('keydown', e => { if (!e.metaKey && !e.ctrlKey) document.body.classList.add('typing'); }, true);
const showTitle = () => document.body.classList.remove('typing');
document.addEventListener('pointermove', showTitle, { passive: true });
document.addEventListener('pointerdown', showTitle, { passive: true });
$('#title').addEventListener('input', () => { $('#title-top').textContent = $('#title').value; });
// 아래 바 문서 제목: 평소엔 읽기 전용, 두 번 연속 누르면 고치기. 끝나면(포커스 빠지면) 다시 읽기 전용
const titleIn = $('#title');
const editTitle = () => { titleIn.readOnly = false; titleIn.classList.add('editing'); titleIn.focus(); titleIn.select(); };
titleIn.readOnly = true;
titleIn.addEventListener('click', e => { if (titleIn.readOnly && dblTap('doc-title', e)) editTitle(); });
titleIn.addEventListener('blur', () => { titleIn.readOnly = true; titleIn.classList.remove('editing'); });
$('#title').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ui.segs[0]?.focus(); }
});

let countTimer = null;
function updateCounts() {
  if (countTimer) return; // 치는 동안에도 0.25초마다 갱신 (멈출 때까지 미루지 않음)
  countTimer = setTimeout(() => {
    countTimer = null;
    const seg = ui.focused || (ui.segs.length === 1 ? ui.segs[0] : null);
    if (seg && seg.loaded && !seg.noteFor) {
      const c = countChars(seg.get());
      const target = goalsOf(workOf(seg.id))?.doc; // 회차 목표가 있으면 '3,200 / 5,000자'
      $('#count-doc').replaceChildren(target ? `${fmt(c.withSpaces)} / ${fmt(target)}자` : `${fmt(c.withSpaces)}자`, el('span', { class: 'cnt-sub', text: ` (공백 제외 ${fmt(c.noSpaces)}자)` })); // 좁은 화면에선 괄호 부분 숨김
    } else $('#count-doc').textContent = '';
    renderGoal();
    const n = store.get(ui.selected);
    $('#count-total').textContent = n && n.type === 'folder' ? `폴더 전체 ${fmt(store.folderChars(n.id))}자` : '';
  }, 250);
}

// 다른 기기에서 바뀐 문서가 지금 열려 있으면
store.on(async (kind, id) => {
  if (kind === 'tree') {
    renderTreeSoon(); synopsis.refresh();
    // 폴더 화면에 빈 메모 칸이 열려 있는데 다른 기기에서 만든 메모가 들어오면 바로 보여줌
    const d = ui.segs[0];
    if (d?.noteFor && !store.get(d.id) && !d.pending) { const m = store.noteOf(d.noteFor); if (m) { d.id = m.id; d.loaded = false; await loadSeg(d); d.onChange?.(); } }
    return;
  }
  if (kind === 'chats') { chat?.reload(); return; }
  if (kind === 'icon') { const c = localStorage.getItem('writer.iconCustom'); if (c && !iconList().includes(c)) saveIconList([...iconList(), c]); applyIcon(); return; }
  if (kind === 'settings') { updateCounts(); deployEtag = null; checkDeploy(); chat?.render(); noteSectionsChanged(); applyLayout(); synopsis.load(); return; }
  if (kind === 'project') { if (!projectName.isContentEditable) projectName.textContent = localStorage.getItem('writer.projectName') || '원고'; return; }
  if (kind === 'remote' || kind === 'note-saved') synopsis.refresh(); // 오른쪽 시놉시스도 최신으로
  if (kind !== 'remote') return;
  const seg = ui.segs.find(s => s.id === id);
  if (!seg) return;
  // 한글 조합 중이면 조합이 끝난 뒤에 넣음
  while (seg.isComposing?.()) await new Promise(r => setTimeout(r, 120));
  if (seg.pending && seg.loaded) {
    // 내가 치던 중이면: 마지막 저장본·내 것·받은 것을 세 갈래로 합쳐 그 자리에 넣음 (사본 없이)
    const remoteText = await store.getText(id);
    const mine = seg.get();
    const merged = remoteText === mine ? mine : seg.saved != null ? merge3(seg.saved, mine, remoteText) : null;
    if (merged != null) { seg.replace(merged); seg.pending = true; await flush(seg); return; }
    // 같은 곳을 서로 다르게 고쳐서 합칠 수 없을 때만: 받은 버전을 사본으로 남기고 내 것을 저장
    if (remoteText !== mine) {
      const n = store.get(id);
      const copy = await store.create('doc', n.parentId, `${n.title} (다른 기기 버전)`, { afterId: id });
      await store.setText(copy.id, remoteText);
    }
    await flush(seg);
  } else if (seg.loaded) {
    // 안 치고 있으면: 바뀐 부분만 바꿔 끼움 (커서 위치 그대로)
    const t = await store.getText(id);
    if (seg.pending) { store.notify('remote', id); return; } // 그사이 치기 시작했으면 위의 합치기로
    seg.replace(t); seg.saved = t; updateCounts();
  } else {
    await loadSeg(seg);
  }
});

/* ───────────── 동기화 표시 ───────────── */
const APP_VERSION = '1.16.0';
let chat = null;
const LABEL = { local: '기기에만 저장', syncing: '동기화 중…', synced: '동기화됨', offline: '오프라인', auth: '드라이브 연결 필요', error: '동기화 오류' };
sync.onStatus(s => {
  const chip = $('#sync-chip');
  chip.className = 'chip ' + s.state;
  chip.textContent = LABEL[s.state] + (s.state === 'synced' && s.detail ? ' ' + s.detail : '');
  chip.title = s.state === 'error' ? s.detail : '';
  const dot = $('#sync-dot');
  dot.className = 'sync-dot ' + s.state;
  dot.title = LABEL[s.state] + (s.state === 'synced' && s.detail ? ' ' + s.detail : '') + (s.state === 'error' ? ': ' + s.detail : '');
  if (s.state === 'synced' || s.state === 'syncing') renderTreeSoon();
});
$('#sync-chip').onclick = async () => {
  const s = sync.status();
  if (s.state === 'local') return openSettings();
  if (s.state === 'auth') return connectDrive(true);
  if (s.state === 'error') { const ok = await confirmBox('동기화 오류', s.detail + '\n\n원고는 기기에 안전하게 저장되어 있어요.', '다시 시도'); if (!ok) return; }
  await flushAll(); sync.run();
};

async function connectDrive(silent = false) {
  const id = clientId();
  if (!id) return openSettings();
  await flushAll(); // 구글 화면으로 넘어가기 전에 쓰던 글 저장
  drive.connect(id, { silent });
}

/* ───────────── 오른쪽 사이드바 ─────────────
   넓은 화면: 접으면 오른쪽 위 동그란 버튼으로 다시 열기 (기기마다 기억). 휴대폰: 오른쪽에서 밀려 나오는 서랍 */
function setRside(open) {
  if (narrow()) { document.body.classList.toggle('rside-open', open); if (open) document.body.classList.remove('side-open'); return; }
  document.body.classList.toggle('rside-hidden', !open);
  localStorage.setItem('writer.rsideHidden', open ? '0' : '1');
}
const rsideOpen = () => narrow() ? document.body.classList.contains('rside-open') : !document.body.classList.contains('rside-hidden');
{
  const pref = localStorage.getItem('writer.rsideHidden');
  if (pref === '1' || (pref == null && innerWidth < 1100)) document.body.classList.add('rside-hidden');
  $('#btn-rside-toggle').onclick = () => setRside(!rsideOpen()); // 왼쪽 머리줄의 오른쪽 사이드바 버튼: 열려 있으면 칠해짐
  $('#btn-rside').onclick = () => setRside(true);
  $('#scrim').addEventListener('click', () => document.body.classList.remove('rside-open'));
}

/* ───────────── 탭(패널): Synopsis·AI ─────────────
   좌우 사이드바에 위아래로 놓임. 머리줄을 끌면(손가락은 0.35초 누른 뒤) 순서를 바꾸거나 반대쪽 사이드바로 옮김. 배치는 기기마다 기억 */
const panelEl = id => document.querySelector(`.panel[data-panel="${id}"]`);
// 같은 사이드바 안 탭 사이 높이 조절: 펼친 탭 사이마다 손잡이. 마지막으로 펼친 탭이 남은 높이를 다 가짐. 높이는 기기마다 기억
const panelH = () => { try { return JSON.parse(localStorage.getItem('writer.panelH') || '{}'); } catch { return {}; } };
function layoutDock(dock) {
  dock.querySelectorAll(':scope > .panel-rz').forEach(r => r.remove());
  const open = [...dock.querySelectorAll(':scope > .panel')].filter(p => !p.classList.contains('folded'));
  const hs = panelH();
  dock.querySelectorAll(':scope > .panel').forEach(p => { p.style.flex = ''; p.style.height = ''; });
  open.forEach((p, i) => {
    if (i === open.length - 1) return; // 마지막은 남은 높이
    if (hs[p.dataset.panel]) { p.style.flex = 'none'; p.style.height = hs[p.dataset.panel] + 'px'; }
    const rz = el('div', { class: 'resizer h panel-rz', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': '탭 높이 조절' });
    rz.dataset.for = p.dataset.panel;
    open[i + 1].before(rz);
  });
}
document.addEventListener('pointerdown', e => {
  const rz = e.target.closest('.panel-rz'); if (!rz || e.button > 0) return;
  e.preventDefault(); e.stopPropagation();
  const p = panelEl(rz.dataset.for), dock = p.parentElement;
  const y0 = e.clientY, h0 = p.getBoundingClientRect().height;
  // 아래쪽 탭들이 최소한 머리줄+조금은 보이게
  const below = [...dock.querySelectorAll(':scope > .panel')].slice([...dock.querySelectorAll(':scope > .panel')].indexOf(p) + 1);
  const reserve = below.reduce((a, q) => a + (q.classList.contains('folded') ? q.getBoundingClientRect().height : 120), 0);
  const max = dock.getBoundingClientRect().bottom - p.getBoundingClientRect().top - reserve;
  rz.classList.add('dragging'); rz.setPointerCapture?.(e.pointerId); document.body.style.cursor = 'row-resize';
  p.style.flex = 'none';
  const move = ev => { p.style.height = Math.round(Math.max(100, Math.min(max, h0 + ev.clientY - y0))) + 'px'; };
  const up = () => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    rz.classList.remove('dragging'); document.body.style.cursor = '';
    const hs = panelH(); hs[p.dataset.panel] = Math.round(p.getBoundingClientRect().height);
    localStorage.setItem('writer.panelH', JSON.stringify(hs));
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}, true);
// 탭 배치(좌우·순서·숨김·접힘)는 드라이브 '앱 설정.json'으로 모든 기기에 같게. 높이는 화면마다 달라 기기별
// 직접 바꿨을 때만 올림 (앱을 열 때 옛 배치로 다른 기기 것을 덮지 않게)
let applyingLayout = false;
function updateDocks({ user = false } = {}) {
  const left = $('#dock-left');
  layoutDock(left); layoutDock($('#dock-right'));
  document.body.classList.toggle('dock-left-open', !!left.querySelector('.panel:not(.folded)'));
  const ids = q => [...document.querySelectorAll(q)].map(p => p.dataset.panel);
  const v = JSON.stringify({ left: ids('#dock-left > .panel'), right: ids('#dock-right > .panel'), hidden: ids('#panel-store > .panel'), folded: ids('.panel.folded'), pos: panelPos });
  const before = localStorage.getItem('writer.panels');
  localStorage.setItem('writer.panels', v);
  if (user && !applyingLayout && v !== before) { localStorage.setItem('writer.settingsPending', '1'); sync.soon(800); }
}
const foldPanel = {};
var panelPos = {}; // 숨기기 직전 자리 {사이드바, 앞·뒤 탭} — 다시 켜면 그 자리로
function applyLayout() {
  applyingLayout = true;
  try {
    // 저장된 배치대로. 배치에 없는 탭(새로 생긴 Treatment 등)은 숨겨 두고 ⋯ 메뉴에서 꺼냄
    const saved = JSON.parse(localStorage.getItem('writer.panels') || 'null') || { right: ['synopsis', 'talk', 'ai'], left: [] };
    // 1.7.0: Talk 탭이 생김 → 배치에 없으면 한 번, 오른쪽 사이드바 Treatment(없으면 Synopsis) 아래에 넣음
    if (!localStorage.getItem('writer.talkPlaced')) {
      localStorage.setItem('writer.talkPlaced', '1');
      const inAny = ['left', 'right', 'hidden'].some(k => (saved[k] || []).includes('talk'));
      if (!inAny) {
        saved.right ||= [];
        const at = ['treatment', 'synopsis'].map(x => saved.right.indexOf(x)).find(i => i >= 0);
        saved.right.splice(at == null ? 0 : at + 1, 0, 'talk');
        localStorage.setItem('writer.panels', JSON.stringify(saved));
      }
    }
    if (saved.pos && typeof saved.pos === 'object') panelPos = saved.pos;
    ensureNotePanels();
    const seen = new Set();
    for (const side of ['right', 'left']) {
      const dock = $(side === 'left' ? '#dock-left' : '#dock-right');
      const want = (saved[side] || []).filter(id => id !== 'talk' && panelEl(id) && !seen.has(id) && seen.add(id)); // 1.16.0: Talk는 탭이 아니라 팝업
      const now = [...dock.querySelectorAll(':scope > .panel')].map(p => p.dataset.panel);
      if (want.join() !== now.join()) want.forEach(id => dock.append(panelEl(id))); // 같으면 건드리지 않음 (쓰는 중인 칸 포커스 유지)
    }
    document.querySelectorAll('.panel:not(#talk)').forEach(p => { if (!seen.has(p.dataset.panel) && p.parentElement.id !== 'panel-store') $('#panel-store').append(p); });
    // 1.9.0: 탭 메뉴(⋯)가 Synopsis에만 있음 → Synopsis가 숨겨져 있으면 오른쪽 사이드바 맨 위로 되돌림
    if (panelEl('synopsis').parentElement.id === 'panel-store') { const d = $('#dock-right'); d.insertBefore(panelEl('synopsis'), d.querySelector(':scope > .panel')); }
    if (Array.isArray(saved.folded)) for (const id of panelIds()) {
      const want = saved.folded.includes(id), p = panelEl(id); if (!p) continue;
      if (p.classList.contains('folded') === want) continue;
      if (id === 'ai') $('#chat-fold').click(); else foldPanel[id](want);
    }
  } catch {}
  updateDocks();
  applyingLayout = false;
}
let panelDrag = null, panelDragEnd = 0;
function setupPanels() {
  // 접기: AI는 원래 접기 그대로, Synopsis·Treatment(와 직접 만든 구역 탭)도 같은 모양
  wireNotePanel(panelEl('synopsis'), 'writer.synFolded');
  wireNotePanel(panelEl('treatment'), 'writer.trtFolded');
  $('#chat .panel-more').addEventListener('click', e => { e.stopPropagation(); openPanelMenu(e.currentTarget); });
  // 끌어서 놓은 직후의 클릭은 접기로 받지 않음
  $('#chat-fold').addEventListener('click', e => {
    if (Date.now() - panelDragEnd < 300) { e.stopImmediatePropagation(); e.preventDefault(); return; }
    const user = !applyingLayout; setTimeout(() => updateDocks({ user }));
  }, true);
  applyLayout();
}
// 탭 목록: 메모 구역(Synopsis, Treatment, 직접 만든 구역) 다음에 Talk, AI
const panelNames = () => [...noteSections().map(x => [x.panel, x.label]), ['ai', 'AI']];
const panelIds = () => panelNames().map(x => x[0]);
function wireNotePanel(p, key) {
  const fold = (f, user, init) => { p.classList.toggle('folded', f); p.querySelector('.caret').classList.toggle('open', !f); localStorage.setItem(key, f ? '1' : ''); if (!init) updateDocks({ user }); };
  foldPanel[p.dataset.panel] = fold;
  fold(localStorage.getItem(key) === '1', false, true); // 처음엔 배치 저장 전이라 저장하지 않음
  p.querySelector('.chat-fold').addEventListener('click', () => { if (Date.now() - panelDragEnd < 300) return; fold(!p.classList.contains('folded'), true); });
  // ⋯: 쓸 수 있는 탭 목록. 보이는 탭은 체크, 누르면 보이기/숨기기 (마지막 하나는 숨길 수 없음)
  p.querySelector('.panel-more').addEventListener('click', e => { e.stopPropagation(); openPanelMenu(e.currentTarget); });
}
// 직접 만든 구역의 탭: 처음엔 숨겨 둔 채 만들고 ⋯에서 꺼냄
var notePanelReg = new Map();
function ensureNotePanels() {
  for (const x of noteSections()) {
    if (!x.custom || panelEl(x.panel)) continue;
    const ta = noteMiniEditor(x.label);
    const label = el('span', { class: 'syn-folder' }), empty = el('p', { class: 'syn-empty', hidden: '', text: `폴더 안의 문서를 열면 그 폴더의 ${x.label}이(가) 보여요.` });
    const p = el('section', { class: 'panel', 'data-panel': x.panel },
      el('div', { class: 'chat-head panel-head' },
        el('button', { class: 'chat-fold', type: 'button', 'aria-label': `${x.label} 접기/펴기` }, $('#trt-fold .caret').cloneNode(true), el('span', { text: x.label })),
        label, $('#treatment .panel-more').cloneNode(true)),
      el('div', { class: 'syn-body' }, ta.dom, empty));
    $('#panel-store').append(p);
    wireNotePanel(p, 'writer.fold.' + x.panel);
    notePanelReg.set(x.panel, notePanel({ ta, label, empty, part: x.id }));
  }
}
const ICON_CHECK = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m4 9.5 3.2 3L14 5.5"/></svg>';
function openPanelMenu(btn) {
  const here = btn.closest('.panel'), dock = here.parentElement;
  ensureNotePanels();
  const names = panelNames().filter(([id]) => panelEl(id));
  const visible = id => panelEl(id).parentElement.id !== 'panel-store';
  const shown = names.filter(([id]) => visible(id)).length;
  // 1.9.0: ⋯는 Synopsis에만. 직접 만든 탭 삭제도 여기 아래에
  const del = noteSections().filter(x => x.custom).map(x => ({ label: `‘${x.label}’ 탭 삭제`, danger: true, run: () => deleteNoteSection(x.label) }));
  openMenu(btn, [...names.map(([id, name]) => {
    const on = visible(id);
    const b = el('button', { type: 'button', class: 'check-item' + (on ? ' on' : '') }, el('span', { text: name }));
    b.append(svgEl(ICON_CHECK, 'check-ico'));
    if (on && (shown === 1 || id === 'synopsis')) { b.disabled = true; return b; } // Synopsis는 숨기지 않음 (탭 메뉴가 여기에만 있어서)
    b.onclick = () => {
      closeMenu();
      const p = panelEl(id);
      if (on) {
        // 숨기기 직전 자리를 기억 (어느 사이드바, 바로 앞·뒤 탭)
        const sib = (el, dir) => { let q = el[dir]; while (q && !q.classList?.contains('panel')) q = q[dir]; return q?.dataset.panel || null; };
        panelPos[id] = { side: p.parentElement.id === 'dock-left' ? 'left' : 'right', after: sib(p, 'previousElementSibling'), before: sib(p, 'nextElementSibling') };
        $('#panel-store').append(p);
      } else {
        const pos = panelPos[id];
        const inDock = (d, pid) => { const q = pid && panelEl(pid); return q && q.parentElement === d ? q : null; };
        let d = dock, ref;
        if (pos) {
          // 마지막에 있던 자리로: 그 사이드바에서 원래 앞 탭 뒤, 없으면 원래 뒤 탭 앞
          d = $(pos.side === 'left' ? '#dock-left' : '#dock-right');
          const a = inDock(d, pos.after), bfr = inDock(d, pos.before);
          ref = a ? (() => { let q = a.nextElementSibling; while (q && !q.classList.contains('panel')) q = q.nextElementSibling; return q; })() : bfr || (pos.after === null ? d.querySelector(':scope > .panel') : null);
        } else {
          // 처음 켜는 탭: 정해진 순서(Synopsis → Treatment → 직접 만든 구역 → AI)로 이 사이드바에
          const order = panelIds();
          ref = [...d.querySelectorAll(':scope > .panel')].find(q => order.indexOf(q.dataset.panel) > order.indexOf(id)) || null;
        }
        d.insertBefore(p, ref || null); p.classList.remove('folded'); p.querySelector('.caret')?.classList.add('open'); if (id === 'synopsis') localStorage.setItem('writer.synFolded', ''); else if (id === 'treatment') localStorage.setItem('writer.trtFolded', ''); else if (id === 'talk') localStorage.setItem('writer.talkFolded', ''); else if (id === 'ai') localStorage.setItem('writer.chatFolded', ''); else localStorage.setItem('writer.fold.' + id, ''); }
      updateDocks({ user: true }); synopsis.load();
    };
    return b;
  }), ...(del.length ? ['-', ...del] : [])]);
}
// ⌘Z로 방금 지운 탭 되돌리기: 칸 목록·탭 배치·옮겨진 내용을 지우기 전으로 (그 뒤 고친 메모는 건드리지 않음)
var lastTabDelete = null;
async function restoreTabDelete() {
  const u = lastTabDelete; lastTabDelete = null; if (!u) return;
  for (const x of u.notes) if ((await store.getText(x.id)) === x.after) await store.setText(x.id, x.before);
  localStorage.setItem('writer.noteSections', u.list);
  ensureNotePanels();
  if (u.layout) localStorage.setItem('writer.panels', u.layout);
  applyLayout(); updateDocks({ user: true });
  localStorage.setItem('writer.settingsPending', '1'); sync.soon(800);
  const seg = ui.segs[0];
  if (seg?.noteFor && seg.view) {
    const m = store.noteOf(seg.noteFor), t = m ? await store.getText(m.id) : seg.get();
    const top = seg.view.scrollDOM.scrollTop;
    seg.quiet = true; seg.replace(t, { history: false }); seg.quiet = false; seg.saved = t; seg.pending = false;
    seg.view.scrollDOM.scrollTop = top; stickyNoteHead(seg);
  }
  synopsis.load();
}
// 직접 만든 메모 칸 지우기: 탭과 모든 폴더 메모의 그 칸(글·그림 줄)을 함께 지움. 되돌릴 수 없어서 한 번 묻고 지움
async function deleteNoteSection(name) {
  const secs = noteSections(), i = secs.findIndex(x => x.id === 'c:' + name), above = secs[i - 1];
  const yes = await modal(done => [
    el('h3', { text: `‘${name}’ 탭을 삭제할까요?` }),
    el('p', { class: 'modal-desc', text: `모든 폴더 메모에서 ‘${name}’ 칸이 없어지고, 그 칸에 쓴 글과 그림은 바로 위 ‘${above.label}’ 칸 끝으로 옮겨져요.` }),
    el('div', { class: 'inline-field end' }, el('button', { type: 'button', class: 'inline-ok danger', text: '삭제', onclick: () => done(true) })),
  ]);
  if (!yes) return;
  await flushAll();
  const id = 'c:' + name;
  const undo = { name, list: localStorage.getItem('writer.noteSections') || '[]', layout: localStorage.getItem('writer.panels'), notes: [] };
  // 먼저 폴더 메모에서 그 칸을 뺌 (칸 이름을 아는 동안 나눠야 하므로 목록에서 빼기 전에)
  for (const n of store.all().filter(x => x.note && !x.deleted && x.parentId != null)) {
    const t = await store.getText(n.id), parts = splitNote(t);
    // 바로 위 칸의 마지막 글줄 바로 아래에 바짝 붙임 (사이 빈 줄은 없앰)
    const moved = (parts[id] || '').replace(/^\s*\n/, '').replace(/\n\s*$/, '');
    if (moved.trim()) { const up = (parts[above.id] || '').replace(/\n\s*$/, ''); parts[above.id] = up.trim() ? `${up}\n${moved}` : moved; }
    parts[id] = '';
    const next = joinNote(parts);
    if (next !== t) { await store.setText(n.id, next); undo.notes.push({ id: n.id, before: t, after: next }); }
  }
  let list = []; try { list = JSON.parse(localStorage.getItem('writer.noteSections') || '[]'); } catch {}
  localStorage.setItem('writer.noteSections', JSON.stringify(list.filter(x => x !== name)));
  const pid = 'note:' + name;
  panelEl(pid)?.remove(); notePanelReg.delete(pid); delete foldPanel[pid]; delete panelPos[pid]; localStorage.removeItem('writer.fold.' + pid);
  if (!document.querySelector('#dock-left > .panel, #dock-right > .panel')) $('#dock-right').append(panelEl('synopsis'));
  updateDocks({ user: true });
  localStorage.setItem('writer.settingsPending', '1'); sync.soon(800);
  // 열린 폴더 화면은 다시 그리지 않고 그 자리에서 바꿈 (보던 위치 그대로)
  const seg = ui.segs[0];
  if (seg?.noteFor && seg.view) {
    const m = store.noteOf(seg.noteFor), t = m ? await store.getText(m.id) : seg.get();
    const top = seg.view.scrollDOM.scrollTop;
    seg.quiet = true; seg.replace(t, { history: false }); seg.quiet = false; seg.saved = t; seg.pending = false;
    seg.view.scrollDOM.scrollTop = top; stickyNoteHead(seg);
  }
  undo.docAfter = seg?.view ? seg.view.state.doc.toString() : null;
  lastTabDelete = undo;
  synopsis.load();
}
// 1.7.0: 인물 정리는 Talk로 옮겨 감 → 직접 만든 'Characters' 칸이 모든 폴더 메모에서 비어 있으면 그 칸과 탭을 없앰 (한 번만)
async function migrateCharacters() {
  if (localStorage.getItem('writer.charsMigrated')) return;
  const x = noteSections().find(s => s.custom && s.label.toLowerCase() === 'characters');
  if (!x) { localStorage.setItem('writer.charsMigrated', '1'); return; }
  for (const n of store.all().filter(m => m.note && !m.deleted && m.parentId != null)) {
    if ((splitNote(await store.getText(n.id))[x.id] || '').trim()) { localStorage.setItem('writer.charsMigrated', '1'); return; } // 쓴 게 있으면 그대로 둠
  }
  localStorage.setItem('writer.charsMigrated', '1');
  let list = []; try { list = JSON.parse(localStorage.getItem('writer.noteSections') || '[]'); } catch {}
  localStorage.setItem('writer.noteSections', JSON.stringify(list.filter(v => v !== x.label)));
  panelEl(x.panel)?.remove(); notePanelReg.delete(x.panel); delete foldPanel[x.panel]; delete panelPos[x.panel]; localStorage.removeItem('writer.fold.' + x.panel);
  updateDocks({ user: true }); noteSectionsChanged();
  localStorage.setItem('writer.settingsPending', '1'); sync.soon(800);
}
const panelLine = el('div', { class: 'drop-line', id: 'panel-line', hidden: '' }); document.body.append(panelLine);
function panelTarget(x, y) {
  // 손가락이 올라가 있는 사이드바의 탭 자리, 그 안에서 놓일 순서
  for (const [dock, aside] of [[$('#dock-right'), $('#rside')], [$('#dock-left'), $('#sidebar')]]) {
    const r = aside.getBoundingClientRect();
    if (getComputedStyle(aside).visibility === 'hidden' || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const items = [...dock.querySelectorAll(':scope > .panel')].filter(p => p !== panelDrag.el);
    let i = items.findIndex(p => { const b = p.getBoundingClientRect(); return y < b.top + Math.min(b.height, 60) / 2; });
    if (i < 0) i = items.length;
    let lineY;
    if (!items.length) lineY = dock.id === 'dock-left' ? $('#tree').getBoundingClientRect().bottom - 1 : dock.getBoundingClientRect().top + 1;
    else lineY = i < items.length ? items[i].getBoundingClientRect().top : items[items.length - 1].getBoundingClientRect().bottom - 1;
    return { dock, index: i, items, lineY, left: r.left + 8, width: r.width - 16 };
  }
  return null;
}
function startPanelDrag() {
  const d = panelDrag, r = d.head.getBoundingClientRect();
  d.on = true; d.ox = d.sx - r.left; d.oy = d.sy - r.top;
  d.ghost = d.head.cloneNode(true); d.ghost.classList.add('panel-ghost'); d.ghost.removeAttribute('id');
  d.ghost.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
  d.ghost.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
  document.body.append(d.ghost); d.el.classList.add('drag-src'); document.body.classList.add('panel-dragging');
  d.ghost.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.03)' }], { duration: 160, easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'forwards' });
  navigator.vibrate?.(8);
}
document.addEventListener('pointerdown', e => {
  const head = e.target.closest('.panel-head'); if (!head || e.button > 0 || panelDrag) return;
  if (e.target.closest('#chat-back, [contenteditable=true], input, textarea')) return;
  panelDrag = { el: head.closest('.panel'), head, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, pid: e.pointerId, touch: e.pointerType === 'touch', on: false };
  if (panelDrag.touch) panelDrag.timer = setTimeout(() => { if (panelDrag && !panelDrag.on) startPanelDrag(); }, 350);
}, true);
window.addEventListener('pointermove', e => {
  const d = panelDrag; if (!d || e.pointerId !== d.pid) return;
  d.x = e.clientX; d.y = e.clientY;
  if (!d.on) {
    const dist = Math.hypot(d.x - d.sx, d.y - d.sy);
    if (d.touch) { if (dist > 8) { clearTimeout(d.timer); panelDrag = null; } return; }
    if (dist < 6) return;
    startPanelDrag();
  }
  d.ghost.style.left = (d.x - d.ox) + 'px'; d.ghost.style.top = (d.y - d.oy) + 'px';
  d.tg = panelTarget(d.x, d.y);
  panelLine.hidden = !d.tg;
  if (d.tg) { panelLine.style.left = d.tg.left + 'px'; panelLine.style.width = d.tg.width + 'px'; panelLine.style.top = (d.tg.lineY - 1) + 'px'; }
}, true);
function endPanelDrag(cancel) {
  const d = panelDrag; panelDrag = null; if (!d) return;
  clearTimeout(d.timer); if (!d.on) return;
  panelDragEnd = Date.now();
  panelLine.hidden = true; document.body.classList.remove('panel-dragging'); d.el.classList.remove('drag-src');
  d.ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120 }).onfinish = () => d.ghost.remove();
  if (cancel || !d.tg) return;
  d.tg.dock.insertBefore(d.el, d.tg.items[d.tg.index] || null);
  updateDocks({ user: true });
}
window.addEventListener('pointerup', e => { if (panelDrag && e.pointerId === panelDrag.pid) endPanelDrag(false); }, true);
window.addEventListener('pointercancel', e => { if (panelDrag && e.pointerId === panelDrag.pid) endPanelDrag(true); }, true);
document.addEventListener('touchmove', e => { if (panelDrag?.on) e.preventDefault(); }, { passive: false });

/* ───────────── Synopsis·Treatment: 지금 문서의 바로 위 폴더 메모 ─────────────
   폴더 메모 한 파일에 위는 시놉시스, '-- 트리트먼트' 줄 아래는 트리트먼트. 탭마다 자기 부분만 고침.
   폴더1 > 폴더2 > 문서면 폴더2 것만. 폴더를 고르면 그 폴더 것 */
function notePanel({ ta, label, empty, part, name }) {
  let folderId = null, timer = null, pending = false;
  const folderFor = n => !n || n.deleted || isHidden(n) ? null : n.type === 'folder' ? n.id : n.parentId;
  async function save() {
    clearTimeout(timer); timer = null;
    if (!pending || !folderId) { pending = false; return; }
    pending = false;
    let m = store.noteOf(folderId);
    const cur = m ? await store.getText(m.id) : '';
    const parts = splitNote(cur); parts[part] = ta.value;
    const text = joinNote(parts);
    if (text === cur) return;
    if (!m) { if (!text) return; m = await store.createNote(folderId); }
    await store.setText(m.id, text);
    // 가운데에 같은 폴더 화면이 열려 있으면 그쪽 메모도 맞춤
    const seg = ui.segs[0];
    if (seg?.noteFor === folderId && !seg.pending && seg.loaded && seg.get() !== text) {
      if (!store.get(seg.id)) seg.id = m.id;
      seg.quiet = true; seg.replace(text); seg.quiet = false; seg.saved = text; seg.onChange?.();
    }
    store.notify('note-saved', m.id); // 다른 탭(시놉시스↔트리트먼트)도 맞춤
    sync.soon();
  }
  async function load() {
    if (pending) await save();
    folderId = folderFor(store.get(ui.selected));
    const f = folderId ? store.get(folderId) : null;
    label.textContent = ''; // 머리줄엔 탭 이름만
    ta.hidden = !f; empty.hidden = !!f;
    if (!f) { ta.value = ''; return; }
    const m = store.noteOf(f.id);
    const t = m ? splitNote(await store.getText(m.id))[part] : '';
    if (!pending && ta.value !== t) ta.value = t;
  }
  ta.addEventListener('input', () => { pending = true; sync.typed(); clearTimeout(timer); timer = setTimeout(save, 700); });
  ta.addEventListener('blur', () => save());
  ta.addEventListener('keydown', e => { if (isRepeatChar(e)) { e.preventDefault(); ta.setRangeText(e.key, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); } });
  // 다른 곳(다른 기기, 가운데 폴더 메모, 옆 탭)에서 바뀌면 다시 읽음. 고치는 중이면 건너뜀
  const refresh = () => { if (!pending && !(ta.hasFocus ?? document.activeElement === ta)) load(); };
  return { load, save, refresh };
}
// 탭의 입력칸을 그림도 보이는 작은 편집기로 바꿔 끼움
const miniFor = (textarea, label) => { const m = noteMiniEditor(label); textarea.replaceWith(m.dom); m.dom.id = textarea.id; return m; };
const notePanels = [
  notePanel({ ta: miniFor($('#syn-text'), '시놉시스'), label: $('#syn-folder'), empty: $('#syn-empty'), part: 'syn' }),
  notePanel({ ta: miniFor($('#trt-text'), '트리트먼트'), label: $('#trt-folder'), empty: $('#trt-empty'), part: 'trt' }),
];
const allNotePanels = () => [...notePanels, ...notePanelReg.values()];
const synopsis = {
  load: () => { talk?.onSelect(); return Promise.all(allNotePanels().map(x => x.load())); }, // Talk도 작품이 바뀌면 다시
  refresh: () => allNotePanels().forEach(x => x.refresh()),
  save: () => Promise.all(allNotePanels().map(x => x.save())),
};

/* ───────────── AI 지침: 모든 AI 대화에 항상 맨 앞에 함께 보내는 공통 지침 (드라이브 'AI 지침.md') ───────────── */
const DEFAULT_GUIDE = `# 퇴고 지침

- 한 번 지적한 사항은 반복해서 지적하지 않는다.
- 사용자가 지적을 반영하지 않고 다음 원고에도 남겨둔 부분은 사용자의 선택으로 받아들인다. 재차 수정하거나 설득하려 하지 않는다.
- 사용자가 해당 사항을 다시 검토해 달라고 명시적으로 요청한 경우에만 다시 다룬다.

## 원고 수정 절차

사용자가 퇴고를 지시하면 다음 절차를 반드시 따른다.

1. 지정한 원고와 수정 범위를 확인하고, 처음에 원고 본문 전체를 한 번 끝까지 읽어 맞춤법·띄어쓰기 오류를 확인한다.
2. 수정에 들어가기 전에 GPT 채팅창에 변경할 목록을 기존 문자열 → 수정 문자열의 1:1 대응으로 전부 기재한다.
3. Replace(찾기·바꾸기) 기능만 사용해 채팅창에 기재한 목록에 있는 항목만 수정한다. 목록 밖의 오류를 추가로 발견하면 먼저 채팅창에 추가 목록을 기재한 뒤 Replace로 수정한다.
4. 원고 본문에 직접 입력하거나 붙여넣거나 전체를 덮어쓰지 않는다. 파일을 직접 수정하는 방식으로 우회하지 않는다.
5. 이미 반영된 항목은 건너뛰고, 허용되는 표기는 임의로 바꾸지 않는다.
6. 치환 후 전체 본문을 작업 직전 본문 및 지정한 치환 목록과 대조해, 지정한 변경 외에는 달라진 것이 없는지 확인한다.
7. 프로젝트나 파일을 임의로 닫거나 재시작하지 않는다. 저장 명령을 보냈다는 사실만으로 저장 완료를 단정하지 않는다.
8. Replace로 처리할 수 없으면 다른 방식으로 우회하지 않고 멈춰서 사용자에게 알린다.

- 내용·표현·문장부호·문단·서식은 사용자가 별도로 지시하지 않는 한 건드리지 않는다.
- 맞춤법·띄어쓰기만 요청받았다면 해당 범위만 수정한다.
- 외래어 표기법 교정은 하지 않는다. 예: ‘스폰지 → 스펀지’, ‘자켓 → 재킷’은 수정 목록에 넣거나 변경하지 않고 원문 표기를 유지한다. 사용자가 외래어 표기 교정을 별도로 명시한 경우에만 진행한다.
`;
const isGuide = n => !!n && n.note && n.parentId == null;
async function openGuide() {
  await flushAll();
  let g = store.noteOf(null);
  if (!g) { g = await store.createNote(null); await store.setText(g.id, DEFAULT_GUIDE); sync.soon(); }
  select(g.id);
}

/* ───────────── AI 도구: 원고 목록·읽기·찾기 ─────────────
   AI가 필요한 문서만 골라 읽게 함 (전체를 매번 보내지 않아 빠르고 쌈). 모두 이 기기 안에서 실행됨 */
function aiOutline(rootId, max = 1500) {
  const lines = []; let more = 0;
  const walk = (pid, depth) => {
    for (const c of store.children(pid)) {
      if (c.id === TRASH) continue;
      if (lines.length >= max) { more++; continue; }
      const kind = c.type === 'doc' ? '문서' : c.icon === 'book' ? '책' : '폴더';
      const size = c.type === 'doc' ? `${fmt(c.chars || 0)}자` : `${fmt(store.folderChars(c.id))}자${store.noteOf(c.id) ? ', 메모 있음' : ''}`;
      lines.push(`${'  '.repeat(depth)}[${kind}] ${c.title} (${size}, id ${c.id})`);
      if (c.type === 'folder') walk(c.id, depth + 1);
    }
  };
  walk(rootId, 0);
  if (more) lines.push(`…외 ${fmt(more)}개 (list_documents에 folder_id를 주면 그 아래만 볼 수 있음)`);
  return lines.join('\n') || '(비어 있음)';
}
const findNode = ({ id, title }) => {
  if (id && store.get(id) && !store.get(id).deleted) return store.get(id);
  if (!title) return null;
  const all = store.all().filter(n => !n.deleted && !isHidden(n) && n.id !== TRASH); // AI 도구: 숨은 노드(메모·Talk)는 빼고
  const t = title.trim();
  return all.find(n => n.title === t) || all.find(n => n.title.replace(/\s+/g, '') === t.replace(/\s+/g, '')) || all.find(n => n.title.includes(t)) || null;
};
const CHUNK = 40000;
const aiTools = {
  defs: [
    { name: 'list_documents', description: '원고의 책·폴더·문서 구조를 봅니다. 각 항목의 제목, 글자 수, id가 나옵니다.',
      input_schema: { type: 'object', properties: { folder_id: { type: 'string', description: '이 폴더 아래만 보기 (생략하면 전체)' } } } },
    { name: 'read_document', description: '문서 본문을 읽습니다. 폴더나 책의 id를 주면 그 폴더의 메모(작가가 적은 설정·지침)를 읽습니다. 긴 문서는 4만 자씩 나눠 주며 offset으로 이어 읽습니다.',
      input_schema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string', description: 'id를 모를 때 제목' }, offset: { type: 'integer', description: '이어 읽을 위치(글자)' } } } },
    { name: 'view_image', description: '폴더 메모에 붙은 이미지를 봅니다. 메모 안에 [이미지: 이름 #img_…] 줄로 표시돼 있어요. id에 img_…를 넣으세요.',
      input_schema: { type: 'object', properties: { id: { type: 'string', description: 'img_로 시작하는 이미지 id' } }, required: ['id'] } },
    { name: 'search', description: '원고 전체에서 단어나 문장을 찾아, 어느 문서 어디에 있는지 앞뒤 문맥과 함께 보여줍니다. 인물 첫 등장, 설정 확인, 표현 반복 확인에 씁니다.',
      input_schema: { type: 'object', properties: { query: { type: 'string' }, folder_id: { type: 'string', description: '이 폴더 아래에서만 찾기 (생략하면 전체)' } }, required: ['query'] } },
  ],
  label(name, input) {
    if (name === 'list_documents') return '원고 목록 보는 중…';
    if (name === 'view_image') return '이미지 보는 중…';
    if (name === 'search') return `‘${input.query || ''}’ 찾는 중…`;
    const n = findNode(input || {}); return `‘${n?.title || input?.title || '문서'}’ 읽는 중…`;
  },
  async run(name, input = {}) {
    await flushAll();
    if (name === 'list_documents') return aiOutline(input.folder_id && store.get(input.folder_id) ? input.folder_id : null);
    if (name === 'view_image') {
      const id = String(input.id || '').replace(/^#/, '');
      try { const d = await images.forAI(id); return [{ type: 'text', text: `이미지 "${d.name}"` }, { type: 'image', source: { type: 'base64', media_type: d.media_type, data: d.data } }]; }
      catch (e) { return `그 이미지를 열지 못했어요: ${e.message}`; }
    }
    if (name === 'read_document') {
      const n = findNode(input);
      if (!n) return '그 문서를 찾지 못했어요. list_documents로 id를 확인하세요.';
      if (n.type === 'folder') {
        const m = store.noteOf(n.id); const memo = m ? await store.getText(m.id) : '';
        return `[${n.icon === 'book' ? '책' : '폴더'}] ${n.title} 의 메모:\n${memo.trim() || '(메모 없음)'}\n\n안의 항목:\n${aiOutline(n.id, 300)}`;
      }
      const text = await store.getText(n.id); const off = Math.max(0, input.offset || 0);
      const part = text.slice(off, off + CHUNK);
      const rest = text.length - (off + part.length);
      return `[문서] ${n.title} (전체 ${fmt(text.length)}자, ${fmt(off)}자부터)\n${part}` + (rest > 0 ? `\n\n…(남은 ${fmt(rest)}자: offset=${off + part.length}로 이어 읽기)` : '');
    }
    if (name === 'search') {
      const q = String(input.query || '').trim(); if (!q) return '찾을 말이 비어 있어요.';
      const docs = store.descendantsDocs(input.folder_id && store.get(input.folder_id) ? input.folder_id : null);
      const hits = []; let total = 0; const lq = q.toLowerCase();
      for (const d of docs) {
        const t = await store.getText(d.id); const lt = t.toLowerCase(); let i = lt.indexOf(lq);
        while (i >= 0) {
          total++;
          if (hits.length < 40) hits.push(`- ${d.title} (id ${d.id}, ${fmt(i)}자 위치): …${t.slice(Math.max(0, i - 60), i + q.length + 60).replace(/\n+/g, ' ')}…`);
          i = lt.indexOf(lq, i + q.length);
        }
      }
      return total ? `‘${q}’ ${fmt(total)}곳${total > hits.length ? ` (앞의 ${hits.length}곳만 표시)` : ''}:\n${hits.join('\n')}` : `‘${q}’ 없음`;
    }
    return '모르는 도구예요.';
  },
};

/* ───────────── 로그인 유지 ─────────────
   구글 토큰은 1시간짜리라, 앱을 열 때·앱으로 돌아올 때 만료됐으면 화면 없이 바로 다시 받아 옴(prompt=none).
   구글 계정에 로그인돼 있으면 사용자 눈에는 잠깐 새로 고쳐지는 정도로만 보임. 쓰던 문서·위치는 그대로 돌려놓음. */
const clientId = () => localStorage.getItem('writer.clientId') || DEFAULT_CLIENT_ID;
const wasConnected = () => !!localStorage.getItem('writer.user');
async function silentRelogin() {
  if (!navigator.onLine || !wasConnected() || drive.hasValidToken()) return false;
  const last = Number(sessionStorage.getItem('writer.silentAt') || 0);
  if (Date.now() - last < 120_000) return false; // 방금 실패했으면 반복하지 않음
  sessionStorage.setItem('writer.silentAt', String(Date.now()));
  const seg = ui.segs[0];
  try {
    sessionStorage.setItem('writer.resume', JSON.stringify({ id: ui.selected, scroll: $('#editor-wrap').scrollTop,
      cursor: seg?.loaded ? seg.getCursor() : null }));
  } catch {}
  await flushAll();
  drive.connect(clientId(), { silent: true });
  return true;
}
window.addEventListener('writer-chats-changed', () => sync.soon()); // AI 대화가 바뀌면 다른 기기와 공유
let lastInput = Date.now();
['keydown', 'pointerdown'].forEach(t => document.addEventListener(t, () => (lastInput = Date.now()), true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !drive.hasValidToken()) silentRelogin(); });
// 오래 켜 두고 쓰는 중에 만료되면: 20초 이상 손을 안 댔을 때만 조용히 다시 받음
setInterval(() => {
  if (document.visibilityState !== 'visible' || drive.hasValidToken() || $('#modal').open) return;
  if (Date.now() - lastInput < 20_000 || ui.segs.some(s => s.isComposing?.())) return;
  silentRelogin();
}, 30_000);

/* ───────────── 설정 ───────────── */
// 설정 제목 옆 동기화 상태 글자 ('동기화됨 오후 11:41'), ver와 같은 크기
function syncLabel() {
  const s = sync.status();
  return el('span', { class: 'sync-label ' + s.state, text: LABEL[s.state] + (s.state === 'synced' && s.detail ? ' ' + s.detail : '') });
}
const isTouchDevice = () => /iPhone|iPad|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
// 설정 공용 조각
const ICON_GUIDE = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 2.5h6l3 3v10H5z"/><path d="M11 2.5v3h3M7.5 9h4M7.5 11.5h4"/></svg>';
// 연결할 수 있는 서비스. 항목이 바뀌면 여기만 고침
const CONNECTIONS = [
  { key: 'writer.apiKey', name: 'Anthropic', use: 'AI 대화', what: 'API 키', placeholder: 'sk-ant-…', shared: true,
    why: '오른쪽 AI 탭에서 Claude와 대화할 때 써요. console.anthropic.com → API Keys에서 만든 키(sk-ant-…)를 붙여 넣으세요. 쓴 만큼 Anthropic 계정으로 요금이 나가요.',
    badMsg: '키가 맞지 않아요. 복사할 때 빠진 글자가 없는지 확인해 주세요.',
    async verify(v) {
      const r = await fetch('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': v, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } });
      return r.ok ? true : r.status === 401 || r.status === 403 ? false : null;
    },
    onSave: () => chat?.render() },
  { key: 'writer.ghToken', name: 'GitHub', use: '배포 알림', what: '토큰', placeholder: 'github_pat_…', shared: true,
    why: '새 버전이 올라가는 중인지 확인해서 아래 바에 ‘Update v…’를 띄울 때 써요. 이 앱 저장소의 Actions를 읽기만 하는 토큰이면 돼요. 없어도 앱은 그대로 쓸 수 있어요.',
    badMsg: '토큰이 맞지 않거나 만료됐어요. GitHub에서 새로 만들어 붙여 넣어 주세요.',
    async verify(v) {
      if (!repo) return null;
      const r = await fetch(`https://api.github.com/repos/${repo}`, { headers: { Authorization: `Bearer ${v}` }, cache: 'no-store' });
      return r.ok ? true : r.status === 401 ? false : null;
    },
    onSave: () => { deployEtag = null; deployTokenBad = false; } },
  { key: 'writer.clientId', name: '구글 로그인', use: '드라이브 동기화', what: 'OAuth 클라이언트 ID', placeholder: '…apps.googleusercontent.com', shared: false, fixed: true, // 앱에 기본 ID가 있어 끊기 없음
    why: '구글 드라이브에 로그인해서 원고를 저장하고 기기끼리 맞출 때 써요. 앱에 기본 ID가 들어 있어서 보통은 건드릴 필요가 없고, 직접 만든 OAuth 클라이언트 ID(…apps.googleusercontent.com)를 쓸 때만 바꿔요.',
    badMsg: '클라이언트 ID 모양이 아니에요. 끝이 .apps.googleusercontent.com 인지 확인해 주세요.',
    async verify(v) { return /\.apps\.googleusercontent\.com$/.test(v); } },
];
function setConn(sv, v) {
  if (v) { localStorage.setItem(sv.key, v); localStorage.removeItem('writer.cleared.' + sv.key); }
  else { localStorage.removeItem(sv.key); if (sv.shared) localStorage.setItem('writer.cleared.' + sv.key, '1'); }
  if (sv.shared) { localStorage.setItem('writer.settingsPending', '1'); sync.soon(100); }
  sv.onSave?.(v);
}
const ICON_CHEV = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4.5 11.5 9 7 13.5"/></svg>';
// 밖으로 나가는 링크 (회색 선 아이콘)
const ICON_EXT = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5H5.5A1.5 1.5 0 0 0 4 6.5v8A1.5 1.5 0 0 0 5.5 16h8a1.5 1.5 0 0 0 1.5-1.5V12M11 4h5v5M16 4l-7 7"/></svg>';
const openExt = url => window.open(url, '_blank', 'noopener');
const ICON_SAVE = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2.5v9M5.5 8 9 11.5 12.5 8M3 13v1.5c0 .6.4 1 1 1h10c.6 0 1-.4 1-1V13"/></svg>';
const ICON_OPEN = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11.5v-9M5.5 6 9 2.5 12.5 6M3 13v1.5c0 .6.4 1 1 1h10c.6 0 1-.4 1-1V13"/></svg>';
const ICON_SET_VIEW = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3.5" width="15" height="11" rx="2"/><path d="M7 17.5h6M10 14.5v3"/></svg>';
const ICON_SET_AI = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.8l1.6 4.1 4.1 1.6-4.1 1.6L10 14.2l-1.6-4.1-4.1-1.6 4.1-1.6zM15.5 13.5l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z"/></svg>';
const ICON_SET_BACKUP = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3.5" width="15" height="4" rx="1.2"/><path d="M4 7.5v7.3c0 .9.7 1.7 1.7 1.7h8.6c.9 0 1.7-.8 1.7-1.7V7.5M8 11h4"/></svg>';
const ICON_SET_KEY = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="12.5" r="3.5"/><path d="m9.5 10 6.5-6.5M13.5 6l2 2M12 7.5l1.5 1.5"/></svg>';
function actRow(label, icon, run) {
  const b = el('button', { type: 'button', class: 'act' }, el('span', { text: label }));
  b.append(svgEl(icon, 'act-ico')); b.onclick = run;
  return b;
}
function segButtons(opts, cur, onPick) {
  const box = el('div', { class: 'seg-btns', role: 'radiogroup' });
  box.append(...opts.map(([v, label]) => el('button', { type: 'button', role: 'radio', class: v === cur ? 'on' : '', 'aria-checked': String(v === cur), text: label, onclick: e => {
    box.querySelectorAll('button').forEach(b => { b.classList.toggle('on', b === e.currentTarget); b.setAttribute('aria-checked', String(b === e.currentTarget)); });
    onPick(v);
  } })));
  return box;
}
// 업데이트: 새 버전은 저절로 바뀌지 않고, 여기서 '업데이트 설치'를 눌러야 적용됨
const ICON_REFRESH = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 9a5.5 5.5 0 1 1-1.6-3.9M14.5 3v3.5H11"/></svg>';
function updateGroup() {
  const desc = el('p', { class: 'set-desc', text: '확인하는 중…' });
  const b = actRow('업데이트 확인', ICON_REFRESH, () => (waiting ? install() : check()));
  const label = b.querySelector('span');
  let waiting = null, busy = false;
  const remoteVer = () => fetch('version.json?_=' + Date.now(), { cache: 'no-store' }).then(r => r.json()).then(j => j.version).catch(() => '');
  const installed = reg => reg.waiting ? Promise.resolve(reg.waiting) : new Promise(ok => {
    const sw = reg.installing; if (!sw) return ok(null);
    const t = setTimeout(() => ok(null), 30000);
    sw.addEventListener('statechange', () => { if (sw.state === 'installed') { clearTimeout(t); ok(reg.waiting || sw); } else if (sw.state === 'redundant') { clearTimeout(t); ok(null); } });
  });
  async function check() {
    if (busy) return; busy = true; desc.textContent = '확인하는 중…';
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg && !reg.waiting) await reg.update().catch(() => {});
      waiting = reg ? await installed(reg) : null;
      const v = waiting ? await remoteVer() : '';
      if (waiting) { label.textContent = '업데이트 설치'; desc.textContent = `새 버전${v ? ` (ver.${v})` : ''}이 있어요. ‘업데이트 설치’를 누르면 설치하고 다시 열어요.`; }
      else { label.textContent = '업데이트 확인'; desc.textContent = `최신 버전입니다 (ver.${APP_VERSION})`; }
    } catch { desc.textContent = '확인하지 못했어요. 인터넷 연결을 확인해 주세요.'; }
    finally { busy = false; }
  }
  async function install() {
    desc.textContent = '설치하는 중…';
    await flushAll();
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    waiting.postMessage('skip');
  }
  check();
  return el('div', { class: 'set-group' }, el('h4', { text: '업데이트' }), el('div', { class: 'set-card' }, b), desc);
}
async function openSettings() {
  const size = el('input', { type: 'range', min: '14', max: '28', value: localStorage.getItem('writer.fontSize') || '18' });
  const widthRange = el('input', { type: 'range', min: String(MEASURE_MIN), max: String(MEASURE_MAX), step: '10', value: String(measure()) });
  const val = t => el('span', { class: 'val', text: t });
  const widthVal = val(`${measure()}px`), sizeVal = val(`${size.value}px`);
  widthRange.oninput = () => { setMeasure(Number(widthRange.value)); widthVal.textContent = `${widthRange.value}px`; };
  size.oninput = () => { applyPrefs({ fontSize: size.value }); sizeVal.textContent = `${size.value}px`; };
  // 선택 상자 대신 눌러 고르는 묶음 (아이폰·아이패드 사파리는 한 화면에 선택 상자가 여럿이면 값이 안 바뀌는 버그가 있음)
  const lh = segButtons(['1.6', '1.85', '2.1', '2.4'].map(v => [v, v]), localStorage.getItem('writer.lineHeight') || '1.85', v => applyPrefs({ lineHeight: v }));
  const dim = segButtons([['0', '기본'], ['1', '흐리게']], localStorage.getItem('writer.textDim') || '0', v => { localStorage.setItem('writer.textDim', v); applyPrefs(); });
  const tw = segButtons([['on', '켜기'], ['off', '끄기']], localStorage.getItem('writer.typewriter') || 'off', v => {
    localStorage.setItem('writer.typewriter', v); applyPrefs();
    const sv = ui.segs[0]?.view; if (v === 'on' && sv) sv.dispatch({ effects: EditorView.scrollIntoView(sv.state.selection.main.head, { y: 'center' }) });
  });
  const blink = segButtons([['on', '켜기'], ['off', '끄기']], localStorage.getItem('writer.cursorBlink') || 'on', v => { localStorage.setItem('writer.cursorBlink', v); openEditor(); });
  const idle = segButtons([['1000', '1초'], ['2000', '2초'], ['3000', '3초'], ['5000', '5초']], localStorage.getItem('writer.syncIdle') || '2000',
    v => localStorage.setItem('writer.syncIdle', v));
  const model = segButtons(MODELS.map(([v, label]) => [v, label.replace(/\s*\(.*\)$/, '')]), chatPrefs.model(), v => chatPrefs.setModel(v));
  // 입력칸: 치는 동안 기기에 바로 저장, 커서를 떼는 순간 드라이브에도 올림
  const field = (key, { type = 'text', placeholder = '', shared = false, onSave } = {}) => {
    const i = el('input', { type, value: localStorage.getItem(key) || '', placeholder, autocomplete: 'off', spellcheck: 'false' });
    i.oninput = () => {
      const v = i.value.trim();
      if (v) { localStorage.setItem(key, v); localStorage.removeItem('writer.cleared.' + key); }
      else { localStorage.removeItem(key); if (shared) localStorage.setItem('writer.cleared.' + key, '1'); }
      if (shared) localStorage.setItem('writer.settingsPending', '1');
      onSave?.(v);
    };
    i.onblur = () => { if (shared) sync.soon(100); };
    return i;
  };
  const devName = field('writer.deviceName', { placeholder: 'iPad Pro' });
  devName.value = deviceName();
  const row = (label, ctl, extra) => el(ctl.tagName === 'INPUT' ? 'label' : 'div', { class: 'row-set' + (ctl.classList.contains('seg-btns') ? ' stack' : '') }, el('span', { class: 'lbl' }, label, extra || null), ctl);
  const connected = drive.hasValidToken();
  // 기능별로 묶음. 넓은 화면(갤럭시 폴드7 펼친 화면 이상, 840px~)은 왼쪽 목록 + 오른쪽 세부 항목,
  // 그보다 좁으면 목록만 보이고 누르면 세부 화면으로 (‹로 돌아옴). 아이콘은 모두 같은 회색 선 아이콘
  let u = null; try { u = JSON.parse(localStorage.getItem('writer.user')); } catch {}
  const s0 = sync.status();
  const acctName = connected && u ? (u.displayName || u.emailAddress || '구글 계정') : '기기에만 저장 중';
  const group = (title, ...rows) => el('div', { class: 'set-group' }, title ? el('h4', { text: title }) : null, el('div', { class: 'set-card' }, ...rows.filter(Boolean)));
  const cats = [
    { id: 'account', title: '계정·동기화', sub: [LABEL[s0.state], deviceName()].filter(Boolean).join(' · '), build: done => [
      connected ? null : group('구글 드라이브', actRow('구글 드라이브 연결', ICON_CHEV, () => { done(); connectDrive(false); })),
      group('이 기기', row('이 기기 이름', devName), row('동기화 대기', idle), el('p', { class: 'set-desc', text: '타이핑이 멈추고 얼마 후에 저장할지 정해요.' })),
      updateGroup(),
    ] },
    { id: 'view', title: '화면', sub: '테마 · 글자 · 본문 폭 · 앱 아이콘', icon: ICON_SET_VIEW, build: () => [
      group('테마', themeButtons()),
      group('글자', row('글자 크기', size, sizeVal), row('줄 간격', lh), row('글자 밝기', dim)),
      group('편집', row('본문 폭', widthRange, widthVal), row('커서 깜빡임', blink), row('타자기 스크롤', tw), el('p', { class: 'set-desc', text: '쓰고 있는 줄을 늘 화면 가운데에 둬요.' })),
      group('앱 아이콘', iconPicker()),
    ] },
    { id: 'ai', title: 'AI', sub: chatPrefs.key() ? '모델 · 사용량 · AI 지침' : '모델 · AI 지침', icon: ICON_SET_AI, build: done => [
      group('모델', model),
      // 연결된 AI가 Claude(Anthropic API 키)면: Claude Console의 사용량·비용·한도 페이지로 바로 (로그인된 브라우저에서 열림)
      chatPrefs.key() ? group('Claude 사용량',
        actRow('API 사용량', ICON_EXT, () => openExt('https://platform.claude.com/usage')),
        actRow('비용', ICON_EXT, () => openExt('https://platform.claude.com/cost')),
        actRow('한도 (Rate limits)', ICON_EXT, () => openExt('https://platform.claude.com/usage/limits')),
        el('p', { class: 'set-desc', text: 'Claude Console이 브라우저에서 열려요. 로그인돼 있으면 바로 보여요.' })) : null,
      group('지침', actRow('AI 지침', ICON_CHEV, () => { done(); openGuide(); })),
    ] },
    { id: 'backup', title: '백업', sub: '저장 · 복원' + (isTouchDevice() ? '' : ' · Scrivener'), icon: ICON_SET_BACKUP, build: done => [
      // 한 줄씩: 이름 왼쪽, 오른쪽엔 회색 선 아이콘(내려받기 / 올리기). 색 있는 버튼 없음
      group('백업 파일',
        actRow('백업 파일 저장', ICON_SAVE, async () => { await flushAll(); download(`글쓰기 백업 ${today()}.json`, JSON.stringify(await store.exportBackup()), 'application/json'); }),
        actRow('백업 파일 복원', ICON_OPEN, () => { done(); $('#file-import').click(); })),
      // 맥에서만: .scriv 폴더를 그대로 고름 (아이패드·아이폰에서는 줄 자체가 없음)
      isTouchDevice() ? null : group('가져오기', actRow('Scrivener 가져오기', ICON_OPEN, () => { done(); $('#scriv-dir').click(); })),
    ] },
    // 키와 토큰: 드라이브 '앱 설정.json'으로 자동으로 들어오니 평소엔 들어갈 일이 거의 없음
    { id: 'keys', title: '연결', sub: 'Anthropic · GitHub · 구글', icon: ICON_SET_KEY, warn: deployTokenBad, build: () => [connections()] },
  ];
  // 연결: 키 값은 어디에도 안 보이고 상태만. 줄을 누르면 작은 창에서 붙여 넣기·끊기. 아직 안 쓰는 서비스는 + 에서
  function connections() {
    const box = el('div', { class: 'set-group' });
    const state = {}; // key → true(확인됨) | false(맞지 않음) | null(확인 못 함) | 'checking'
    const check = async sv => {
      const v = localStorage.getItem(sv.key); if (!v) return;
      state[sv.key] = 'checking'; draw();
      let ok = null; try { ok = await sv.verify(v); } catch { ok = null; }
      state[sv.key] = ok; draw();
    };
    function draw() {
      const on = CONNECTIONS.filter(sv => localStorage.getItem(sv.key));
      const off = CONNECTIONS.filter(sv => !localStorage.getItem(sv.key));
      const plus = off.length ? el('button', { type: 'button', class: 'icon set-plus', title: '연결 추가', 'aria-label': '연결 추가' }, svgEl('<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M9 4v10M4 9h10"/></svg>')) : null;
      if (plus) plus.onclick = e => { e.preventDefault(); openMenu(plus, off.map(sv => ({ label: `${sv.name} · ${sv.use}`, run: () => sheet(sv) }))); };
      const rowFor = sv => {
        const st = state[sv.key];
        const bad = st === false || (sv.key === 'writer.ghToken' && deployTokenBad);
        const b = el('button', { type: 'button', class: 'set-conn' },
          el('span', { class: 'set-txt' }, el('span', { class: 'set-conn-name', text: sv.name }), el('span', { class: 'set-sub', text: sv.use })),
          el('span', { class: 'set-conn-st' + (bad ? ' todo' : ''), text: st === 'checking' ? '확인 중' : bad ? '연결하기' : '연결됨' }),
          svgEl(ICON_CHEV, 'set-chev'));
        b.onclick = e => { e.preventDefault(); sheet(sv); };
        return b;
      };
      box.replaceChildren(
        el('div', { class: 'set-group-head' }, el('h4', { text: '연결된 서비스' }), plus),
        on.length ? el('div', { class: 'set-card' }, ...on.map(rowFor)) : el('p', { class: 'set-note', text: '아직 연결한 서비스가 없어요. + 를 눌러 추가하세요.' }),
        el('p', { class: 'set-note', text: 'Anthropic·GitHub 연결은 드라이브를 통해 모든 기기에 자동으로 공유돼요.' }));
    }
    // 연결 창: 왜 필요한지 설명 + 붙여 넣기. 바깥을 누르면 닫힘
    function sheet(sv) {
      const has = !!localStorage.getItem(sv.key);
      const inp = el('input', { type: 'password', placeholder: sv.placeholder, autocomplete: 'off', spellcheck: 'false', 'aria-label': `${sv.name} ${sv.what}` });
      const msg = el('p', { class: 'set-sheet-msg', hidden: '' });
      const wrap = el('div', { class: 'set-sheet-wrap' });
      const close = () => { wrap.classList.add('out'); setTimeout(() => wrap.remove(), 180); };
      const save = async () => {
        const v = inp.value.trim(); if (!v) { inp.focus(); return; }
        msg.hidden = false; msg.className = 'set-sheet-msg'; msg.textContent = '확인 중…';
        let ok = null; try { ok = await sv.verify(v); } catch { ok = null; }
        if (ok === false) { msg.className = 'set-sheet-msg bad'; msg.textContent = sv.badMsg; return; }
        setConn(sv, v); state[sv.key] = ok; close(); draw();
      };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
      const card = el('div', { class: 'set-sheet', role: 'dialog', 'aria-label': `${sv.name} 연결` },
        el('h3', { text: `${sv.name} 연결` }),
        el('p', { class: 'set-sheet-why', text: sv.why }),
        inp, msg,
        el('div', { class: 'set-card' },
          actRow(has ? '새 키로 바꾸기' : '연결하기', ICON_CHEV, save),
          has && !sv.fixed ? actRow('연결 끊기', ICON_CHEV, () => { setConn(sv, ''); delete state[sv.key]; close(); draw(); }) : null));
      wrap.append(card);
      wrap.addEventListener('pointerdown', e => { if (e.target === wrap) close(); });
      $('#modal-form').append(wrap); // 설정 창 안에서 입력칸 모양을 같이 씀 (엔터는 위에서 막아 창이 닫히지 않음)
      setTimeout(() => inp.focus(), 60);
    }
    draw();
    CONNECTIONS.forEach(check);
    return box;
  }
  const wideMq = matchMedia('(min-width: 840px)');
  let cur = wideMq.matches ? 'view' : null, root = null, doneFn = null, built = {};
  // 세부 내용은 한 번만 만들어 둠 (입력 중인 값·슬라이더가 화면 전환에도 그대로)
  const detail = c => built[c.id] ||= c.build(doneFn).filter(Boolean);
  const catBtn = c => {
    const ico = c.id === 'account'
      ? el('span', { class: 'avatar set-avatar', text: connected && u ? (u.photoLink ? '' : (u.displayName || '?').slice(0, 1)) : '☁︎' })
      : el('span', { class: 'set-ico' }, svgEl(c.icon));
    if (c.id === 'account' && connected && u?.photoLink) ico.style.backgroundImage = `url("${u.photoLink.replace(/"/g, '')}")`;
    const b = el('button', { type: 'button', class: 'set-cat' + (c.id === cur ? ' on' : '') + (c.id === 'account' ? ' acct' : ''), 'data-cat': c.id },
      ico, el('span', { class: 'set-txt' }, el('span', { class: 'set-name', text: c.id === 'account' ? acctName : c.title }), el('span', { class: 'set-sub', text: c.sub })),
      c.warn ? el('span', { class: 'warn-dot', title: 'GitHub 토큰이 맞지 않아요' }) : null,
      wideMq.matches ? null : svgEl(ICON_CHEV, 'set-chev'));
    b.onclick = () => { cur = c.id; render(); };
    return b;
  };
  const head = () => el('div', { class: 'modal-head set-head' }, el('h3', { text: '설정' }), el('span', { class: 'ver', text: `ver ${APP_VERSION}` }));
  function render() {
    const wide = wideMq.matches;
    root.classList.toggle('wide', wide);
    const list = () => el('div', { class: 'set-list' }, head(),
      el('div', { class: 'set-card set-cats' }, catBtn(cats[0])),
      el('div', { class: 'set-card set-cats' }, ...cats.slice(1).map(catBtn)));
    const c = cats.find(x => x.id === cur);
    const pane = () => el('div', { class: 'set-detail' },
      el('div', { class: 'set-detail-head' },
        wide ? null : el('button', { type: 'button', class: 'icon set-back', 'aria-label': '설정 목록으로', onclick: () => { cur = null; render(); } }, svgEl('<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5 6.5 10l5.5 5.5"/></svg>')),
        el('h3', { text: c.title })),
      ...detail(c));
    root.replaceChildren(...(wide ? [list(), pane()] : c ? [pane()] : [list()]));
  }
  const onMq = () => { if (wideMq.matches && !cur) cur = 'view'; render(); };
  wideMq.addEventListener('change', onMq);
  await modal(done => { $('#modal').classList.add('settings'); doneFn = done; root = el('div', { class: 'set-root' }); render(); return [root]; });
  wideMq.removeEventListener('change', onMq);
}
$('#btn-settings').onclick = openSettings;
$('#account').onclick = async () => {
  const s = sync.status();
  if (!drive.hasValidToken()) return connectDrive(s.state === 'auth');
  if (s.state === 'error') { const ok = await confirmBox('동기화 오류', s.detail + '\n\n원고는 기기에 안전하게 저장되어 있어요.', '다시 시도'); if (ok) { await flushAll(); sync.run(); } return; }
  openSettings();
};
$('#btn-settings2').onclick = openSettings;

/* ───────────── 계정 표시 ───────────── */
function renderAccount() {
  let u = null;
  try { u = JSON.parse(localStorage.getItem('writer.user')); } catch {}
  const av = $('#acc-avatar');
  if (u && localStorage.getItem('writer.clientId') && drive.isConnected()) {
    $('#acc-name').textContent = u.displayName || u.emailAddress || '구글 계정';
    $('#acc-mail').textContent = '';
    av.textContent = u.photoLink ? '' : (u.displayName || '?').slice(0, 1);
    av.style.backgroundImage = u.photoLink ? `url("${u.photoLink.replace(/"/g, '')}")` : '';
  } else {
    $('#acc-name').textContent = localStorage.getItem('writer.clientId') ? '드라이브 연결하기' : '기기에만 저장 중';
    $('#acc-mail').textContent = '';
    av.textContent = '☁︎'; av.style.backgroundImage = '';
  }
}
async function refreshAccount() {
  if (!drive.hasValidToken()) { renderAccount(); return; }
  try { localStorage.setItem('writer.user', JSON.stringify(await drive.me())); } catch {}
  renderAccount();
}

$('#file-import').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const top = await store.importBackup(JSON.parse(await file.text()));
    toggle(top.id, true); select(top.id); sync.soon();
  } catch (err) { confirmBox('가져오기 실패', String(err.message || err)); }
};

const THEMES = [['auto', '자동'], ['light', '밝게'], ['dark', '어둡게'], ['black', 'OLED 블랙']];
const THEME_COLOR = { light: '#fbfaf7', dark: '#1e1e1e', black: '#000000' };
/* ───────────── 앱 아이콘 ───────────── */
// 미리 만든 아이콘(색만 다름) + 사진에서 고르기. 고른 아이콘은 탭 아이콘·홈 화면 아이콘·설치 정보에 반영.
const ICON_PRESETS = [
  ['graphite', '#1e1e1e', '#e6e6e6', '#4ea1ff'],
  ['paper', '#f1efea', '#ffffff', '#8a8a8a'],
  ['black', '#000000', '#d8d8d8', '#d8d8d8'],
  ['ink', '#1f3a5f', '#f4f1ea', '#f2b84b'],
  ['forest', '#2f4a3a', '#efeadf', '#c9a86a'],
  ['rose', '#b4555d', '#fff6f2', '#b4555d'],
];
function drawPresetIcon([, bg, page, line], size = 180) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'); const s = size / 512;
  g.fillStyle = bg; g.fillRect(0, 0, size, size); // 홈 화면이 모서리를 알아서 둥글게 깎음
  g.fillStyle = page; g.beginPath(); g.roundRect(136 * s, 104 * s, 240 * s, 304 * s, 22 * s); g.fill();
  g.fillStyle = page === '#ffffff' ? '#c8c4bb' : bg; g.globalAlpha = page === '#ffffff' ? 1 : .55;
  [[164, 168], [212, 168], [260, 120]].forEach(([y, w]) => { g.beginPath(); g.roundRect(172 * s, y * s, w * s, 16 * s, 8 * s); g.fill(); });
  g.globalAlpha = 1; g.fillStyle = line; g.beginPath(); g.roundRect(172 * s, 308 * s, 150 * s, 16 * s, 8 * s); g.fill();
  return c.toDataURL('image/png');
}
function currentIcon(size = 180) {
  const custom = localStorage.getItem('writer.iconCustom');
  if (custom) return custom; // 사용자가 넣은 아이콘이 기본
  return drawPresetIcon(ICON_PRESETS.find(p => p[0] === id) || ICON_PRESETS[0], size);
}
// 아이콘을 바꾸면 드라이브에도 올림 (기본 아이콘도 '기본으로 되돌림'을 다른 기기에 알리려고 올림)
function iconChanged() {
  applyIcon();
  localStorage.setItem('writer.iconPng', currentIcon(512));
  localStorage.setItem('writer.iconPending', '1');
  sync.soon(500);
}
let manifestUrl = null;
function applyIcon() {
  if (!localStorage.getItem('writer.iconCustom')) { document.querySelector('link[rel=apple-touch-icon]').href = 'icon-180.png'; document.querySelector('link[rel=icon]').href = 'icon.svg'; document.querySelector('link[rel=manifest]').href = 'manifest.webmanifest'; return; }
  const url = currentIcon();
  document.querySelector('link[rel=apple-touch-icon]').href = url;
  document.querySelector('link[rel=icon]').href = url;
  const m = { name: 'Writing something', short_name: 'Writing something', start_url: location.pathname.replace(/index\.html$/, ''),
    scope: location.pathname.replace(/index\.html$/, ''), display: 'standalone', background_color: '#1e1e1e', theme_color: '#1e1e1e',
    icons: [{ src: url, sizes: '180x180', type: 'image/png' }] };
  if (manifestUrl) URL.revokeObjectURL(manifestUrl);
  manifestUrl = URL.createObjectURL(new Blob([JSON.stringify(m)], { type: 'application/manifest+json' }));
  document.querySelector('link[rel=manifest]').href = manifestUrl;
}
// 앱 아이콘: 넣은 사진들 + 추가(+). 누르면 그 아이콘으로 바뀜. 고른 아이콘이 기본
const iconList = () => { try { const l = JSON.parse(localStorage.getItem('writer.iconList') || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
const saveIconList = l => { try { localStorage.setItem('writer.iconList', JSON.stringify(l.slice(0, 12))); } catch {} };
// 예전 버전에서 넣은 아이콘(하나)을 목록으로 옮김
(() => { const c = localStorage.getItem('writer.iconCustom'); const l = iconList(); if (c && !l.includes(c)) saveIconList([c, ...l]); })();
function iconPicker() {
  const cur = localStorage.getItem('writer.iconCustom');
  const box = el('div', { class: 'icon-grid' });
  for (const url of iconList()) {
    const b = el('button', { type: 'button', class: 'icon-opt' + (url === cur ? ' on' : ''), 'aria-label': '이 아이콘으로' }, el('img', { src: url, alt: '' }));
    b.onclick = () => {
      localStorage.setItem('writer.iconCustom', url); localStorage.setItem('writer.icon', 'custom');
      box.querySelectorAll('.icon-opt').forEach(x => x.classList.toggle('on', x === b)); iconChanged();
    };
    box.append(b);
  }
  const add = el('button', { type: 'button', class: 'icon-opt add', 'aria-label': '사진에서 아이콘 추가' });
  add.innerHTML = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M10 5v10M5 10h10"/></svg>';
  add.onclick = () => $('#icon-file').click();
  box.append(add);
  return box;
}
$('#icon-file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const img = new Image(); img.src = URL.createObjectURL(f); await img.decode().catch(() => {});
  const size = 180, c = document.createElement('canvas'); c.width = c.height = size;
  const m = Math.min(img.naturalWidth, img.naturalHeight);
  c.getContext('2d').drawImage(img, (img.naturalWidth - m) / 2, (img.naturalHeight - m) / 2, m, m, 0, 0, size, size);
  const url = c.toDataURL('image/png');
  localStorage.setItem('writer.iconCustom', url); localStorage.setItem('writer.icon', 'custom');
  saveIconList([...iconList().filter(x => x !== url), url]);
  URL.revokeObjectURL(img.src); iconChanged();
  if ($('#modal').open) { $('#modal').close(); openSettings(); }
};

function applyTheme(t) {
  t = t || localStorage.getItem('writer.theme') || 'auto';
  localStorage.setItem('writer.theme', t);
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  const eff = t === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : t;
  document.querySelector('meta[name=theme-color]').setAttribute('content', THEME_COLOR[eff]);
}
function themeButtons() {
  const cur = localStorage.getItem('writer.theme') || 'auto';
  const box = el('div', { class: 'seg-btns' });
  box.append(...THEMES.map(([v, label]) => el('button', { type: 'button', class: v === cur ? 'on' : '', text: label, onclick: () => {
    applyTheme(v); box.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.textContent === label));
  } })));
  return box;
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyTheme());

/* ───────────── 스크리브너 가져오기 ───────────── */
async function importScrivener(input) {
  let proj;
  try { proj = await readScrivener(input); }
  catch (err) { confirmBox('가져오기 실패', String(err.message || err)); return; }
  // 폴더·책마다 체크 상자. 위를 고르면 아래도 같이, 아래가 섞이면 위는 '일부'로 보임
  const folders = [];
  const prep = (nodes, parent, depth) => nodes.forEach(n => {
    if (n.type !== 'folder') return;
    n.checked = true; n.parent = parent; n.depth = depth;
    n.ownDocs = n.children.filter(c => c.type === 'doc').length;
    folders.push(n); prep(n.children, n, depth + 1);
  });
  prep(proj.tree, null, 0);
  const subs = n => n.children.filter(c => c.type === 'folder');
  const totalDocs = n => n.children.reduce((a, c) => a + (c.type === 'doc' ? 1 : totalDocs(c)), 0);
  const looseDocs = proj.tree.filter(n => n.type === 'doc');
  const boxes = new Map();
  const setDown = (n, v) => { n.checked = v; subs(n).forEach(c => setDown(c, v)); };
  const state = n => { const all = [n, ...subs(n).flatMap(function f(c) { return [c, ...subs(c).flatMap(f)]; })]; const on = all.filter(x => x.checked).length; return on === 0 ? 'none' : on === all.length ? 'all' : 'some'; };
  const count = el('span');
  const refresh = () => {
    for (const [n, cb] of boxes) { const st = state(n); cb.checked = st !== 'none'; cb.indeterminate = st === 'some'; }
    const docs = folders.reduce((a, n) => a + (n.checked ? n.ownDocs : 0), 0) + looseDocs.length;
    count.textContent = `문서 ${fmt(docs)}개 가져오기`;
    go.disabled = !docs;
  };
  const go = el('button', { type: 'submit', class: 'primary wide' }, count);
  const rows = folders.map(n => {
    const cb = el('input', { type: 'checkbox' }); boxes.set(n, cb);
    cb.onchange = () => { setDown(n, cb.checked || cb.indeterminate); refresh(); };
    const r = el('label', { class: 'pick-row' }, cb, nodeIcon({ type: 'folder', icon: n.icon, color: n.color }),
      el('span', { class: 'pick-name', text: n.title }), el('span', { class: 'pick-cnt', text: totalDocs(n) ? fmt(totalDocs(n)) : '' }));
    r.style.paddingLeft = (10 + n.depth * 18) + 'px';
    return r;
  });
  refresh();
  const ok = await modal(done => {
    go.onclick = e => { e.preventDefault(); done(true); };
    return [el('h3', { text: `"${proj.title}" 가져오기` }), el('div', { class: 'pick-list' }, rows), go];
  });
  if (!ok) return;
  const top = await store.create('folder', null, proj.title);
  const anyOn = n => n.checked || subs(n).some(anyOn);
  const add = async (nodes, parent, take) => {
    for (const n of nodes) {
      if (n.type === 'doc') {
        if (!take) continue;
        const c = await store.create('doc', parent, n.title); if (n.text) await store.setText(c.id, n.text);
      } else if (anyOn(n)) {
        const c = await store.create('folder', parent, n.title);
        if (n.icon) await store.setLook(c.id, { icon: n.icon, color: n.color });
        if (n.note && n.checked) { const m = await store.createNote(c.id); await store.setText(m.id, n.note); }
        await add(n.children, c.id, n.checked);
      }
    }
  };
  await add(proj.tree, top.id, true);
  toggle(top.id, true); select(top.id, { focusEditor: false }); sync.soon();
}
$('#scriv-file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importScrivener(f); };
$('#scriv-dir').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importScrivener(fs); };

/* ───────────── 앱 업데이트 진행 표시 (GitHub Actions) ───────────── */
// 저장소에 새 버전이 올라가 배포가 도는 동안 오른쪽 위에 'Update app... (1m 12s)'처럼 경과 시간을 센다.
const repo = (() => {
  const m = /^([^.]+)\.github\.io$/.exec(location.hostname);
  const name = location.pathname.split('/').filter(Boolean)[0];
  return m && name ? `${m[1]}/${name}` : null;
})();
const fmtElapsed = s => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
let deployBlockedUntil = 0;
let deployStart = null, deployTick = null, deployTimer = null, wasDeploying = false, deployEtag = null, deployLast = null, deploySha = null, deployVer = '', deployTokenBad = false;
async function checkDeploy() {
  clearTimeout(deployTimer);
  // 평소엔 앱을 열 때·돌아올 때·창을 클릭할 때만 확인. 배포가 진행 중일 때만 몇 초 간격으로 따라감
  if (!repo || document.visibilityState !== 'visible' || !navigator.onLine || Date.now() < deployBlockedUntil) return;
  let active = null, retryAt = 0;
  try {
    // ETag(앱을 다시 열어도 유지)로 '바뀐 게 없음(304)' 응답을 받으면 GitHub 요청 한도(시간당 60회)에서 빠지지 않음
    const saved = JSON.parse(localStorage.getItem('writer.deployCache') || 'null');
    if (saved && !deployEtag) { deployEtag = saved.etag; deployLast = saved.last; }
    const gh = localStorage.getItem('writer.ghToken'); // 읽기 전용 토큰이 있으면 한도가 계정 기준 시간당 5,000회
    const headers = {};
    if (deployEtag) headers['If-None-Match'] = deployEtag;
    if (gh) headers.Authorization = `Bearer ${gh}`;
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=5`, { cache: 'no-store', headers });
    if (r.status === 401 && gh) { deployTokenBad = true; }
    if (r.status === 304) active = deployLast;
    else if (r.ok) {
      deployEtag = r.headers.get('ETag');
      deployLast = (await r.json()).workflow_runs?.find(w => ['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(w.status)) || null;
      active = deployLast;
      localStorage.setItem('writer.deployCache', JSON.stringify({ etag: deployEtag, last: deployLast && { status: deployLast.status, run_started_at: deployLast.run_started_at, created_at: deployLast.created_at, head_sha: deployLast.head_sha } }));
    } else if (r.status === 403 || r.status === 429) {
      retryAt = Number(r.headers.get('x-ratelimit-reset')) * 1000 || Date.now() + 600_000; // 한도 초과면 풀릴 때까지 쉼
    }
  } catch {}
  if (retryAt) { $('#deploy').hidden = true; clearInterval(deployTick); deployBlockedUntil = retryAt; return; } // 한도가 풀리기 전엔 묻지 않음
  const el2 = $('#deploy');
  if (active) {
    deployStart = Date.parse(active.run_started_at || active.created_at) || Date.now();
    wasDeploying = true;
    // 배포 중인 커밋의 version.json을 읽어서 'Update v1.0.28 (12s)'처럼 표시
    if (active.head_sha && active.head_sha !== deploySha) {
      deploySha = active.head_sha; deployVer = '';
      fetch(`https://raw.githubusercontent.com/${repo}/${active.head_sha}/version.json`, { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null).then(j => { if (j?.version) deployVer = j.version; }).catch(() => {});
    }
    const tick = () => { el2.textContent = `Update${deployVer ? ' v' + deployVer : ''} (${fmtElapsed(Math.max(0, Math.round((Date.now() - deployStart) / 1000)))})`; };
    tick(); el2.hidden = false;
    clearInterval(deployTick); deployTick = setInterval(tick, 1000);
    deployTimer = setTimeout(checkDeploy, localStorage.getItem('writer.ghToken') ? 5_000 : 10_000);
  } else {
    clearInterval(deployTick); el2.hidden = true;
    if (wasDeploying) { wasDeploying = false; navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {}); }
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkDeploy(); });
let lastDeployFocus = 0;
window.addEventListener('focus', () => { if (Date.now() - lastDeployFocus > 10_000) { lastDeployFocus = Date.now(); checkDeploy(); } });

// 본문 폭: 이 기기에만 저장 (기기마다 화면이 달라서 동기화 안 함)
const MEASURE_MIN = 360, MEASURE_MAX = 1600, MEASURE_DEF = 672;
const measure = () => Number(localStorage.getItem('writer.measure')) || MEASURE_DEF;
function setMeasure(px, { save = true } = {}) {
  document.documentElement.style.setProperty('--measure', Math.round(px) + 'px');
  if (save) localStorage.setItem('writer.measure', String(Math.round(px)));
  ui.segs[0]?.view?.requestMeasure();
}
function applyPrefs({ fontSize, lineHeight } = {}) {
  if (fontSize) localStorage.setItem('writer.fontSize', fontSize);
  if (lineHeight) localStorage.setItem('writer.lineHeight', lineHeight);
  setMeasure(measure(), { save: false });
  document.documentElement.style.setProperty('--font-size', (localStorage.getItem('writer.fontSize') || '18') + 'px');
  document.documentElement.style.setProperty('--line-height', localStorage.getItem('writer.lineHeight') || '1.85');
  document.documentElement.toggleAttribute('data-dim', localStorage.getItem('writer.textDim') === '1'); // 글자 밝기: 흐리게
  document.body.classList.toggle('typewriter', localStorage.getItem('writer.typewriter') === 'on'); // 타자기 스크롤
  ui.segs.forEach(s => { if (!s.single && s.loaded) resize(s); });
}

const today = () => new Date().toISOString().slice(0, 10);
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  const a = el('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* ───────────── 본문 폭 끌어서 조절 ───────────── */
// 본문 양옆 가장자리를 누르면 양쪽에 선이 나오고, 끌면 가운데 기준으로 양쪽이 같이 넓어지거나 좁아짐. 놓으면 선이 사라짐.
for (const h of [document.getElementById('mh-left'), document.getElementById('mh-right')]) {
  let id = null, cx = 0, cur = 0;
  h.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    e.preventDefault(); h.setPointerCapture(e.pointerId); id = e.pointerId;
    const r = document.getElementById('main').getBoundingClientRect(); cx = r.left + r.width / 2;
    cur = measure(); document.body.classList.add('measuring');
  });
  h.addEventListener('pointermove', e => {
    if (e.pointerId !== id) return;
    const maxW = document.getElementById('main').clientWidth;
    const side = h.id === 'mh-left' ? -1 : 1;
    let v = 2 * side * (e.clientX - cx) + 48; // 글자 가장자리 → 본문 폭(안쪽 여백 24px×2 포함). 반대편으로 넘어가도 좁아지기만 함
    const hi = Math.min(MEASURE_MAX, maxW);
    if (v < MEASURE_MIN) v = MEASURE_MIN - rubber(MEASURE_MIN - v, 200); else if (v > hi) v = hi + rubber(v - hi, 200);
    cur = v; setMeasure(v, { save: false });
  });
  const end = e => {
    if (e.pointerId !== id) return; id = null;
    document.body.classList.remove('measuring');
    setMeasure(Math.min(Math.max(cur, MEASURE_MIN), Math.min(MEASURE_MAX, document.getElementById('main').clientWidth)));
  };
  h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
}

/* ───────────── 크기 조절 (사이드바 폭, 목록/대화창 높이) ───────────── */
// 손가락에 1:1로 붙어 움직이고, 한계를 넘으면 점점 덜 따라오다가(러버밴드) 놓으면 한계로 돌아간다.
const rubber = (over, dim, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over));
function makeResizer(handle, { axis, cssVar, key, def, min, max, target, invert = false }) {
  const root = document.documentElement.style;
  const apply = v => root.setProperty(cssVar, Math.round(v) + 'px');
  const saved = Number(localStorage.getItem(key));
  apply(saved ? Math.min(Math.max(saved, min()), max()) : def);
  let start = 0, startSize = 0, cur = 0, id = null;
  const size = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(cssVar)) || def;
  handle.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId); id = e.pointerId;
    start = axis === 'x' ? e.clientX : e.clientY; startSize = cur = size();
    target().classList.remove('settle');
    handle.classList.add('dragging'); document.body.classList.add('resizing', axis === 'x' ? 'rz-col' : 'rz-row');
  });
  handle.addEventListener('pointermove', e => {
    if (e.pointerId !== id) return;
    const d = (axis === 'x' ? e.clientX : e.clientY) - start;
    let v = startSize + (axis === 'x' ? (invert ? -d : d) : -d); // 대화창은 위로, 오른쪽 사이드바는 왼쪽으로 끌면 커짐
    const lo = min(), hi = max();
    if (v < lo) v = lo - rubber(lo - v, 200); else if (v > hi) v = hi + rubber(v - hi, 200);
    cur = v; apply(v);
  });
  const end = e => {
    if (e.pointerId !== id) return;
    id = null;
    handle.classList.remove('dragging'); document.body.classList.remove('resizing', 'rz-col', 'rz-row');
    const v = Math.min(Math.max(cur, min()), max());
    if (v !== cur) { target().classList.add('settle'); requestAnimationFrame(() => apply(v)); setTimeout(() => target().classList.remove('settle'), 260); }
    localStorage.setItem(key, Math.round(v));
    ui.segs.forEach(s => { if (!s.single && s.loaded) resize(s); });
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('dblclick', () => { target().classList.add('settle'); apply(def); localStorage.removeItem(key); setTimeout(() => target().classList.remove('settle'), 260); });
  addEventListener('resize', () => { const v = Math.min(Math.max(size(), min()), max()); apply(v); });
}
makeResizer($('#rz-side'), { axis: 'x', cssVar: '--side-w', key: 'writer.sideW', def: 300,
  min: () => 240, max: () => Math.max(260, Math.min(560, innerWidth - 420)), target: () => $('#sidebar') });
makeResizer($('#rz-chat'), { axis: 'y', cssVar: '--chat-h', key: 'writer.chatH', def: Math.round(innerHeight * 0.4),
  min: () => 120,
  // 목록이 최소 140px은 남도록: 사이드바 높이 − 위 머리줄 − 아래 계정줄 − 140
  max: () => { const sb = document.getElementById('sidebar'), head = sb.querySelector('.side-head'), foot = sb.querySelector('.side-foot');
    return Math.max(140, sb.clientHeight - head.offsetHeight - foot.offsetHeight - 140); },
  target: () => $('#dock-left') });
makeResizer($('#rz-rside'), { axis: 'x', cssVar: '--rside-w', key: 'writer.rsideW', def: 300, invert: true,
  min: () => 220, max: () => Math.max(240, Math.min(520, innerWidth - 560)), target: () => $('#rside') });
setupPanels();
/* ───────────── Talk 창 ─────────────
   ⌘E(휴대폰은 오른쪽 위 말풍선)로 가운데에 뜨는 팝업. 바깥을 누르거나 ⌘E·Esc로 닫힘.
   휴대폰은 전체 화면: 오른쪽으로 밀면 대화방 → 목록 → 닫기 (손가락을 따라오고, 놓을 때 속도로 정함).
   안드로이드 뒤로가기도 같은 순서 (열 때·대화방에 들어갈 때 기록을 남김) */
const talkPop = (() => {
  const pop = $('#talk-pop'), sheet = pop.querySelector('.talk-sheet'), scrim = pop.querySelector('.talk-scrim');
  sheet.append($('#talk')); $('#talk').classList.remove('folded');
  let depth = 0, ignore = 0, prevRoom = null, menuWasOpen = false, closeT = 0;
  const isOpen = () => !pop.hidden && !pop.classList.contains('closing');
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const push = () => { window.history.pushState({ talkPop: ++depth }, ''); };
  const unwind = n => { n = Math.min(n, depth); if (n <= 0) return; depth -= n; ignore++; window.history.go(-n); };
  function open() {
    clearTimeout(closeT); pop.classList.remove('closing', 'swiping');
    if (!pop.hidden) return;
    pop.hidden = false; document.body.classList.add('talk-open');
    pop.getBoundingClientRect(); pop.classList.add('on');
    prevRoom = talk.inRoom() ? 'x' : null; // 대화방이 열린 채로 닫았으면 그 방으로 다시 열림
    if (narrow()) { push(); if (prevRoom) push(); } // 뒤로: 대화방 → 목록 → 닫기
    talk.refresh();
    if (!narrow()) setTimeout(() => (sheet.querySelector('.talk-input') || sheet.querySelector('#talk-body'))?.focus?.({ preventScroll: true }), 30);
  }
  function close({ fromHistory = false, instant = false } = {}) {
    if (pop.hidden || pop.classList.contains('closing')) return;
    if (!fromHistory) unwind(depth); else depth = 0;
    document.activeElement?.closest?.('#talk-pop') && document.activeElement.blur();
    pop.classList.add('closing'); pop.classList.remove('on'); document.body.classList.remove('talk-open');
    closeT = setTimeout(() => { pop.hidden = true; pop.classList.remove('closing', 'swiping'); sheet.style.transform = ''; scrim.style.opacity = ''; }, instant || reduce() ? 0 : 340);
  }
  const toggle = () => (isOpen() ? close() : open());
  // 대화방에 들어가면 기록 한 단계, 나오면 그 기록을 거둠 (휴대폰만)
  function roomChanged(id) {
    const was = prevRoom; prevRoom = id || null;
    if (!narrow() || !isOpen()) return;
    if (id && !was) push();
    else if (!id && was && depth > 1) unwind(1);
  }
  addEventListener('popstate', () => {
    if (ignore) { ignore--; return; }
    if (!isOpen() || !depth) return;
    depth--;
    if (talk.inRoom()) { prevRoom = null; talk.toList(); } else close({ fromHistory: true });
  });
  // 바깥(어두운 곳)을 누르면 닫힘. 메뉴가 열려 있던 누름은 메뉴만 닫음
  addEventListener('pointerdown', () => { menuWasOpen = !$('#menu').hidden; }, true);
  scrim.addEventListener('click', () => { if (!menuWasOpen) close(); });
  $('#btn-talk').onclick = () => open();

  // 휴대폰: 오른쪽으로 밀어 뒤로. 대화방이면 목록으로, 목록이면 닫기
  let sw = null;
  sheet.addEventListener('touchstart', e => {
    if (!narrow() || e.touches.length !== 1 || e.target.closest('.talk-pick, input, select')) { sw = null; return; }
    const t = e.touches[0];
    sw = { x0: t.clientX, y0: t.clientY, on: false, hist: [[t.clientX, e.timeStamp]] };
  }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (!sw) return;
    const t = e.touches[0], dx = t.clientX - sw.x0, dy = t.clientY - sw.y0;
    if (!sw.on) {
      if (Math.hypot(dx, dy) < 10) return;
      if (dx <= 0 || Math.abs(dy) * 1.2 > Math.abs(dx) || document.querySelector('dialog[open]')) { sw = null; return; } // 세로 스크롤·왼쪽 밀기(삭제)는 그대로
      sw.on = true; sw.room = talk.inRoom(); sw.w = sheet.getBoundingClientRect().width;
      sw.el = sw.room ? $('#talk') : sheet;
      pop.classList.add('swiping'); sw.el.style.transition = 'none'; scrim.style.transition = 'none';
      document.activeElement?.blur?.();
    }
    e.preventDefault();
    const x = Math.max(0, dx); sw.x = x;
    sw.el.style.transform = `translateX(${x}px)`;
    if (!sw.room) scrim.style.opacity = String(1 - x / sw.w);
    sw.hist.push([t.clientX, e.timeStamp]); if (sw.hist.length > 5) sw.hist.shift();
  }, { passive: false });
  const end = () => {
    const s = sw; sw = null; if (!s?.on) return;
    const [a, b] = [s.hist[0], s.hist[s.hist.length - 1]], v = (b[0] - a[0]) / Math.max(1, b[1] - a[1]); // px/ms
    const go = v > 0.3 || (v > -0.3 && s.x > s.w * 0.35); // 빠르게 밀었거나 1/3 넘게 밀었으면
    const ms = reduce() ? 0 : Math.round(Math.max(160, Math.min(320, (go ? s.w - s.x : s.x) / Math.max(0.8, Math.abs(v))))); // 놓을 때 속도를 이어받음
    s.el.style.transition = `transform ${ms}ms cubic-bezier(.25, 1, .5, 1)`; scrim.style.transition = `opacity ${ms}ms ease-out`;
    s.el.style.transform = go ? `translateX(${s.w}px)` : ''; if (!s.room) scrim.style.opacity = go ? '0' : '';
    setTimeout(() => {
      pop.classList.remove('swiping'); scrim.style.transition = '';
      if (go && s.room) { talk.toList(); s.el.style.transition = 'none'; s.el.style.transform = ''; s.el.getBoundingClientRect(); s.el.style.transition = ''; }
      else if (go) { close({ instant: true }); s.el.style.transition = ''; }
      else s.el.style.transition = '';
    }, ms);
  };
  sheet.addEventListener('touchend', end); sheet.addEventListener('touchcancel', end);
  return { open, close, toggle, isOpen, roomChanged };
})();
const openTalk = () => talkPop.open();
// Talk: 작품마다 인물과 대화 (talk.js)
var talk = initTalk({
  el, $, svgEl, SVG, ICON_CHECK, openMenu, closeMenu, modal, confirmBox, ask, segButtons, noteMiniEditor, openSettings,
  workOf: id => workOf(id === undefined ? ui.selected : id),
  selected: () => ui.selected,
  showPanel: () => openTalk(), // 인물을 추가하거나 대화방을 열면 Talk 창이 보이게
  roomChanged: id => talkPop.roomChanged(id),
});
migrateCharacters();

/* ───────────── 아이패드: 편집 중 두 손가락 터치로 뜨는 편집 메뉴 막기 ───────────── */
// 두 번째 손가락이 닿는 순간의 기본 동작을 막고, 그 직후 뜨려는 메뉴도 막는다. 한 손가락 스크롤·길게 누르기는 그대로.
let multiTouchAt = 0;
$('#editor-wrap').addEventListener('touchstart', e => {
  if (e.touches.length >= 2) { multiTouchAt = Date.now(); e.preventDefault(); }
}, { passive: false });
// 트랙패드 두 손가락 클릭(보조 클릭)·우클릭으로 뜨는 붙여넣기/선택/전체 선택 메뉴는 앱 어디서도 띄우지 않음
document.addEventListener('contextmenu', e => { e.preventDefault(); }, true);
document.addEventListener('pointerdown', e => { if (e.button === 2) e.preventDefault(); }, true);
document.addEventListener('mousedown', e => { if (e.button === 2) e.preventDefault(); }, true);

/* ───────────── 레이아웃 / 시작 ───────────── */
// 사이드바 열기/닫기: 사이드바 머리줄의 닫기 버튼, 닫힌 뒤에는 같은 자리에 남는 동그란 열기 버튼
function toggleSidebar() {
  if (narrow()) document.body.classList.toggle('side-open');
  else document.body.classList.toggle('side-hidden');
}
$('#btn-side').onclick = toggleSidebar;
$('#btn-side-close').onclick = toggleSidebar;
$('#scrim').onclick = () => document.body.classList.remove('side-open');

// 손가락: 화면 왼쪽 끝에서 오른쪽으로 쓸면 왼쪽 사이드바, 오른쪽 끝에서 왼쪽으로 쓸면 오른쪽 사이드바.
// 휴대폰은 서랍이 덮으며 나오고, 아이패드처럼 넓은 화면은 사이드바가 본문을 밀며 나옴. 어느 쪽이든 손가락을 그대로 따라오고,
// 놓을 때 40% 넘게 나왔거나 빠르게 쓸었으면 열림. 두 사이드바는 따로 열림
{
  const EDGE = 24;
  let sw = null;
  const scrim = $('#scrim');
  const isOpen = side => narrow()
    ? document.body.classList.contains(side === 'left' ? 'side-open' : 'rside-open')
    : !document.body.classList.contains(side === 'left' ? 'side-hidden' : 'rside-hidden');
  addEventListener('touchstart', e => {
    if (e.touches.length !== 1 || panelDrag || talkPop.isOpen()) return;
    const t = e.touches[0], side = t.clientX <= EDGE ? 'left' : t.clientX >= innerWidth - EDGE ? 'right' : null;
    if (!side || isOpen(side)) return;
    if (narrow() && (isOpen('left') || isOpen('right'))) return; // 휴대폰: 서랍이 이미 하나 열려 있으면 건너뜀
    sw = { side, narrow: narrow(), x0: t.clientX, y0: t.clientY, on: false, el: side === 'left' ? $('#sidebar') : $('#rside'), hist: [[t.clientX, performance.now()]] };
  }, { passive: true });
  addEventListener('touchmove', e => {
    if (!sw) return;
    const t = e.touches[0], dx = t.clientX - sw.x0, dy = t.clientY - sw.y0;
    if (!sw.on) {
      if (Math.hypot(dx, dy) < 10) return;
      // 가로로, 안쪽 방향으로 움직일 때만 사이드바 끌기 (세로 스크롤은 그대로)
      if (Math.abs(dy) > Math.abs(dx) || (sw.side === 'left' ? dx <= 0 : dx >= 0)) { sw = null; return; }
      sw.on = true; sw.w = sw.el.getBoundingClientRect().width;
      document.body.classList.add(sw.side === 'left' ? 'edge-left' : 'edge-right'); // 끄는 동안 그쪽 열기 버튼 숨김
      sw.el.style.transition = 'none'; sw.el.style.visibility = 'visible';
      if (sw.narrow) scrim.style.transition = 'none';
      document.activeElement?.blur?.();
    }
    e.preventDefault();
    const p = Math.max(0, Math.min(1, Math.abs(dx) / sw.w)); sw.p = p;
    if (sw.narrow) {
      sw.el.style.transform = `translateX(${(sw.side === 'left' ? -1 : 1) * (1 - p) * 100}%)`;
      scrim.style.opacity = p;
    } else {
      sw.el.style[sw.side === 'left' ? 'marginLeft' : 'marginRight'] = `${-(1 - p) * (sw.w + 1)}px`;
    }
    sw.hist.push([t.clientX, performance.now()]); if (sw.hist.length > 5) sw.hist.shift();
  }, { passive: false });
  const end = () => {
    const s = sw; sw = null; if (!s?.on) return;
    const [a, b] = [s.hist[0], s.hist[s.hist.length - 1]];
    const v = (b[0] - a[0]) / Math.max(1, b[1] - a[1]) * (s.side === 'left' ? 1 : -1); // 안쪽으로 px/ms
    const open = v > 0.3 || (v > -0.3 && s.p > 0.4);
    // 지금 위치에서 이어서 열리거나 닫히도록: 인라인 값을 지우는 순간 CSS 전환이 현재 위치에서 시작
    requestAnimationFrame(() => {
      s.el.style.transition = ''; scrim.style.transition = '';
      if (s.narrow) document.body.classList.toggle(s.side === 'left' ? 'side-open' : 'rside-open', open);
      else if (s.side === 'left') document.body.classList.toggle('side-hidden', !open);
      else setRside(open);
      document.body.classList.remove('edge-left', 'edge-right');
      s.el.style.transform = ''; s.el.style.marginLeft = ''; s.el.style.marginRight = ''; s.el.style.visibility = ''; scrim.style.opacity = '';
    });
  };
  addEventListener('touchend', end); addEventListener('touchcancel', end);
}

// 넓은 화면 + 마우스(트랙패드): 사이드바가 닫혀 있으면 열기 버튼은 숨어 있다가, 마우스가 그쪽 끝 가까이 가면
// 화면 밖에서 미끄러져 나와 화면 세로 가운데 자리에 멈춤 (마우스를 따라가지 않음). 멀어지면 0.3초 뒤 같은 길로 들어감
{
  const ZONE = 56, KEEP = 88;
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const peeks = ['left', 'right'].map(side => ({ side, el: side === 'left' ? $('#btn-side') : $('#btn-rside'), on: false, timer: 0, animT: 0 }));
  const closedSide = side => !document.body.classList.contains(side === 'left' ? 'side-hidden' : 'rside-hidden') ? false : true;
  // 자리는 늘 같음: 화면 세로 가운데, 가장자리에서 14px 안쪽 (마우스를 따라가지 않음)
  const place = p => {
    const w = p.el.offsetWidth || 40;
    p.el.style.setProperty('--fx', `${p.side === 'left' ? 14 : innerWidth - 14 - w}px`);
    p.el.style.setProperty('--fy', `${Math.round(innerHeight / 2 - w / 2)}px`);
  };
  const offX = p => p.side === 'left' ? -(p.el.offsetWidth + 12) : innerWidth + 12;
  function show(p, x, y) {
    clearTimeout(p.timer); p.timer = 0;
    if (p.on) return;
    p.on = true;
    // 화면 밖(같은 높이)에서 시작 — 이미 들어가는 중이면 지금 자리에서 바로 방향을 바꿈
    if (!p.el.classList.contains('anim')) {
      place(p); if (!reduce()) p.el.style.setProperty('--fx', `${offX(p)}px`);
      p.el.getBoundingClientRect();
    }
    p.el.classList.add('anim', 'peek'); place(p);
    clearTimeout(p.animT); p.animT = setTimeout(() => { if (p.on) p.el.classList.remove('anim'); }, 560);
  }
  function hide(p, now) {
    clearTimeout(p.timer); p.timer = 0; if (!p.on) return;
    p.on = false; clearTimeout(p.animT);
    if (now) { p.el.classList.remove('anim', 'peek'); return; }
    p.el.classList.add('anim'); p.el.classList.remove('peek');
    if (!reduce()) p.el.style.setProperty('--fx', `${offX(p)}px`);
    p.animT = setTimeout(() => { if (!p.on) p.el.classList.remove('anim'); }, 560);
  }
  addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || narrow()) { peeks.forEach(p => hide(p, true)); return; }
    for (const p of peeks) {
      if (!closedSide(p.side)) { hide(p, true); continue; }
      const d = p.side === 'left' ? e.clientX : innerWidth - e.clientX;
      if (d <= ZONE && !e.buttons && !panelDrag) show(p, e.clientX, e.clientY);
      else if (p.on && d <= KEEP) { clearTimeout(p.timer); p.timer = 0; }
      else if (p.on && !p.timer) p.timer = setTimeout(() => hide(p), 300);
    }
  }, { passive: true });
  document.documentElement.addEventListener('mouseleave', () => peeks.forEach(p => { if (p.on && !p.timer) p.timer = setTimeout(() => hide(p), 300); }));
  // 아이콘이 나와 있는 동안은 아이콘을 정확히 누르지 않아도, 어디를 클릭하든 그쪽 사이드바가 나와 고정
  // (그 클릭은 아래 글자·버튼에 전달하지 않음). 버튼은 바로 사이드바에 덮이며 들어감
  let eatClick = false;
  addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' || e.button !== 0 || narrow()) return;
    const p = peeks.find(q => q.on && !q.timer); if (!p) return;
    e.preventDefault(); e.stopImmediatePropagation(); eatClick = true; setTimeout(() => { eatClick = false; }, 700);
    if (p.side === 'left') document.body.classList.remove('side-hidden'); else setRside(true);
    hide(p, true);
  }, true);
  addEventListener('click', e => { if (eatClick) { eatClick = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  addEventListener('mousedown', e => { if (eatClick) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
}

// iPadOS 26 버그: 화면 키보드가 닫힌 뒤 화면 높이가 줄어든 채로 남음 → 다시 계산시키기
let vvTimer = null;
// 회전하거나 앱으로 돌아왔을 때: 페이지가 밀리거나 확대된 채 남지 않게 원위치
function resetViewport() {
  window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0;
  // 화면 전체 크기 요소를 한 번 숨겼다 보이면 iPadOS가 화면 높이를 다시 계산함 (높이가 줄어든 채 남는 버그 대책)
  const app = document.getElementById('app'), had = document.activeElement;
  app.style.display = 'none'; void app.offsetHeight; app.style.display = '';
  if (had && had !== document.body && app.contains(had)) had.focus({ preventScroll: true }); // 쓰던 자리 포커스 유지
  ui.segs.forEach(s => { if (!s.single && s.loaded) resize(s); });
  ui.segs[0]?.view?.requestMeasure();
}
addEventListener('orientationchange', () => { resetViewport(); setTimeout(resetViewport, 300); });
screen.orientation?.addEventListener?.('change', () => setTimeout(resetViewport, 50));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(resetViewport, 50); });
addEventListener('pageshow', () => setTimeout(resetViewport, 50));
// 키보드가 내려간 뒤 아래에 빈 공간이 남는 경우 대비
document.addEventListener('focusout', () => setTimeout(resetViewport, 120));
window.visualViewport?.addEventListener('resize', () => {
  clearTimeout(vvTimer);
  vvTimer = setTimeout(() => {
    if (visualViewport.height < innerHeight * 0.85) return; // 키보드가 떠 있는 중
    resetViewport();
  }, 250);
});

// 앱을 닫거나 다른 앱으로 넘어갈 때 바로 저장
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushAll().then(() => sync.now()); // 앱을 나가면 기다리지 않고 바로 올림
  else navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {});
});
addEventListener('pagehide', () => flushAll());
/* ───────────── 맥 단축키 ─────────────
   글자 편집(⌘C ⌘X ⌘V ⌘A ⌘Z ⇧⌘Z, ⌥/⌘+화살표, ⌘⌫, ⌥⌫, ⌃A ⌃E ⌃K)은 편집기가 맥 방식 그대로 처리.
   여기서는 앱 단축키를 처리. 한글 입력 상태에서도 되도록 e.key 대신 e.code(실제 키 위치)로 판단. */
// 사이드바에서 지운 항목을 ⌘Z로 되돌릴 수 있게 기억 (이 화면에서만)
const trashUndo = [];
function trashSelected() {
  const id = ui.selected; if (!id || id === TRASH || !store.get(id) || store.get(id).deleted) return;
  const rows = visibleRows(); const i = rows.findIndex(r => r.dataset.id === id);
  const next = rows[i + 1]?.dataset.id || rows[i - 1]?.dataset.id || null;
  flushAll().then(async () => {
    await store.remove(id); trashUndo.push(id);
    select(next && !store.get(next)?.deleted ? next : null, { focusEditor: false }); $('#tree').focus({ preventScroll: true }); sync.soon();
  });
}
async function undoTrash() {
  const id = trashUndo.pop(); if (!id || !store.get(id)?.deleted) return;
  await store.restore(id);
  select(id, { focusEditor: false }); $('#tree').focus({ preventScroll: true }); sync.soon();
}
const visibleRows = () => [...document.querySelectorAll('#tree .row[data-id]')].filter(r => r.dataset.id !== TRASH && !r.dataset.trash);
function moveSelection(dir) {
  const rows = visibleRows(); if (!rows.length) return;
  const i = rows.findIndex(r => r.dataset.id === ui.selected);
  const next = rows[Math.max(0, Math.min(rows.length - 1, i < 0 ? 0 : i + dir))];
  select(next.dataset.id, { focusEditor: false }); next.scrollIntoView({ block: 'nearest' });
}
function stepDocument(dir) {
  const docs = store.descendantsDocs(null);
  const i = docs.findIndex(d => d.id === ui.selected);
  const n = docs[i < 0 ? 0 : i + dir]; if (n) { let p = n.parentId; while (p) { ui.expanded.add(p); p = store.get(p)?.parentId; } select(n.id); }
}
// 찾기 창도 팝업 규칙: 바깥을 누르면 닫힘 (닫기 버튼은 숨김)
document.addEventListener('pointerdown', e => {
  const v = ui.segs[0]?.view;
  if (v && searchPanelOpen(v.state) && !e.target.closest('.cm-panels')) closeSearchPanel(v);
}, true);
function setFontSize(v) { v = Math.max(14, Math.min(28, v)); applyPrefs({ fontSize: String(v) }); }
addEventListener('keydown', e => {
  const mod = e.metaKey || e.ctrlKey;
  const typing = e.target.closest?.('input, textarea, [contenteditable=true], .cm-editor');
  const inTree = document.activeElement === $('#tree');
  if (e.isComposing) return;
  if (mod && !e.altKey) {
    switch (e.code) {
      case 'KeyN': e.preventDefault(); { const [p, a] = insertionPoint(); newNode(e.shiftKey ? 'folder' : 'doc', p, a); } return; // ⌘N 새 문서, ⇧⌘N 새 폴더
      case 'KeyS': e.preventDefault(); flushAll().then(() => sync.run()); return;          // ⌘S 저장·동기화
      case 'Comma': e.preventDefault(); openSettings(); return;                              // ⌘, 설정
      case 'Backslash': e.preventDefault(); if (e.shiftKey) setRside(!rsideOpen()); else toggleSidebar(); return; // ⌘\ 사이드바, ⇧⌘\ 오른쪽 사이드바
      case 'BracketLeft': e.preventDefault(); stepDocument(-1); return;                      // ⌘[ 이전 문서
      case 'BracketRight': e.preventDefault(); stepDocument(1); return;                      // ⌘] 다음 문서
      case 'KeyE': if (e.shiftKey) return; e.preventDefault(); talkPop.toggle(); return;     // ⌘E Talk
      case 'KeyJ': e.preventDefault(); if ($('#chat').closest('#rside') && !rsideOpen()) setRside(true); $('#chat-input').focus(); return;                     // ⌘J Claude에게 질문
      case 'Equal': e.preventDefault(); setFontSize(Number(localStorage.getItem('writer.fontSize') || 18) + 1); return; // ⌘+ 글자 크게
      case 'Minus': e.preventDefault(); setFontSize(Number(localStorage.getItem('writer.fontSize') || 18) - 1); return; // ⌘- 글자 작게
      case 'Digit0': e.preventDefault(); setFontSize(18); return;                            // ⌘0 기본 크기
      case 'KeyF': if (e.shiftKey) { e.preventDefault(); toggleFind(); return; } if (!typing) { const seg = ui.segs[0]; if (seg?.view) { e.preventDefault(); seg.view.focus(); openSearchPanel(seg.view); } } return; // ⌘F 찾기
      case 'Backspace': if (inTree && ui.selected) { e.preventDefault(); trashSelected(); } return; // ⌘⌫ 휴지통으로
      case 'KeyZ':
        // 편집기 밖에서 ⌘Z: 방금 지운 탭이 있으면 그것부터 되돌림
        if (!e.shiftKey && lastTabDelete && !document.activeElement?.closest?.('.cm-editor')) { e.preventDefault(); restoreTabDelete(); return; }
        if (inTree && !e.shiftKey && trashUndo.length) { e.preventDefault(); undoTrash(); } return; // ⌘Z 방금 지운 것 되돌리기
      case 'ArrowUp': if (inTree) { e.preventDefault(); moveSelection(-1e9); } return;
      case 'ArrowDown': if (inTree) { e.preventDefault(); moveSelection(1e9); } return;
    }
  }
  if (mod && e.altKey && e.code === 'KeyS') { e.preventDefault(); toggleSidebar(); return; } // ⌥⌘S 사이드바
  if (e.key === 'Escape' && !$('#menu').hidden) { closeMenu(); return; }
  if (e.key === 'Escape' && talkPop.isOpen() && !document.querySelector('dialog[open]')) { e.preventDefault(); talkPop.close(); return; } // Esc: Talk 창 닫기
  if (inTree && !mod) {
    if ((e.key === 'Backspace' || e.key === 'Delete') && ui.selected) { e.preventDefault(); trashSelected(); }   // ⌫ 휴지통으로
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveSelection(-1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); moveSelection(1); }
    else if (e.key === 'ArrowRight') { const n = store.get(ui.selected); if (n?.type === 'folder') { e.preventDefault(); toggle(n.id, true); } }
    else if (e.key === 'ArrowLeft') { const n = store.get(ui.selected); if (n) { e.preventDefault(); if (n.type === 'folder' && ui.expanded.has(n.id)) toggle(n.id, false); else if (n.parentId) select(n.parentId, { focusEditor: false }); } }
    else if (e.key === 'Enter') { const row = document.querySelector(`#tree .row[data-id="${CSS.escape(ui.selected || '')}"]`); if (row) { e.preventDefault(); startRename(row, ui.selected); } } // ↩ 이름 바꾸기 (Finder처럼)
    else if (e.key === 'Tab' || e.key === ' ') { if (ui.segs[0]) { e.preventDefault(); ui.segs[0].focus(); } } // 편집기로 이동
  }
}, true);

/* ───────────── 작품 (맨 위 폴더) ───────────── */
// 작품 = 목록 맨 위의 폴더. 그 안의 폴더·문서·메모는 모두 같은 작품(같은 세계관)
function workOf(id) {
  let n = store.get(id); if (!n || n.deleted) return null;
  while (n.parentId) { const p = store.get(n.parentId); if (!p) break; n = p; }
  return n.type === 'folder' && !n.note ? n.id : null;
}
const worksList = () => store.children(null).filter(n => n.type === 'folder');

/* ───────────── 작품에서 찾기·바꾸기 (⇧⌘F) ─────────────
   사이드바 목록 자리에 열림. 본문과 폴더 메모까지 찾고, 바꿀 때 뒤에 붙은 조사도 맞춤 (루시아는 → 루시안은).
   결과마다 체크를 풀면 그 자리는 안 바꿈. 바꾼 뒤엔 '되돌리기'로 한 번에 되돌림 */
const ICON_HIT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m4 8.4 2.6 2.6L12 5.4"/></svg>';
Object.assign(find, { scope: undefined, repl: '', results: [], skip: new Set(), undo: [], token: 0, timer: null, note: '' });
const pane = $('#search-pane');
const fScope = el('button', { type: 'button', class: 'sp-scope', 'aria-label': '찾을 범위' });
const fFind = el('input', { type: 'search', class: 'sp-input', placeholder: '찾기', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', enterkeyhint: 'search', 'aria-label': '찾을 말' });
const fRepl = el('input', { type: 'text', class: 'sp-input', placeholder: '바꿀 말', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': '바꿀 말' });
const fSum = el('div', { class: 'sp-sum', 'aria-live': 'polite' });
const fGo = el('button', { type: 'button', class: 'sp-go' });
const fList = el('div', { class: 'sp-list', role: 'list' });
pane.append(el('div', { class: 'sp-head' }, fScope, fFind, fRepl, el('div', { class: 'sp-bar' }, fSum, fGo)), fList);

const scopeName = () => find.scope ? store.get(find.scope)?.title || '작품' : '전체 원고';
function drawScope() { fScope.replaceChildren(el('span', { text: scopeName() }), svgEl(SVG.chev, 'sp-chev')); }
fScope.onclick = () => openMenu(fScope, [
  ...worksList().map(w => ({ label: w.title, run: () => { find.scope = w.id; drawScope(); runFind(); } })),
  '-', { label: '전체 원고', run: () => { find.scope = null; drawScope(); runFind(); } },
]);

function toggleFind(force) {
  const on = force ?? !find.open;
  find.open = on;
  document.body.classList.toggle('finding', on);
  $('#btn-search').setAttribute('aria-pressed', String(on));
  pane.hidden = !on; $('#tree').hidden = on;
  if (on) {
    if (narrow()) document.body.classList.add('side-open');
    else if (document.body.classList.contains('side-hidden')) toggleSidebar(); // 사이드바가 닫혀 있으면 열고 찾기
    if (find.scope === undefined || (find.scope && !store.get(find.scope))) find.scope = workOf(ui.selected);
    drawScope();
    // 본문에서 고른 말이 있으면 그것으로 시작
    const v = ui.segs[0]?.view; const r = v?.state.selection.main;
    if (r && !r.empty && r.to - r.from < 60) { const t = v.state.sliceDoc(r.from, r.to); if (!t.includes('\n')) fFind.value = t; }
    fFind.focus(); fFind.select();
    runFind();
  } else { setHL(''); renderTreeSoon(); }
}
$('#btn-search').onclick = () => toggleFind();
const setHL = q => { find.q = q; ui.segs.forEach(s => s.view?.dispatch({ effects: setFindHL.of(q) })); };

// 찾을 곳: 작품 안의 문서(목록 순서) + 폴더마다 메모
function findItems() {
  const out = [];
  const walk = id => {
    const n = store.get(id); if (!n || n.deleted) return;
    if (n.type === 'doc') { out.push({ id, title: n.title }); return; }
    const note = store.noteOf(id); if (note) out.push({ id: note.id, title: n.title, note: true, folder: id });
    store.children(id).forEach(c => walk(c.id));
  };
  (find.scope ? [find.scope] : store.children(null).map(n => n.id)).forEach(walk);
  return out;
}
const openSegFor = id => ui.segs.find(s => s.id === id && s.loaded);
const itemText = async it => { const s = openSegFor(it.id); return s ? s.get() : store.getText(it.id); };
// 폴더 메모의 구분 줄('-- 트리트먼트' 등)은 찾지도 바꾸지도 않음
function hitsIn(text, q, note) {
  let hs = findAll(text, q);
  if (note) {
    const marks = new Set(noteSections().filter(x => x.mark).map(x => x.mark)); const bad = [];
    let at = 0; for (const line of text.split('\n')) { if (marks.has(line.replace(/[ \t]+$/, ''))) bad.push([at, at + line.length]); at += line.length + 1; }
    hs = hs.filter(i => !bad.some(([a, b]) => i < b && i + q.length > a));
  }
  return hs;
}
function runFind({ soon = false } = {}) {
  clearTimeout(find.timer);
  if (soon) { find.timer = setTimeout(runFind, 160); return; }
  const q = fFind.value, my = ++find.token;
  setHL(q);
  if (!q) { find.results = []; drawFind(); return; }
  (async () => {
    const res = [];
    for (const it of findItems()) {
      const text = await itemText(it); if (my !== find.token) return;
      const hits = hitsIn(text, q, it.note);
      if (hits.length) res.push({ ...it, text, hits });
    }
    if (my !== find.token) return;
    if (find.lastQ !== q) find.skip.clear();
    find.lastQ = q; find.results = res; drawFind();
  })();
}
fFind.addEventListener('input', () => runFind({ soon: true }));
fRepl.addEventListener('input', () => drawFind());
for (const i of [fFind, fRepl]) i.addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') { e.preventDefault(); toggleFind(false); $('#tree').focus(); }
  if (e.key === 'Enter') { e.preventDefault(); if (i === fFind) fRepl.focus(); else replaceChecked(); }
});
const hitKey = (id, i) => id + ':' + i;
function drawFind() {
  const q = fFind.value, r = fRepl.value, res = find.results;
  const total = res.reduce((a, x) => a + x.hits.length, 0);
  const chosen = res.reduce((a, x) => a + x.hits.filter(i => !find.skip.has(hitKey(x.id, i))).length, 0);
  fSum.textContent = find.note || (!q ? '' : total ? `${fmt(total)}곳 · ${fmt(res.length)}개 문서` : '찾은 곳이 없어요');
  if (find.note) find.note = '';
  const can = chosen > 0 && r !== '' && r !== q; // 바꿀 말이 비어 있으면 바꾸지 않음 (지워지지 않게)
  fGo.hidden = !can && !find.undo.length;
  fGo.textContent = can ? `${fmt(chosen)}곳 바꾸기` : '되돌리기';
  fGo.classList.toggle('undo', !can);
  const frag = document.createDocumentFragment();
  let shown = 0;
  for (const x of res) {
    frag.append(el('div', { class: 'sp-doc' }, nodeIcon(store.get(x.folder || x.id) || { type: 'doc' }), el('span', { class: 'sp-doc-name', text: x.note ? `${x.title} · 메모` : x.title }), el('span', { class: 'cnt', text: String(x.hits.length) })));
    for (const [k, i] of x.hits.entries()) {
      if (shown++ > 400) break;
      const ls = x.text.lastIndexOf('\n', i - 1) + 1, le = (x.text.indexOf('\n', i) + 1 || x.text.length + 1) - 1;
      const pre = x.text.slice(Math.max(ls, i - 18), i), post = x.text.slice(i + q.length, Math.min(le, i + q.length + 40));
      const off = find.skip.has(hitKey(x.id, i));
      // 바꿀 말을 넣었으면 바뀐 모습(조사까지)을 미리 보여줌
      let body;
      if (r !== q && fRepl.value !== '' && !off) {
        const c = replaceAt(x.text, i, q, r); const tail = x.text.slice(c.to, Math.min(le, c.to + 40));
        body = [el('span', { text: (ls < i - 18 ? '…' : '') + pre }), el('del', { text: x.text.slice(i, c.to) }), el('ins', { text: c.insert }), el('span', { text: tail })];
      } else body = [el('span', { text: (ls < i - 18 ? '…' : '') + pre }), el('mark', { text: q }), el('span', { text: post })];
      const chk = el('button', { type: 'button', class: 'sp-chk' + (off ? '' : ' on'), 'aria-pressed': String(!off), 'aria-label': off ? '이 자리도 바꾸기' : '이 자리는 바꾸지 않기' });
      chk.innerHTML = ICON_HIT;
      chk.onclick = e => { e.stopPropagation(); const kk = hitKey(x.id, i); find.skip.has(kk) ? find.skip.delete(kk) : find.skip.add(kk); drawFind(); };
      const row = el('div', { class: 'sp-hit' + (off ? ' off' : ''), role: 'listitem' }, chk, el('button', { type: 'button', class: 'sp-line', onclick: () => revealHit(x, k) }, el('span', { class: 'sp-txt' }, ...body)));
      frag.append(row);
    }
  }
  fList.replaceChildren(frag);
}
// 결과를 누르면 그 문서를 열고 그 자리를 골라 가운데로
async function revealHit(x, k) {
  const target = x.note ? x.folder : x.id;
  if (narrow()) document.body.classList.remove('side-open');
  if (ui.selected !== target) { select(target, { focusEditor: false }); await new Promise(r => setTimeout(r, 30)); }
  const seg = ui.segs[0]; if (!seg) return;
  for (let t = 0; !seg.loaded && t < 60; t++) await new Promise(r => setTimeout(r, 50));
  const v = seg.view; if (!v) return;
  const doc = v.state.doc, text = doc.toString(), q = fFind.value;
  const markLines = x.note ? new Set(findMarks(doc).map(m => m.line.number)) : null;
  const hs = findAll(text, q).filter(i => !markLines || !markLines.has(doc.lineAt(i).number));
  const at = hs[Math.min(k, hs.length - 1)]; if (at == null) return;
  v.dispatch({ selection: { anchor: at, head: at + q.length }, effects: EditorView.scrollIntoView(at, { y: 'center' }) });
  if (!narrow()) v.focus();
}
// 체크된 곳을 모두 바꿈 (열린 문서는 편집기 안에서 바꿔 ⌘Z로도 되돌아감)
async function replaceChecked() {
  const q = fFind.value, r = fRepl.value;
  if (!q || !r || r === q) return;
  const batch = []; let n = 0;
  for (const x of find.results) {
    const text = await itemText(x);
    const keep = new Set(x.hits.filter(i => !find.skip.has(hitKey(x.id, i))));
    const hs = hitsIn(text, q, x.note).filter(i => keep.has(i)); if (!hs.length) continue;
    let out = '', last = 0;
    for (const i of hs) { if (i < last) continue; const c = replaceAt(text, i, q, r); out += text.slice(last, c.from) + c.insert; last = c.to; n++; }
    out += text.slice(last);
    await putText(x.id, out);
    batch.push({ id: x.id, before: text, after: out });
  }
  if (!batch.length) return;
  find.undo.push(batch); find.skip.clear();
  sync.soon();
  find.note = `${fmt(n)}곳을 바꿨어요`;
  fFind.value = r; fRepl.value = ''; runFind();
}
async function putText(id, text) {
  const seg = openSegFor(id);
  if (seg) { seg.replace(text); seg.pending = true; await flush(seg); }
  else { await store.setText(id, text); store.notify('note-saved', id); }
}
async function undoReplace() {
  const batch = find.undo.pop(); if (!batch) return;
  for (const b of batch) { const now = await itemText({ id: b.id }); if (now === b.after) await putText(b.id, b.before); }
  sync.soon(); find.note = '되돌렸어요'; runFind();
}
fGo.onclick = () => (fGo.classList.contains('undo') ? undoReplace() : replaceChecked());
store.on(kind => { if (find.open && (kind === 'tree' || kind === 'remote')) runFind({ soon: true }); });

/* ───────────── 작품별 집필 목표·기록 ─────────────
   writer.goals = { 작품id: { daily: 하루 목표, doc: 회차(문서 하나) 목표 } } — 모든 기기 공유
   writer.writeLog = { 작품id: { 날짜: [그날 처음 글자 수, 시각, 마지막 글자 수, 시각] } } — 기기끼리 합침 (sync.js) */
const readObj = k => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } };
const goalsOf = w => readObj('writer.goals')[w] || {};
function setGoal(w, key, v) {
  const g = readObj('writer.goals'); const cur = g[w] || {};
  if (v > 0) cur[key] = v; else delete cur[key];
  if (Object.keys(cur).length) g[w] = cur; else delete g[w];
  localStorage.setItem('writer.goals', JSON.stringify(g)); localStorage.removeItem('writer.cleared.writer.goals');
  localStorage.setItem('writer.settingsPending', '1'); sync.soon(1500);
}
// 이 기기 id (기기 이름은 겹칠 수 있어서 따로)
const deviceId = () => localStorage.getItem('writer.deviceId') || (localStorage.setItem('writer.deviceId', crypto.randomUUID ? crypto.randomUUID() : 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2)), localStorage.getItem('writer.deviceId'));
let logPendAt = 0;
// 이 기기에서 직접 쓴 만큼 더함 (저장할 때 그 문서 글자 수가 늘거나 준 만큼)
function addWritten(w, delta) {
  if (!w || !delta) return;
  const log = readObj('writer.writeLog'), d = localDay(), now = Date.now(), dev = deviceId();
  const days = log[w] ||= {};
  if (!days[d] || Array.isArray(days[d])) days[d] = {}; // 예전 형식(1.5.0~1.5.1)은 버리고 새로
  const first = !days[d][dev];
  days[d][dev] = [(days[d][dev]?.[0] || 0) + delta, now];
  const old = localDay(now - 150 * 864e5); for (const k of Object.keys(days)) if (k < old) delete days[k]; // 150일 넘은 기록 정리
  localStorage.setItem('writer.writeLog', JSON.stringify(log));
  if (first || now - logPendAt > 3 * 60e3) { logPendAt = now; localStorage.setItem('writer.settingsPending', '1'); sync.soon(5000); }
}
const writtenOn = (w, d) => Math.max(0, daySum(readObj('writer.writeLog')[w]?.[d]));
// 지금 열린 문서에서 아직 저장 안 된 만큼
function unsavedDelta(w) {
  let t = 0;
  for (const s of ui.segs) { const n = store.get(s.id); if (s.loaded && s.pending && n && !isHidden(n) && workOf(n.id) === w) t += countChars(s.get()).withSpaces - (n.chars || 0); }
  return t;
}
const todayWritten = w => Math.max(0, daySum(readObj('writer.writeLog')[w]?.[localDay()]) + unsavedDelta(w));
const goalBtn = $('#goal');
function ringSvg(p) {
  const r = 6.5, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, p));
  return `<svg viewBox="0 0 16 16" class="goal-ring" aria-hidden="true"><circle cx="8" cy="8" r="${r}" fill="none" stroke="currentColor" stroke-opacity=".25" stroke-width="2"/><circle cx="8" cy="8" r="${r}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="${(c * f).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 8 8)"/></svg>`;
}
function renderGoal() {
  const w = workOf(ui.selected);
  goalBtn.hidden = true; // 아래 바엔 '오늘 n자'를 따로 두지 않음 → 오른쪽 아래 글자 수를 누르면 목표 창
  for (const c of [$('#count-doc'), $('#count-total')]) { c.classList.toggle('goal-open', !!w); if (w) { c.setAttribute('role', 'button'); c.tabIndex = 0; c.title = '집필 목표·기록'; } else { c.removeAttribute('role'); c.removeAttribute('tabindex'); c.removeAttribute('title'); } }
  if (!w) return;
  const g = goalsOf(w), t = todayWritten(w);
  goalBtn.classList.toggle('done', !!g.daily && t >= g.daily);
  goalBtn.innerHTML = (g.daily ? ringSvg(t / g.daily) : '') + `<span>오늘 ${fmt(t)}${g.daily ? `<span class="g-target"> / ${fmt(g.daily)}</span>` : ''}자</span>`;
  goalBtn.title = `${store.get(w).title} · 오늘 쓴 양`;
  if (goalPop.isConnected && !$('#menu').hidden && goalPop.dataset.w === w) drawGoalChart(w);
}
// 누르면: 이 작품의 하루 목표·회차 목표와 최근 14일
const goalPop = el('div', { class: 'goal-pop' });
const gpChart = el('div', { class: 'gp-chart-wrap', role: 'button', tabindex: '0', title: 'Statistics', 'aria-label': 'Statistics 열기' }), gpToday = el('span', { class: 'gp-today' });
function drawGoalPop(w) {
  const g = goalsOf(w);
  goalPop.dataset.w = w;
  const num = (key, label, hint) => {
    const i = el('input', { type: 'text', inputmode: 'numeric', class: 'gp-num', value: g[key] ? fmt(g[key]) : '', placeholder: '없음', autocomplete: 'off', 'aria-label': label });
    i.oninput = () => { const v = Number(i.value.replace(/[^\d]/g, '')) || 0; setGoal(w, key, v); renderGoal(); updateCounts(); };
    i.onblur = () => { const v = goalsOf(w)[key]; i.value = v ? fmt(v) : ''; };
    i.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); i.blur(); } };
    return el('label', { class: 'gp-row' }, el('span', { class: 'gp-lbl' }, el('span', { text: label }), el('span', { class: 'gp-hint', text: hint })), i, el('span', { class: 'gp-unit', text: '자' }));
  };
  goalPop.replaceChildren(
    el('div', { class: 'gp-head' }, el('span', { class: 'gp-title', text: store.get(w).title }), gpToday),
    el('div', { class: 'gp-rows' }, num('daily', '하루 목표', '이 작품에 하루 쓸 양'), num('doc', '회차 목표', '문서 하나의 분량')),
    gpChart);
  drawGoalChart(w);
}
function drawGoalChart(w) {
  const g = goalsOf(w);
  const t0 = todayWritten(w); gpToday.textContent = `오늘 ${fmt(t0)}${g.daily ? ` / ${fmt(g.daily)}` : ''}자`; gpToday.classList.toggle('done', !!g.daily && t0 >= g.daily);
  // 최근 14일 막대 (오늘이 맨 오른쪽)
  const days = [...Array(14)].map((_, k) => localDay(Date.now() - (13 - k) * 864e5));
  const vals = days.map((d, k) => k === 13 ? todayWritten(w) : writtenOn(w, d));
  const max = Math.max(g.daily || 0, ...vals, 1);
  let streak = 0; for (let k = 13; k >= 0; k--) { const ok = g.daily ? vals[k] >= g.daily : vals[k] > 0; if (ok) streak++; else if (k === 13) continue; else break; }
  const sum = vals.reduce((a, b) => a + b, 0);
  const chart = el('div', { class: 'gp-chart', role: 'img', 'aria-label': `최근 14일 ${fmt(sum)}자` },
    g.daily ? el('div', { class: 'gp-goal-line', style: `bottom:${(g.daily / max) * 100}%` }) : null,
    ...vals.map((v, k) => el('div', { class: 'gp-bar' + (k === 13 ? ' today' : '') + (v ? '' : ' zero') + (g.daily && v >= g.daily ? ' hit' : ''), title: `${days[k].slice(5).replace('-', '.')} · ${fmt(v)}자` },
      el('i', { style: `height:${(v / max) * 100}%` }))));
  const md = d => `${Number(d.slice(5, 7))}.${Number(d.slice(8))}`;
  gpChart.replaceChildren(chart, el('div', { class: 'gp-days' }, el('span', { text: md(days[0]) }), el('span', { text: '오늘' })),
    el('div', { class: 'gp-sum' }, el('span', { text: `최근 14일 ${fmt(sum)}${streak ? ` · ${fmt(streak)}일 연속` : ''}` }), el('span', { class: 'gp-more' }, 'Statistics', svgEl(ICON_CHEV, 'gp-chev'))));
}
// 그래프 부분을 누르면 Statistics
gpChart.addEventListener('click', () => { const w = goalPop.dataset.w; closeMenu(); if (w) openStats(w); });
gpChart.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); gpChart.click(); } });
const openGoal = anchor => { const w = workOf(ui.selected); if (!w) return; drawGoalPop(w); openMenu(anchor, [goalPop]); };
for (const c of [$('#count-doc'), $('#count-total')]) {
  c.addEventListener('click', () => { if (c.classList.contains('goal-open') && c.textContent) openGoal(c); });
  c.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && c.classList.contains('goal-open')) { e.preventDefault(); openGoal(c); } });
}

/* ───────────── Statistics: 목표 창의 그래프를 누르면 ─────────────
   맨 위에 기간별 그래프, 아래에 요약·작품·날짜별·문서별 세부 */
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const dayOf = (k, base = Date.now()) => localDay(base - k * 864e5); // k일 전
async function openStats(w) {
  await flushAll();
  let range = Number(localStorage.getItem('writer.statsRange')) || 30;
  const root = el('div', { class: 'stats-root' });
  const draw = () => {
    // w가 null이면 전체 작품을 합쳐서 (목표는 작품마다라 합친 보기엔 없음)
    const work = w ? store.get(w) : null; if (w && !work) return;
    const ids = w ? [w] : worksList().map(x => x.id);
    const g = w ? goalsOf(w) : {}, logAll = readObj('writer.writeLog');
    const valW = (id, d) => d === localDay() ? todayWritten(id) : Math.max(0, daySum(logAll[id]?.[d]));
    const val = d => ids.reduce((a, id) => a + valW(id, d), 0);
    const days = [...Array(range)].map((_, k) => dayOf(range - 1 - k)), vals = days.map(val);
    const max = Math.max(g.daily || 0, ...vals, 1), sum = vals.reduce((a, b) => a + b, 0);
    const md = d => `${Number(d.slice(5, 7))}.${Number(d.slice(8))}`;
    const wd = d => WEEK[new Date(d + 'T12:00').getDay()];
    // 연속: 목표가 있으면 목표 넘긴 날, 없으면 쓴 날 (오늘 아직이면 어제부터)
    const okDay = v => (g.daily ? v >= g.daily : v > 0);
    let cur = 0; for (let k = 0; k < 150; k++) { const v = val(dayOf(k)); if (okDay(v)) cur++; else if (k === 0) continue; else break; }
    let best = 0, run = 0; for (let k = 149; k >= 0; k--) { if (okDay(val(dayOf(k)))) best = Math.max(best, ++run); else run = 0; }
    const now = new Date(), mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const sumFrom = from => { let t = 0; for (let k = 0; k < 150; k++) { const d = dayOf(k); if (d < from) break; t += val(d); } return t; };
    const written = vals.filter(v => v > 0), top = vals.reduce((b, v, i) => (v > (vals[b] ?? -1) ? i : b), 0);
    const docs = ids.flatMap(id => store.descendantsDocs(id)), total = ids.reduce((a, id) => a + store.folderChars(id), 0);
    const monthFrom = localDay().slice(0, 8) + '01';
    const sumFromW = (id, from) => { let t = 0; for (let k = 0; k < 150; k++) { const d = dayOf(k); if (d < from) break; t += valW(id, d); } return t; };
    // 작품별: 이번 달 많이 쓴 순
    const byWork = w ? [] : ids.map(id => ({ id, title: store.get(id).title, month: sumFromW(id, monthFrom), period: days.reduce((a, d) => a + valW(id, d), 0), chars: store.folderChars(id) })).sort((a, b) => b.month - a.month || b.period - a.period);
    const row = (label, value, sub) => el('div', { class: 'row-set st-row' }, el('span', { class: 'lbl' }, label, sub ? el('span', { class: 'st-sub', text: sub }) : null), el('span', { class: 'st-val', text: value }));
    const group = (title, ...rows) => el('div', { class: 'set-group' }, el('h4', { text: title }), el('div', { class: 'set-card' }, ...rows.filter(Boolean)));
    // 그래프
    const chart = el('div', { class: 'st-chart', role: 'img', 'aria-label': `최근 ${range}일 ${fmt(sum)}자` },
      g.daily ? el('div', { class: 'st-goal-line', style: `bottom:${(g.daily / max) * 100}%` }) : null,
      ...vals.map((v, k) => el('div', { class: 'st-bar' + (k === range - 1 ? ' today' : '') + (v ? '' : ' zero') + (g.daily && v >= g.daily ? ' hit' : ''), title: `${md(days[k])} (${wd(days[k])}) · ${fmt(v)}자` },
        el('i', { style: `height:${(v / max) * 100}%` }))));
    const axis = el('div', { class: 'st-axis' }, el('span', { text: md(days[0]) }), el('span', { text: md(days[Math.floor(range / 2)]) }), el('span', { text: '오늘' }));
    const scope = el('button', { type: 'button', class: 'sp-scope st-work', 'aria-label': '작품 고르기' }, el('span', { text: work ? work.title : '전체 작품' }), svgEl(SVG.chev, 'sp-chev'));
    scope.onclick = e => { e.preventDefault(); openMenu(scope, [{ label: '전체 작품', run: () => { w = null; draw(); } }, '-', ...worksList().map(x => ({ label: x.title, run: () => { w = x.id; draw(); } }))]); };
    const ranges = segButtons([['14', '14일'], ['30', '30일'], ['90', '90일']], String(range), v => { range = Number(v); localStorage.setItem('writer.statsRange', v); draw(); });
    const daily = days.map((d, k) => [d, vals[k]]).filter(([, v]) => v > 0).reverse();
    root.replaceChildren(...[ // 없는 묶음(null)은 빼고
      el('div', { class: 'st-head' }, el('h3', { text: 'Statistics' }), scope),
      el('div', { class: 'st-top' }, el('div', { class: 'st-big' }, el('span', { class: 'st-big-n', text: fmt(sum) }), el('span', { class: 'st-big-u', text: `자 · 최근 ${range}일` })), ranges),
      el('div', { class: 'st-chart-box' }, g.daily ? el('div', { class: 'st-legend' }, el('i'), `하루 목표 ${fmt(g.daily)}자`) : null, chart, axis),
      group('요약',
        row('오늘', `${fmt(val(localDay()))}${g.daily ? ` / ${fmt(g.daily)}` : ''}자`),
        row('이번 주', `${fmt(sumFrom(localDay(mon.getTime())))}자`, '월요일부터'),
        row('이번 달', `${fmt(sumFrom(localDay().slice(0, 8) + '01'))}자`),
        row('쓴 날 하루 평균', written.length ? `${fmt(Math.round(written.reduce((a, b) => a + b, 0) / written.length))}자` : '—', `최근 ${range}일 중 ${fmt(written.length)}일`),
        row('가장 많이 쓴 날', vals[top] ? `${fmt(vals[top])}자` : '—', vals[top] ? `${md(days[top])} (${wd(days[top])})` : null),
        g.daily ? row('목표 달성', `${fmt(vals.filter(v => v >= g.daily).length)}일`, `최근 ${range}일`) : null,
        row(g.daily ? '연속 달성' : '연속으로 쓴 날', `${fmt(cur)}일`, best ? `가장 길게 ${fmt(best)}일` : null),
        !w && byWork[0]?.month ? row('이번 달 가장 많이 쓴 작품', byWork[0].title, `${fmt(byWork[0].month)}자`) : null),
      !w && byWork.length ? group('작품별 · 이번 달 많이 쓴 순', ...byWork.map((x, k) => {
        const r = row(x.title, `${fmt(x.month)}자`, `최근 ${range}일 ${fmt(x.period)}자 · 전체 ${fmt(x.chars)}자`);
        r.classList.add('st-work-row'); r.onclick = () => { w = x.id; draw(); root.scrollTop = 0; }; r.setAttribute('role', 'button'); r.tabIndex = 0;
        r.append(el('span', { class: 'st-meter', 'aria-hidden': 'true' }, el('i', { style: `width:${byWork[0].month ? (x.month / byWork[0].month) * 100 : 0}%` })));
        return r;
      })) : null,
      group(w ? '작품' : '전체',
        row('전체 분량', `${fmt(total)}자`),
        !w ? row('작품', `${fmt(ids.length)}개`) : null,
        row('문서', `${fmt(docs.length)}개`, docs.length ? `평균 ${fmt(Math.round(total / docs.length))}자` : null),
        g.doc ? row('회차 목표를 넘은 문서', `${fmt(docs.filter(d => (d.chars || 0) >= g.doc).length)}개`, `목표 ${fmt(g.doc)}자`) : null),
      daily.length ? group('날짜별', ...daily.map(([d, v]) => row(`${md(d)} (${wd(d)})${d === localDay() ? ' · 오늘' : ''}`, `${fmt(v)}자`, g.daily && v >= g.daily ? '목표 달성' : null))) : null,
      w && docs.length ? group('문서별 분량', ...docs.map(d => {
        const r = row(d.title, `${fmt(d.chars || 0)}자`);
        if (g.doc) r.append(el('span', { class: 'st-meter', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.min(100, ((d.chars || 0) / g.doc) * 100)}%` })));
        return r;
      })) : null,
    ].filter(Boolean));
  };
  draw();
  await modal(() => { $('#modal').classList.add('stats'); return [root]; });
}
/* ───────────── ⌘ 길게 누르기: 단축키 창 (아이패드의 단축키 보기와 같은 방식) ─────────────
   하드웨어 키보드의 ⌘만 0.7초 누르고 있으면 가운데에 뜨고, 손을 떼거나 다른 키를 누르면 바로 사라짐. */
const KEY_GROUPS = [
  ['문서', [['새 문서', '⌘N'], ['새 폴더', '⇧⌘N'], ['저장·동기화', '⌘S'], ['이전 문서', '⌘['], ['다음 문서', '⌘]']]],
  ['편집', [['작품에서 찾기·바꾸기', '⇧⌘F'], ['찾기·바꾸기', '⌘F'], ['다음 찾기', '⌘G'], ['이전 찾기', '⇧⌘G'], ['실행 취소', '⌘Z'], ['다시 실행', '⇧⌘Z']]],
  ['보기', [['사이드바', '⌘\\'], ['오른쪽 사이드바', '⇧⌘\\'], ['글자 크게', '⌘+'], ['글자 작게', '⌘−'], ['글자 기본', '⌘0']]],
  ['목록에서', [['이름 바꾸기', '↩'], ['휴지통으로', '⌫'], ['방금 지운 것 되돌리기', '⌘Z'], ['본문으로', '⇥']]],
  ['앱', [['Talk', '⌘E'], ['AI에게 질문', '⌘J'], ['설정', '⌘,']]],
];
const keysHud = (() => {
  let node = null, timer = null;
  const build = () => {
    node = el('div', { id: 'keys-hud', role: 'dialog', 'aria-label': '키보드 단축키' },
      el('div', { class: 'hud-title', text: 'Shortcuts' }),
      el('div', { class: 'hud-cols' }, ...KEY_GROUPS.map(([g, items]) => el('section', {},
        el('h5', { text: g }),
        ...items.map(([name, key]) => el('div', { class: 'hud-row' }, el('span', { text: name }), el('kbd', { text: key }))))),
      ));
    document.body.append(node);
  };
  const show = () => { if (!node) build(); node.classList.add('on'); };
  const hide = () => { clearTimeout(timer); timer = null; node?.classList.remove('on'); };
  window.addEventListener('keydown', e => {
    if (e.key === 'Meta' && !e.repeat && !e.shiftKey && !e.altKey && !e.ctrlKey) { clearTimeout(timer); timer = setTimeout(show, 700); }
    else if (e.key !== 'Meta') hide(); // ⌘와 함께 다른 키 = 단축키 실행 중이니 띄우지 않음
  }, true);
  window.addEventListener('keyup', e => { if (e.key === 'Meta' || !e.metaKey) hide(); }, true);
  window.addEventListener('blur', hide);
  document.addEventListener('visibilitychange', hide);
  document.addEventListener('pointerdown', hide, true);
  return { show, hide };
})();

async function start() {
  const back = drive.handleRedirect();
  const silentBack = Date.now() - Number(sessionStorage.getItem('writer.silentAt') || 0) < 60_000;
  // 앱을 새로 열었는데 토큰이 만료됐으면 화면을 그리기 전에 바로 다시 받음
  if (!back && !drive.hasValidToken() && wasConnected() && navigator.onLine && !silentBack) {
    sessionStorage.setItem('writer.silentAt', String(Date.now()));
    drive.connect(clientId(), { silent: true });
    return;
  }
  applyTheme();
  applyIcon();
  applyPrefs();
  navigator.storage?.persist?.().catch(() => {});
  await store.load();
  // 예시 폴더('내 원고')는 만들지 않음: 새 기기에서 로그인하면 드라이브의 원고를 그대로 받아옴
  if (ui.selected && !store.get(ui.selected)) ui.selected = null;
  renderTree();
  openEditor(); synopsis.load(); // 앱을 열면 고르던 문서의 시놉시스도 바로
  renderAccount(); refreshAccount(); checkDeploy();
  // 조용히 다시 받고 돌아왔으면 쓰던 자리로
  try {
    const r = JSON.parse(sessionStorage.getItem('writer.resume') || 'null'); sessionStorage.removeItem('writer.resume');
    if (r && r.id === ui.selected) {
      const t0 = Date.now();
      const tick = () => { const seg = ui.segs[0]; if (seg?.loaded) { if (r.cursor != null) seg.setCursor(r.cursor); $('#editor-wrap').scrollTop = r.scroll || 0; } else if (Date.now() - t0 < 3000) setTimeout(tick, 50); };
      tick();
    }
  } catch {}
  if (back?.error && silentBack) back.error = null; // 조용한 재로그인 실패: 창을 띄우지 않고 계정 줄의 '다시 로그인'으로 안내
  if (back?.error) {
    const why = { access_denied: '구글에서 허용을 누르지 않았어요.', state_mismatch: '로그인 확인값이 맞지 않아요. 다시 시도해 주세요.',
      interaction_required: '다시 로그인이 필요해요.', login_required: '다시 로그인이 필요해요.' }[back.error] || back.error;
    setTimeout(() => confirmBox('드라이브 연결 실패', why), 300);
  }
  chat = initChat({ openMenu,
    isRepeatChar, openSettings, tools: aiTools,
    // 질문마다 같이 보내는 것: 지금 문서(본문·위치), 그 문서가 속한 책·폴더의 메모, 원고 전체 목록(제목·글자 수만)
    // { stable: 잘 안 바뀌는 앞부분(지침·목록·폴더 메모) — 캐시됨, doc: 지금 문서의 커서 주변 }
    async getContext() {
      await flushAll();
      let out = '';
      const g = store.noteOf(null);
      const gt = g ? (await store.getText(g.id)).trim() : '';
      if (gt) out += `\n\n작가의 공통 지침 (모든 작업에서 항상 따를 것):\n<지침>\n${gt.slice(0, 40000)}\n</지침>`;
      const n = isGuide(store.get(ui.selected)) ? null : store.get(ui.selected);
      const outline = aiOutline(null, 400);
      out += `\n\n원고 전체 목록 (제목·글자 수·id, 본문은 read_document로 읽기):\n<목록>\n${outline}\n</목록>`;
      if (!n || n.deleted) return { stable: out, doc: '' };
      const chain = []; for (let p = store.get(n.parentId); p; p = store.get(p.parentId)) chain.unshift(p);
      for (const f of [...chain, ...(n.type === 'folder' ? [n] : [])]) {
        const m = store.noteOf(f.id); if (!m) continue;
        const t = await store.getText(m.id); if (t.trim()) out += `\n\n"${f.title}"의 메모 (작가가 적어 둔 작품 지침·설정):\n<메모>\n${t.slice(0, 30000)}\n</메모>`;
      }
      const path = [...chain.map(f => f.title), n.title].join(' > ');
      let doc;
      if (n.type === 'doc') {
        // 문서 전체 대신 커서 앞뒤만 (길수록 첫 글자가 늦어짐). 나머지는 AI가 read_document로 읽음
        const seg = ui.segs[0]?.loaded && ui.segs[0].id === n.id ? ui.segs[0] : null;
        const text = seg ? seg.get() : await store.getText(n.id);
        const cur = seg?.view ? seg.view.state.selection.main.head : 0, R = 4000;
        if (text.length <= R * 2.5) doc = `\n\n지금 작가가 보고 있는 문서: ${path} (id ${n.id}, 전체 ${fmt(text.length)}자)\n<원고>\n${text.slice(0, cur)}⟦커서⟧${text.slice(cur)}\n</원고>`;
        else {
          let a = Math.max(0, cur - R), b = Math.min(text.length, cur + R);
          const pa = text.lastIndexOf('\n', a); if (pa > a - 600) a = pa + 1;  // 문단 경계에 맞춤
          const pb = text.indexOf('\n', b); if (pb > 0 && pb < b + 600) b = pb;
          doc = `\n\n지금 작가가 보고 있는 문서: ${path} (id ${n.id}, 전체 ${fmt(text.length)}자). 아래는 커서 주변 ${fmt(a)}~${fmt(b)}자만 보여 줘요. 다른 부분이 필요하면 read_document(id, offset)로 읽으세요.\n<원고 일부>\n${text.slice(a, cur)}⟦커서⟧${text.slice(cur, b)}\n</원고 일부>`;
        }
      } else doc = `\n\n지금 작가가 보고 있는 것: 폴더 ${path} (id ${n.id}). 안의 문서는 필요할 때 read_document로 읽으세요.`;
      return { stable: out, doc };
    },
    insertAtCursor(t) {
      const seg = ui.focused || ui.segs[0];
      if (!seg || !seg.loaded) return;
      if (seg.view) { seg.view.dispatch({ ...seg.view.state.replaceSelection(t), scrollIntoView: true, userEvent: 'input.paste' }); seg.view.focus(); }
      else { seg.ta.setRangeText(t, seg.ta.selectionStart, seg.ta.selectionEnd, 'end'); seg.ta.dispatchEvent(new Event('input')); seg.ta.focus(); }
    },
  });
  sync.beforeRun = flushAll;
  sync.init();
  await sync.run();
  talk.resume?.();
  if (narrow() && !ui.selected) document.body.classList.add('side-open');
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // 새 버전은 설정 → 계정/동기화의 '업데이트 확인'에서 '업데이트 설치'를 눌러야만 적용 (분석·글쓰기 중 갑자기 새로고침되지 않게)
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
}
start();
addEventListener('load', () => setTimeout(resetViewport, 100));

// 테스트용
window.__writer = { store, sync, ui, flushAll, talkPop };
