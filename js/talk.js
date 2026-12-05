// Talk: 작품(맨 위 폴더)마다 인물과 메신저처럼 대화하는 탭.
//  - 목록: 인물 대화방 (얼굴 · 이름 · 마지막 말 · 시각 · 안 읽은 수). + 로 인물 추가 (이름 · 성별 · 참고할 원고 범위)
//  - 대화방: 위쪽 칩 'Talk' | 'Who is he/she?' / 'Who are they?'
//      Talk: 말풍선 대화. 인물은 Who is 정리 + 범위 안 원고 + 지난 대화 기억으로 그 인물답게 답함
//      Who is: 그 인물에 대한 줄글 정리 (드라이브 '작품/Talk/{이름}.txt' — 드라이브에서 직접 고쳐도 됨)
//  - 대화 기록은 드라이브 '작품/Talk/{이름} 대화.json' (기기끼리 메시지 단위로 합침, talkdata.js)
import { store } from './store.js';
import { sync } from './sync.js';
import { chatPrefs, swipe } from './chat.js';
import { parseChat, serializeChat, msgId } from './talkdata.js';
import { jo, groupDocs, parseMemo, serializeMemo, parseExtract, collectPeople, reasonOf, coverage, epKey, epLabel } from './talkbook.js';

const API = 'https://api.anthropic.com/v1/messages';
const KEEP_RECENT = 40;      // 원문 그대로 보내는 최근 메시지 수
const SUMMARIZE_AFTER = 30;  // 그보다 오래된 메시지가 이만큼 쌓이면 기억으로 줄임
const BOOK_BUDGET = 90000;   // 원고는 범위 끝에서부터 이 글자 수까지
// 답 길이 (인물 설정): 말풍선 최대 개수 · 토큰 상한 · 인물에게 주는 지시
export const LENGTHS = {
  short: { label: '짧게', bubbles: 3, tokens: 400, rule: '메신저답게 짧게 쓴다. 한두 문장. 말풍선은 한 번에 두 개까지.' },
  normal: { label: '보통', bubbles: 4, tokens: 900, rule: '메신저 대화처럼 쓰되 성의 있게 답한다. 보통 두세 문장에서 다섯 문장 정도. 말풍선은 한 번에 세 개까지.' },
  long: { label: '길게', bubbles: 6, tokens: 1800, rule: '마음먹고 길게 털어놓듯 쓴다. 장면과 기분을 구체적으로, 여러 문단으로. 말풍선은 한 번에 다섯 개까지.' },
};
const lenOf = c => LENGTHS[c?.len] || LENGTHS.normal;
const MAX_BUBBLES = 6;       // 길게 기준 상한 (인물별 상한은 LENGTHS)
// 받은 답을 말풍선으로: 빈 줄로 나누고, 같은 말 반복은 버리고, 최대 4개
export function splitBubbles(text, max = MAX_BUBBLES) {
  const all = text.split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
  // 한 답 안에서 되풀이된 말은 처음 것까지 모두 버림 (같은 말 반복은 엉뚱하게 이어 쓴 것)
  return all.filter(t => all.indexOf(t) === all.lastIndexOf(t)).slice(0, max);
}
// 받는 중에 같은 말이 다시 나오거나 말풍선이 너무 많아지면 멈출지
const runaway = (text, max = MAX_BUBBLES) => { const p = text.split(/\n\s*\n/).map(x => x.trim()).filter(Boolean); const done = p.slice(0, -1); return done.length > max || done.some((t, i) => done.indexOf(t) !== i); };

const STOP_ICON = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="5.5" y="5.5" width="9" height="9" rx="1.6"/></svg>';
const GENDERS = [['he', '남'], ['she', '여'], ['they', '???']];
// 길이 한도로 끊긴 답을 이어 받을 때 보내는 말과, 이어 붙이기 (앞부분을 다시 쓰면 겹친 만큼 잘라 냄)
export const CONTINUE = '앞의 답이 길이 제한으로 중간에 끊겼어. 끊긴 바로 다음 글자부터 이어서 써. 이미 쓴 내용은 다시 쓰지 말고, 인사나 설명 없이 이어지는 내용만.';
export function joinCont(out, part) {
  const a = out.trimEnd();
  let b = part.replace(/^\s*(?:\(?이어서\)?|계속)[:.…\s]*\n/, '');
  // 이어 쓰라고 해도 처음부터 다시 쓰는 경우: 끊긴 곳(a의 끝 40자)을 b 안에서 찾으면 그 뒤만, 못 찾으면 b가 a의 앞부분을 되풀이한 것이니 새 내용 없음
  const probe = a.slice(-40);
  if (probe.trim().length >= 15) { const at = b.indexOf(probe); if (at >= 0) return a + b.slice(at + probe.length); }
  const head = b.trimStart().slice(0, 30);
  if (head.length >= 15 && a.includes(head)) return a;
  // b의 앞부분이 a의 끝과 겹치면(앞 문장을 다시 쓴 경우) 겹친 만큼 버림
  const tail = a.slice(-400);
  for (let n = Math.min(tail.length, b.length); n >= 8; n--) {
    if (tail.endsWith(b.slice(0, n))) { b = b.slice(n); break; }
  }
  // 줄 경계에서 끊겼으면 줄바꿈을 살림
  const sep = /\n\s*$/.test(out) && !/^\s*\n/.test(b) ? '\n' : '';
  return a + sep + b;
}

export { jo };

export const whoLabel = g => (g === 'she' ? 'Who is she?' : g === 'they' ? 'Who are they?' : 'Who is he?');

// Lorelei 얼굴: 처음 필요할 때 한 번만 불러옴 (약 300KB)
let lorelei = null, loreleiLoading = null;
const svgCache = new Map();
function loadLorelei() {
  if (lorelei || loreleiLoading) return loreleiLoading;
  loreleiLoading = import('./vendor-avatar.js').then(m => { lorelei = m.loreleiSvg; }).catch(() => { loreleiLoading = null; });
  return loreleiLoading;
}
function faceUrl(seed) {
  if (!lorelei) return null;
  if (!svgCache.has(seed)) svgCache.set(seed, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(lorelei(seed)));
  return svgCache.get(seed);
}

export function initTalk(h) {
  const { el, $, svgEl, openMenu, closeMenu, modal, confirmBox, ask, segButtons, noteMiniEditor, workOf, openSettings } = h;
  const body = $('#talk-body'), title = $('#talk-title'), back = $('#talk-back'), addBtn = $('#talk-add'), setBtn = $('#talk-set');
  let room = null;           // 열린 인물 id (null이면 목록)
  let tab = 'talk';          // 대화방 안: 'talk' | 'who'
  let work = null;           // 지금 작품
  const busy = new Map();    // 인물 id → 답을 받는 중 { ctl, text }
  const failed = new Map();  // 인물 id → 마지막 실패 글
  let who = null;            // Who is 편집기 {ed, id, timer}
  const scans = new Map();   // 인물 id → 원고 정리 진행 { done, total }
  const scanErr = new Map(); // 인물 id → 원고 정리 실패 글

  /* ── 자료 ── */
  const talkFolder = w => w ? store.children(w, { notes: true }).find(n => n.talk && n.type === 'folder') : null;
  async function ensureFolder(w) {
    let f = talkFolder(w); if (f) return f;
    f = await store.create('folder', w, 'Talk'); f.talk = true; await store.save(f, { silent: true });
    return f;
  }
  const chatNodeOf = id => store.all().find(n => n.chatOf === id && !n.deleted);
  const chatCache = new Map(); // 대화 노드 id → { text, chat }
  async function getChat(c) {
    const node = chatNodeOf(c.id);
    if (!node) return parseChat('');
    const text = await store.getText(node.id);
    const hit = chatCache.get(node.id);
    if (hit && hit.text === text) return hit.chat;
    const chat = parseChat(text); chatCache.set(node.id, { text, chat });
    return chat;
  }
  async function putChat(c, chat) {
    let node = chatNodeOf(c.id);
    if (!node) {
      node = await store.create('doc', c.parentId, `${c.title} 대화`); node.chatOf = c.id; await store.save(node, { silent: true });
    }
    chat.character = c.title;
    const text = serializeChat(chat);
    chatCache.set(node.id, { text, chat });
    await store.setText(node.id, text);
    sync.soon(2000);
  }
  // 이야기: 범위의 시작 원고로 구분. 시작이 없거나 작품의 첫 회차면 '' (연재 본편). 단편·연작은 시작 원고가 달라 따로 묶임
  // s를 주면 그 이야기의 인물만
  const people = (w, s) => { const f = talkFolder(w); return f ? store.children(f.id, { notes: true }).filter(n => n.char && (s === undefined || storyOf(n) === s)) : []; };
  const seen = () => { try { return JSON.parse(localStorage.getItem('writer.talkSeen') || '{}'); } catch { return {}; } };
  const markSeen = (id, at) => { const s = seen(); if (!at || (s[id] && s[id] >= at)) return; s[id] = at; localStorage.setItem('writer.talkSeen', JSON.stringify(s)); };
  const docsOf = w => (w ? store.descendantsDocs(w) : []);
  // 참고 원고: 작품 폴더 바로 안의 문서 중 시작 ~ 끝 (하위 폴더 속 문서는 안 봄). 인물 노드 rfrom·rto (없으면 처음부터·끝까지)
  const workDocs = w => (w ? store.children(w).filter(n => n.type === 'doc') : []);
  const folderDocs = f => store.children(f).filter(n => n.type === 'doc');
  function storyKey(w, rfrom) {
    const d = rfrom && store.get(rfrom); if (!d || d.deleted) return '';
    return d.parentId === w && workDocs(w)[0]?.id === rfrom ? '' : rfrom;
  }
  const storyOf = n => storyKey(workOf(n.id), rangeOf(n).rfrom);
  // 작품 안의 이야기들 (인물·줄거리가 있는 것), 원고 순서대로 ('' 먼저)
  function stories(w) {
    const keys = new Set([...people(w).map(storyOf), ...plots(w).map(storyOf)]);
    const order = new Map(docsOf(w).map((d, i) => [d.id, i]));
    return [...keys].sort((a, b) => (a ? order.get(a) ?? 1e9 : -1) - (b ? order.get(b) ?? 1e9 : -1));
  }
  const storyName = (w, s) => { const p = plotOf(w, s); return p ? p.title.replace(/ 줄거리$/, '').replace(/ - (.+)까지의$/, '') : s ? docTitle(s) : store.get(w)?.title || ''; };
  function rangeOf(c) {
    // 1.8.1에서 체크로 고른 것 → 첫 문서 ~ 마지막 문서
    if (!c.rfrom && !c.rto) { try { const r = JSON.parse(localStorage.getItem('writer.talkRefs') || '{}')[c.id]; if (Array.isArray(r) && r.length) return { rfrom: r[0], rto: r.at(-1) }; } catch {} }
    return { rfrom: c.rfrom || null, rto: c.rto || null };
  }
  const pickedDocs = c => docsIn(workOf(c.id), rangeOf(c));
  // 시작 ~ 끝 버튼. 누르면 바로 아래에 스크롤 목록이 펼쳐지고, 하나 고르면 닫힘
  function rangePicker(w, init, onChange) {
    const val = { ...init };
    // 작품 바로 안의 문서, 그다음 하위 폴더마다 (폴더 이름을 머리줄로)
    const groups = []; groups.push({ f: w, name: '', docs: workDocs(w) });
    const walk = (pid, path) => { for (const n of store.children(pid)) if (n.type === 'folder') { const name = path ? `${path} / ${n.title}` : n.title; const ds = folderDocs(n.id); if (ds.length) groups.push({ f: n.id, name, docs: ds }); walk(n.id, name); } };
    walk(w, '');
    const folderOf = id => { const d = id && store.get(id); return d && !d.deleted ? d.parentId : w; };
    const docs = groups.flatMap(g => g.docs);
    const list = el('div', { class: 'talk-pick', role: 'listbox', hidden: '' });
    let open = null;
    const label = key => { const d = val[key] && store.get(val[key]); return d && !d.deleted ? d.title : key === 'rfrom' ? '처음부터' : '끝까지'; };
    const btn = key => el('button', { type: 'button', class: 'talk-range-btn', 'aria-haspopup': 'listbox', onclick: e => { e.stopPropagation(); toggle(key); } });
    const bFrom = btn('rfrom'), bTo = btn('rto');
    const check = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m4 8.4 2.6 2.6L12 5.4"/></svg>';
    const draw = () => {
      bFrom.textContent = label('rfrom'); bTo.textContent = label('rto');
      bFrom.classList.toggle('open', open === 'rfrom'); bTo.classList.toggle('open', open === 'rto');
      bFrom.setAttribute('aria-expanded', String(open === 'rfrom')); bTo.setAttribute('aria-expanded', String(open === 'rto'));
      list.hidden = !open; if (!open) return;
      const cur = val[open] || null;
      const pick = (k, id) => {
        const was = folderOf(val.rfrom); val[k] = id;
        // 다른 폴더(단편)의 원고를 시작으로 고르면 끝도 그 원고로 (한 편짜리가 기본). 끝은 시작과 같은 폴더 안에서만
        if (k === 'rfrom' && folderOf(id) !== was) { val.rto = id && folderOf(id) !== w ? id : null; onChange('rfrom', id); onChange('rto', val.rto); return; }
        onChange(k, id);
      };
      const row = (id, text) => { const on = id === cur; const b = el('button', { type: 'button', role: 'option', 'aria-selected': String(on), class: 'talk-pick-row' + (on ? ' on' : '') + (id ? '' : ' all'), onclick: e => { e.stopPropagation(); const k = open; open = null; pick(k, id); draw(); } }, el('span', { class: 'talk-pick-chk' }), el('span', { class: 'talk-pick-name', text })); b.firstChild.innerHTML = check; return b; };
      const shown = open === 'rto' ? groups.filter(g => g.f === folderOf(val.rfrom)) : groups;
      list.replaceChildren(row(null, open === 'rfrom' ? '처음부터' : '끝까지'), ...shown.flatMap(g => [g.name && open === 'rfrom' ? el('div', { class: 'talk-pick-group', text: g.name }) : null, ...g.docs.map(d => row(d.id, d.title))].filter(Boolean)));
      if (!docs.length) list.append(el('p', { class: 'talk-pick-empty', text: '작품 안에 문서가 없어요.' }));
      requestAnimationFrame(() => list.querySelector('.on')?.scrollIntoView({ block: 'nearest' }));
    };
    const toggle = key => { open = open === key ? null : key; draw(); };
    draw();
    return { row: [bFrom, el('span', { class: 'talk-range-sep', text: '~' }), bTo], list };
  }
  const docTitle = id => store.get(id)?.title || '';

  /* ── 얼굴 ── */
  function face(c, size = 40) {
    const s = el('span', { class: 'talk-av', 'aria-hidden': 'true', style: `width:${size}px;height:${size}px` });
    const draw = () => { const u = faceUrl(c.seed || c.id); if (u) s.replaceChildren(el('img', { src: u, alt: '', width: String(size), height: String(size), decoding: 'async' })); };
    s.textContent = [...(c.title || '?')][0];
    if (lorelei) draw(); else loadLorelei()?.then(draw);
    return s;
  }

  /* ── 시각 ── */
  const hm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  function when(at) {
    const d = new Date(at); if (isNaN(d)) return '';
    const now = new Date(), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 864e5);
    return diff === 0 ? hm(d) : diff === 1 ? '어제' : `${d.getMonth() + 1}.${d.getDate()}`;
  }

  /* ── 그리기 ── */
  async function render() {
    work = workOf();
    if (room && (!store.get(room) || store.get(room).deleted || workOf(room) !== work)) room = null;
    back.hidden = !room; addBtn.hidden = !!room || !work; setBtn.hidden = !room;
    h.roomChanged?.(room); // 휴대폰: 대화방에 들어가고 나올 때 뒤로가기 기록
    $('#talk').classList.toggle('in-room', !!room); // AI 탭처럼: 대화방 안에선 'Talk' 대신 ‹ 제목
    title.replaceChildren();
    if (room && store.get(room).tk === 'plot') { // 줄거리: ‹ 줄거리 · 설정
      title.replaceChildren(el('span', { class: 'talk-title-plain', text: '줄거리' }));
      return renderPlot(store.get(room));
    }
    if (room) await renderRoom(); else await renderList();
  }

  async function renderList() {
    saveWho(true); who = null;
    body.className = 'talk-body is-list';
    if (!work) { body.replaceChildren(el('p', { class: 'syn-empty', text: '작품 폴더 안의 문서를 열면 그 작품의 인물이 보여요.' })); return; }
    const w = work, list = people(w), v = anaView(w), top = v ? el('div', { class: 'talk-banner talk-list-banner' + (v.bad ? ' bad' : ''), role: 'status' }, ...viewEls(v)) : null; // 원고 분석 진행은 여기에도 (줄거리 줄은 Character Profile에)
    if (w !== work || room) return;
    if (!list.length) {
      body.replaceChildren(...[top, el('p', { class: 'syn-empty talk-list-empty', text: '아직 인물이 없어요. 위의 + 를 눌러 인물을 추가하세요.' })].filter(Boolean));
      return;
    }
    const s = seen();
    const rows = await Promise.all(list.map(async c => {
      const chat = await getChat(c), last = chat.messages.filter(m => m.from !== 'sys').at(-1);
      const unread = chat.messages.filter(m => m.from === 'char' && (!s[c.id] || m.at > s[c.id])).length;
      let preview = last ? last.text : '';
      if (!preview) { const t = (await store.getText(c.id)).split('\n').map(x => x.trim()).find(x => /^-\s*\S/.test(x)); preview = t ? t.replace(/^-\s*/, '') : '대화를 시작해 보세요'; }
      const isBusy = busy.has(c.id);
      const wrap = el('div', { class: 'chat-sess-wrap talk-swipe' });
      return { c, at: last?.at || new Date(c.createdAt || 0).toISOString(), wrap, node: el('button', { type: 'button', class: 'talk-row', 'aria-label': `${c.title}와(과) 대화`, onclick: () => { if (!swipe.consumeClick(wrap)) openRoom(c.id); } },
        face(c, 44),
        el('span', { class: 'talk-row-main' },
          el('span', { class: 'talk-row-top' }, el('b', { class: 'talk-name', text: c.title }), el('span', { class: 'talk-when', text: last ? when(last.at) : '' })),
          el('span', { class: 'talk-row-bot' }, el('span', { class: 'talk-prev' + (isBusy ? ' typing' : '') + (last ? '' : ' none'), text: isBusy ? '입력 중…' : preview }),
            unread ? el('span', { class: 'talk-badge', text: String(unread), 'aria-label': `안 읽은 메시지 ${unread}개` }) : null))) };
    }));
    rows.sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : 0));
    if (w !== work || room) return;
    // AI 대화 목록처럼: 왼쪽으로 밀면 오른쪽에 '삭제' (인물·Who is·대화가 휴지통으로, 되살릴 수 있음)
    for (const r of rows) {
      const del = el('button', { type: 'button', class: 'chat-sess-del', text: '삭제', tabindex: '-1', 'aria-label': `${r.c.title} 삭제` });
      del.onclick = () => {
        r.wrap.style.height = r.wrap.offsetHeight + 'px'; r.wrap.offsetHeight;
        r.wrap.classList.add('removing'); r.wrap.style.height = '0px';
        setTimeout(async () => { busy.get(r.c.id)?.ctl.abort(); scans.get(r.c.id)?.ctl.abort(); await store.remove(r.c.id); sync.soon(1000); renderList(); renderProfile(); }, 220);
      };
      r.wrap.append(del, r.node); swipe.attach(r.wrap, r.node);
    }
    // 이야기가 여럿(단편·연작)이면 이야기별로 묶음. 하나면 지금처럼 한 목록
    const ss = stories(w);
    const parts = ss.length > 1 ? ss.flatMap(st => { const rs = rows.filter(r => storyOf(r.c) === st); return rs.length ? [el('div', { class: 'talk-story-head', text: storyName(w, st) }), ...rs.map(r => r.wrap)] : []; }) : rows.map(r => r.wrap);
    body.replaceChildren(...[top, ...parts].filter(Boolean));
  }

  async function renderRoom() {
    const c = store.get(room);
    // 머리줄: ‹ (목록) · 이름 ⌄ (누르면 인물 메뉴)
    const nameBtn = el('button', { type: 'button', class: 'talk-title-btn', 'aria-label': `${c.title} 메뉴` }, el('span', { text: c.title }), svgEl(h.SVG.chev, 'talk-title-chev'));
    nameBtn.onclick = e => { e.stopPropagation(); roomMenu(nameBtn, c); };
    title.replaceChildren(nameBtn);
    // 칩: Talk | Who is …?
    const chip = (id, label) => el('button', { type: 'button', class: 'talk-chip' + (tab === id ? ' on' : ''), 'aria-pressed': String(tab === id), text: label, onclick: () => { if (tab === id) return; saveWho(true); tab = id; render(); } });
    const chips = el('div', { class: 'talk-chips', role: 'group', 'aria-label': '대화방 보기' }, chip('talk', 'Talk'), chip('who', whoLabel(c.gender)));
    if (tab === 'who') return renderWho(c, chips);
    saveWho(true); who = null;
    body.className = 'talk-body is-room';
    const log = el('div', { class: 'talk-log', role: 'log', 'aria-live': 'polite' });
    const input = el('textarea', { class: 'talk-input', rows: '1', placeholder: `${c.title}에게 보내기`, autocapitalize: 'off', spellcheck: 'false', 'aria-label': '보낼 말' });
    const send = el('button', { type: 'button', class: 'icon talk-send', title: '보내기', 'aria-label': '보내기' });
    send.innerHTML = busy.has(c.id) ? STOP_ICON : $('#chat-send').innerHTML;
    const draftKey = 'writer.talkDraft.' + c.id;
    input.value = sessionStorage.getItem(draftKey) || '';
    const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; send.classList.toggle('go', !!input.value.trim() || busy.has(c.id)); };
    input.addEventListener('input', () => { sessionStorage.setItem(draftKey, input.value); grow(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); sendMsg(c, input); }
    });
    send.onclick = () => (busy.has(c.id) ? busy.get(c.id).ctl.abort() : sendMsg(c, input));
    body.replaceChildren(chips, log, el('div', { class: 'talk-input-row' }, input, send));
    await drawLog(c, log);
    requestAnimationFrame(grow);
  }

  // 말풍선: 인물의 연달은 말풍선 중 첫 번째 옆에만 얼굴
  async function drawLog(c, log = body.querySelector('.talk-log')) {
    if (!log) return;
    const chat = await getChat(c);
    const frag = document.createDocumentFragment();
    let prev = null, lastDay = '';
    const add = (from, text, cls = '') => {
      const me = from === 'me';
      const row = el('div', { class: `talk-msg ${me ? 'me' : 'them'} ${cls}`.trim() });
      if (!me) row.append(prev === 'char' ? el('span', { class: 'talk-av-gap' }) : face(c, 30));
      row.append(el('div', { class: 'talk-bub', text }));
      prev = from; frag.append(row); return row;
    };
    const banner = await scanBanner(c); if (banner) frag.append(banner);
    if (chat.memory && chat.messages.length > KEEP_RECENT) frag.append(el('div', { class: 'talk-sys', text: '더 앞의 대화는 줄여서 기억하고 있어요' }));
    for (const m of chat.messages) {
      const d = new Date(m.at), day = isNaN(d) ? '' : `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
      if (day && day !== lastDay) { frag.append(el('div', { class: 'talk-sys', text: day })); lastDay = day; prev = null; }
      if (m.from === 'sys') { frag.append(el('div', { class: 'talk-sys', text: m.text })); prev = null; continue; }
      const row = add(m.from, m.text);
      row.append(el('span', { class: 'talk-time', text: hm(d) }));
    }
    const b = busy.get(c.id);
    if (b) {
      const parts = splitBubbles(b.text, lenOf(c).bubbles);
      if (parts.length) parts.forEach(t => add('char', t, 'live'));
      else { const row = el('div', { class: 'talk-msg them' }, prev === 'char' ? el('span', { class: 'talk-av-gap' }) : face(c, 30), el('div', { class: 'talk-typing', 'aria-label': '입력 중' }, el('i'), el('i'), el('i'))); frag.append(row); }
    }
    const f = failed.get(c.id);
    // 실패: 이유 + 다시 받기. 받다가 끊긴 답은 남겨 두고(사라지지 않게), 다시 받기를 누르면 그 조각을 지우고 새로 받음
    if (f && !b) frag.append(el('div', { class: 'talk-fail' }, el('span', { text: f.msg || f }), el('button', { type: 'button', class: 'inline-ok', text: '다시 받기', onclick: async () => {
      failed.delete(c.id);
      if (f.ids) { const fresh = await getChat(c); fresh.messages = fresh.messages.filter(m => !f.ids.includes(m.id)); await putChat(c, fresh); }
      reply(c, { opener: !chat.messages.length });
    } })));
    if (!chat.messages.length && !b) frag.append(el('p', { class: 'syn-empty talk-hint', text: scans.has(c.id) && savedScan(c.id)?.greet
      ? `정리가 끝나면 ${jo(c.title, '이', '가')} 먼저 인사해요. 그 전에 말을 걸어도 돼요.`
      : `${c.title}에게 말을 걸어 보세요. ${whoLabel(c.gender)}에 정리한 내용과 참고 원고를 바탕으로 ${c.title}답게 대답해요.` }));
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40 || !log.childElementCount;
    log.replaceChildren(frag);
    if (stick) log.scrollTop = log.scrollHeight;
    const last = chat.messages.at(-1);
    if (last && room === c.id && tab === 'talk') markSeen(c.id, last.at);
  }

  function renderWho(c, chips) {
    body.className = 'talk-body is-who'; // 참고 원고 범위는 머리줄 설정 아이콘에서
    if (!who || who.id !== c.id) {
      saveWho(true);
      const ed = noteMiniEditor(`${c.title} 정리`);
      // 비어 있을 때만 보이는 안내 (편집기와 같이 한 번만 만듦)
      const hint = el('p', { class: 'syn-empty talk-who-hint', text: `${c.title}의 성격, 말투, 과거, 관계, 비밀 같은 것을 줄글로 정리해 두세요. 대화할 때 이 내용을 바탕으로 대답해요.` });
      const me = who = { ed, hint, id: c.id, timer: null, loaded: false };
      ed.addEventListener('input', () => { clearTimeout(me.timer); me.timer = setTimeout(() => saveWho(), 700); if (me.status && !scanView(c)) me.status.hidden = !!ed.value.trim(); });
      ed.addEventListener('blur', () => saveWho());
      store.getText(c.id).then(t => { if (who === me) { ed.value = t; me.loaded = true; hint.hidden = !!t.trim(); scanStatus(c); } });
    }
    who.status ||= el('div', { class: 'talk-scan', role: 'status' });
    scanStatus(c);
    body.replaceChildren(chips, who.status, who.hint, el('div', { class: 'talk-who-ed' }, who.ed.dom));
  }
  async function saveWho(now = false) {
    if (!who || !who.loaded) return;
    clearTimeout(who.timer);
    const c = store.get(who.id); if (!c) return;
    const v = who.ed.value;
    if (v === await store.getText(c.id)) return;
    await store.setText(c.id, v); sync.soon(now ? 500 : 2000);
  }
  async function setRange(c, key, id) {
    c[key] = id; await store.save(c, { silent: true }); sync.soon(1500);
  }

  /* ── 인물 설정 (머리줄 설정 아이콘): 성별 · 참고 원고 · 얼굴 ── */
  function settingsPop(c) {
    const pop = el('div', { class: 'talk-set-pop' });
    const draw = () => {
      const pick = rangePicker(workOf(c.id), rangeOf(c), async (key, id) => { const r = rangeOf(c); r[key] = id; Object.assign(c, r); await store.save(c, { silent: true }); sync.soon(1500); });
      const faceBtn = el('button', { type: 'button', class: 'talk-face-btn', 'aria-label': '다른 얼굴' }, face(c, 36), el('span', { text: '다른 얼굴' }));
      faceBtn.onclick = async e => { e.stopPropagation(); c.seed = c.id + '-' + Math.random().toString(36).slice(2, 7); await store.save(c, { silent: true }); sync.soon(1500); draw(); };
      pop.replaceChildren(
        el('div', { class: 'talk-set-title', text: `${c.title} 설정` }),
        el('div', { class: 'talk-set-row' }, el('span', { class: 'talk-range-lbl', text: '성별' }),
          segButtons(GENDERS, c.gender || 'he', async v => { c.gender = v; await store.save(c, { silent: true }); sync.soon(1500); const chip = body.querySelectorAll('.talk-chip')[1]; if (chip) chip.textContent = whoLabel(v); })),
        el('div', { class: 'talk-set-row' }, el('span', { class: 'talk-range-lbl', text: '답 길이' }),
          segButtons(Object.entries(LENGTHS).map(([k, v]) => [k, v.label]), c.len || 'normal', async v => { c.len = v; await store.save(c, { silent: true }); sync.soon(1500); })),
        // 대화 모델: 설정대로(설정 → AI의 모델) 또는 이 인물만 따로 (중요한 인물은 Opus 등)
        el('div', { class: 'talk-set-row' }, el('span', { class: 'talk-range-lbl', text: '모델' }),
          segButtons([['', '설정대로'], ['claude-sonnet-5-5', 'Sonnet'], ['claude-opus-5-5', 'Opus'], ['claude-haiku-5-5', 'Haiku']], c.model || '', async v => { c.model = v; await store.save(c, { silent: true }); sync.soon(1500); })),
        el('div', { class: 'talk-set-row' }, el('span', { class: 'talk-range-lbl', text: '참고 원고' }), ...pick.row),
        pick.list,
        el('p', { class: 'talk-set-desc', text: '이 범위의 원고를 읽고, 그 안에서 일어난 일만 아는 인물로 대답해요.' }),
        Object.assign(el('button', { type: 'button', class: 'talk-rescan', text: scans.has(c.id) ? '원고를 읽는 중…' : `원고에서 다시 정리 (${whoLabel(c.gender)})`, onclick: async e => {
          e.stopPropagation(); closeMenu();
          const has = (await store.getText(c.id)).trim();
          if (has && !(await confirmBox('원고에서 다시 정리할까요?', `지금 ${whoLabel(c.gender)}에 적힌 내용은 원고를 읽고 새로 정리한 내용으로 바뀌어요.`, '다시 정리'))) return;
          scanBook(c, { replace: true });
        } }), { disabled: scans.has(c.id) }),
        el('div', { class: 'talk-set-row' }, faceBtn));
    };
    draw();
    openMenu(setBtn, [pop]);
  }

  /* ── 인물 메뉴 (머리줄 이름을 누르면) ── */
  function roomMenu(anchor, c) {
    openMenu(anchor, [
      { label: '이름 바꾸기', run: async () => {
        const t = (await ask('이름 바꾸기', c.title))?.replace(/\s+/g, ' ').trim();
        if (!t || t === c.title) return;
        await store.rename(c.id, t);
        const cn = chatNodeOf(c.id); if (cn) { await store.rename(cn.id, `${t} 대화`); const chat = await getChat(c); await putChat(c, chat); }
        sync.soon(1000); render();
      } },
      { label: '대화 지우기', run: async () => {
        if (!(await confirmBox('대화를 지울까요?', `${jo(c.title, '과', '와')}의 대화가 모두 지워져요. ${whoLabel(c.gender)} 정리는 그대로 남아요.`, '지우기'))) return;
        const chat = await getChat(c); chat.messages = []; chat.memory = ''; chat.memoryUpTo = ''; chat.memoryAt = 0; chat.cleared = Date.now();
        await putChat(c, chat); render();
      } },
      '-',
      { label: '인물 삭제', danger: true, run: async () => {
        if (!(await confirmBox(`‘${c.title}’${jo(c.title, '을', '를').slice(c.title.length)} 삭제할까요?`, `${whoLabel(c.gender)} 정리와 대화가 휴지통으로 가요. 휴지통에서 되살릴 수 있어요.`, '삭제'))) return;
        busy.get(c.id)?.ctl.abort(); scans.get(c.id)?.ctl.abort();
        await store.remove(c.id); sync.soon(1000); room = null; render();
      } },
    ]);
  }

  /* ── 인물 추가 ── */
  async function addPerson() {
    work = workOf(); if (!work) return;
    let gender = 'he', range = { rfrom: null, rto: null };
    const inp = el('input', { type: 'text', placeholder: '이름', autocomplete: 'off', spellcheck: 'false', maxlength: '30', 'aria-label': '인물 이름' });
    const msg = el('p', { class: 'set-sheet-msg', hidden: '' });
    const res = await modal(done => {
      const ok = () => {
        const v = inp.value.replace(/\s+/g, ' ').trim();
        if (!v) { inp.focus(); return; }
        if (people(work).some(c => c.title === v)) { msg.hidden = false; msg.className = 'set-sheet-msg bad'; msg.textContent = '이미 있는 인물이에요.'; return; }
        done({ name: v, gender, range });
      };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ok(); } });
      setTimeout(() => inp.focus(), 50);
      const pick = rangePicker(work, range, (key, id) => { range[key] = id; });
      // 제목 오른쪽 끝: 캐릭터 자동 추가 (원고를 읽고 추천 → 범위 고르는 창으로)
      const auto = el('button', { type: 'button', class: 'inline-ok talk-auto', text: '캐릭터 자동 추가', onclick: () => { done(null); setTimeout(() => findDialog(work), 60); } });
      return [el('div', { class: 'talk-add-head' }, el('h3', { text: '인물 추가' }), auto),
        el('p', { class: 'modal-desc', text: `‘${store.get(work).title}’의 Talk에 대화방이 생겨요.` }),
        el('div', { class: 'inline-field' }, inp, el('button', { type: 'button', class: 'inline-ok', text: '확인', onclick: ok })), msg,
        el('div', { class: 'talk-add-row' }, el('span', { class: 'talk-range-lbl', text: '성별' }), segButtons(GENDERS, gender, v => { gender = v; })),
        el('div', { class: 'talk-add-row' }, el('span', { class: 'talk-range-lbl', text: '참고 원고' }), ...pick.row),
        pick.list,
        el('p', { class: 'modal-desc talk-add-desc', text: '이 범위의 원고를 읽고 인물을 정리해요. 대화할 때도 그 안에서 일어난 일만 아는 인물로 대답해요.' }),
      ];
    });
    if (!res) return;
    const f = await ensureFolder(work);
    const c = await store.create('doc', f.id, res.name);
    Object.assign(c, { char: true, gender: res.gender, seed: '', rfrom: res.range.rfrom, rto: res.range.rto });
    await store.save(c, { silent: true });
    sync.soon(1000);
    room = c.id; tab = 'talk'; // 대화창부터 (정리 진행은 대화창 위 띠에)
    h.showPanel();
    render();
    scanBook(c, { greet: true }); // 범위 원고를 끝까지 읽고 Who is에 정리한 뒤, 인물이 먼저 자기소개를 하며 말을 걺
  }

  async function openRoom(id) {
    anaWarn.delete(workOf(id)); // '정리하지 못한 인물' 안내는 대화방을 열면 거둠
    h.showPanel?.(); // Talk 창이 닫혀 있으면 열고 (폴더 메모의 줄거리·인물 팝업에서 올 때)
    room = id; tab = 'talk'; await render();
    const c = store.get(id);
    if (c?.hello) { delete c.hello; await store.save(c, { silent: true }); if ((await store.getText(c.id)).trim()) opener(c); } // '원고에서 인물 찾기'로 만든 인물: 대화방을 처음 열 때 먼저 인사
  }

  /* ── 원고에서 인물 정리: 범위 원고를 끝까지 읽고 Who is에 외모·성격·말투·관계 ──
     원고가 길면 나눠 읽어 사실을 모은 뒤 합침. 정리 칸이 비어 있을 때만 채움 (다시 정리는 바꿈) */
  const SCAN_CHUNK = 60000; // 조각이 작을수록 한 번에 뽑는 양이 줄어 길이 한도에 덜 걸리고 빨리 끝남 (1.9.4: 120k → 60k)
  const SCAN_PAR = 3;       // 인물 한 명 정리: 조각을 동시에 몇 개까지 읽을지
  const READ_PAR = 8;       // 원고에서 인물 찾기: 묶음을 동시에 몇 개까지 읽을지 (분당 입력 한도는 넉넉함)
  const WRITE_PAR = 9;      // 줄거리 + 인물 8명 정리를 한 번에
  const ANA_MODEL = 'claude-sonnet-5-5'; // 원고 읽기·정리는 설정의 대화 모델과 상관없이 Sonnet (Opus는 느리고 비쌈)
  const rangeDocs = async c => pickedDocs(c);
  // 중간에 끊겨도 이어서: 조각마다 모은 내용을 기기에 남겨 둠 (원고가 바뀌었으면 처음부터). notes[k]가 null이면 아직 안 읽은 조각
  const scanKey = id => 'writer.talkScan.' + id;
  const savedScan = id => { try { return JSON.parse(localStorage.getItem(scanKey(id)) || 'null'); } catch { return null; } };
  const doneOf = s => (s?.notes || []).filter(n => n != null).length;
  const wait = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); no(new DOMException('', 'AbortError')); }, { once: true }); });
  const visible = () => document.hidden ? new Promise(ok => document.addEventListener('visibilitychange', function f() { if (!document.hidden) { document.removeEventListener('visibilitychange', f); ok(); } })) : null;
  // 정리하는 동안 화면이 꺼지지 않게 (꺼지거나 앱을 벗어나면 연결이 끊김). 되돌아오면 다시 잡음
  function keepAwake() {
    let lock = null, on = true;
    const take = () => { if (on && !document.hidden && navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { if (on) lock = l; else l.release(); }).catch(() => {}); };
    const vis = () => { if (!document.hidden) take(); };
    document.addEventListener('visibilitychange', vis); take();
    return () => { on = false; document.removeEventListener('visibilitychange', vis); lock?.release().catch(() => {}); };
  }
  // 긴 요청 도우미: state { got, retry, ctl }에 진행을 적음
  //  - 서버가 붐비거나(429·5xx) 연결이 끊기면 잠시 뒤 다시 (앱을 벗어나 끊겼으면 돌아올 때까지 기다렸다가)
  //  - 길이 한도(max_tokens)에 걸려 잘리면 끊긴 답 + '이어 써' 사용자 메시지로 이어 받음 (최신 모델은 prefill을 400으로 거절)
  //  - 원고는 캐시해 두어, 이어 받을 때 다시 읽는 값이 거의 들지 않게 함
  // 걸린 시간 · 남은 시간: 묶음 하나 읽는 데·하나 정리하는 데 걸린 시간을 재서 남은 일에 곱함.
  //  처음엔 이 기기에서 지난번에 잰 속도(없으면 기본값)로, 하나라도 끝나면 이번에 잰 속도로
  const SPEED_KEY = 'writer.talkSpeed';
  const speeds = () => { try { return { read: 90000, write: 45000, ...JSON.parse(localStorage.getItem(SPEED_KEY) || '{}') }; } catch { return { read: 90000, write: 45000 }; } };
  const avg = a => (a?.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  function keepSpeeds(st) {
    const sp = speeds(), r = avg(st.dReads), w = avg(st.dWrites);
    if (r) sp.read = Math.round(sp.read * 0.3 + r * 0.7);
    if (w) sp.write = Math.round(sp.write * 0.3 + w * 0.7);
    localStorage.setItem(SPEED_KEY, JSON.stringify({ read: sp.read, write: sp.write }));
  }
  const timing = (extra = {}) => ({ start: Date.now(), phaseStart: Date.now(), phaseNew: 0, dReads: [], dWrites: [], after: 1, ...extra });
  const nextPhase = (st, phase) => { st.phase = phase; st.phaseStart = Date.now(); st.phaseNew = 0; };
  const fmtTook = ms => { const t = Math.floor(ms / 1000); return t < 60 ? `${t}초` : `${Math.floor(t / 60)}분 ${t % 60}초`; };
  function leftMs(st) {
    const sp = speeds(), dr = avg(st.dReads) || sp.read, dw = avg(st.dWrites) || sp.write, now = Date.now();
    const rest = Math.max(0, st.total - st.done);
    // 이번 단계에서 하나라도 끝났으면 실제 처리 속도(동시에 읽는 것 포함)로, 아니면 한 번에 셋씩 × 하나 걸리는 시간
    // 동시에 돌리는 일(pool): 지금 도는 것 중 가장 늦게 끝날 것 + 아직 시작 못 한 것 × 한 번에 par개씩. (끝난 개수로 나누면 동시 처리를 무시해 몇 배로 부풀었음)
    const phaseLeft = (d) => {
      if (st.inflight) {
        const run = [...st.inflight].map(x => Math.max(d - (now - x.t0), d * 0.1));
        return (run.length ? Math.max(...run) : 0) + Math.ceil((st.queued || 0) / (st.par || SCAN_PAR)) * d;
      }
      return st.phaseNew ? rest * (now - st.phaseStart) / st.phaseNew : Math.max(Math.ceil(rest / (st.par || SCAN_PAR)) * d - (now - st.phaseStart), d * 0.2);
    };
    if (st.phase === 'read') return phaseLeft(dr) + st.after * dw;
    return phaseLeft(dw);
  }
  const fmtLeft = ms => (ms < 15000 ? '곧 끝나요' : ms < 60000 ? '1분 안쪽 남음' : `약 ${Math.ceil(ms / 60000)}분 남음`);
  const timeText = st => ` · ${fmtTook(Date.now() - st.start)} · ${st.retry || fmtLeft(leftMs(st))}`;
  // 1초마다 진행 줄의 시간만 바꿈 (줄을 통째로 다시 그리지 않음)
  function ticker(key, textOf) {
    const id = setInterval(() => { const t = textOf(); if (!t) return clearInterval(id); document.querySelectorAll(`[data-live="${key}"]`).forEach(e => { if (e.textContent !== t) e.textContent = t; }); }, 1000); // 끝났으면 스스로 멈춤
    return () => clearInterval(id);
  }
  function asker(state, redraw, tick, model) {
    const ctl = state.ctl;
    const retrying = async run => {
      for (let n = 0; ; n++) {
        try { const r = await run(); if (state.retry) { state.retry = ''; tick(); } return r; } catch (e) {
          if (e.name === 'AbortError' || !e.retry || n >= 4) throw e;
          const why = e.status === 429 ? '요청 몰림' : e.status === 529 || /붐벼/.test(e.message) ? '서버 혼잡' : e.status ? '서버 오류' : '연결 끊김';
          state.retry = `${why}, 다시 시도 중`; redraw();
          await visible(); await wait((e.after || [3, 8, 20, 40][n]) * 1000, ctl.signal);
        }
      }
    };
    const ask1 = async (system, user, tokens) => {
      if (!user?.trim()) return ''; // 빈 내용은 API가 400으로 거절함
      let out = '';
      for (let k = 0; k < 3; k++) {
        const msgs = [{ role: 'user', content: [{ type: 'text', text: user, cache_control: { type: 'ephemeral' } }] }];
        if (out) msgs.push({ role: 'assistant', content: out.trimEnd() }, { role: 'user', content: CONTINUE });
        let part = '';
        const stop = await retrying(() => { state.got -= part.length; part = ''; return stream([{ type: 'text', text: system }], msgs, ctl.signal, t => { part += t; state.got += t.length; tick(); }, tokens, model, true); });
        if (stop === 'refusal') throw new Error('Claude가 이 원고로는 정리를 거절했어요.');
        if (!out) { out = part; } else { const joined = joinCont(out, part); if (joined.length <= out.trimEnd().length) break; out = joined; } // 새로 이어진 게 없으면 그만
        if (stop !== 'max_tokens') break;
      }
      return out.trim();
    };
    // 일을 동시에 몇 개씩: 하나가 실패하면 나머지도 멈추고 그 이유를 던짐
    const pool = async (items, n, run) => {
      const todo = [...items];
      state.inflight = new Set(); state.queued = todo.length;
      const worker = async () => {
        while (todo.length && !ctl.signal.aborted) {
          const it = todo.shift(), tk = { t0: Date.now() }; state.queued = todo.length; state.inflight.add(tk);
          try { await run(it); } finally { state.inflight.delete(tk); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(n, todo.length) }, () => worker().catch(e => { ctl.abort(); throw e; })));
    };
    return { ask1, pool };
  }
  async function scanBook(c, { replace = false, resume = false, greet = false } = {}) {
    if (scans.has(c.id)) return;
    scanErr.delete(c.id);
    if (!chatPrefs.key()) { scanErr.set(c.id, '원고를 읽어 정리하려면 설정 → 연결 키에 Claude API 키가 필요해요.'); redrawScan(c); return; }
    const docs = await rangeDocs(c);
    const chunks = []; let cur = '';
    for (const d of docs) {
      const piece = `## ${d.title}\n${await store.getText(d.id)}\n\n`;
      if (cur && cur.length + piece.length > SCAN_CHUNK) { chunks.push(cur); cur = ''; }
      for (let i = 0; i < piece.length; i += SCAN_CHUNK) { const part = piece.slice(i, i + SCAN_CHUNK); if (cur.length + part.length > SCAN_CHUNK) { chunks.push(cur); cur = ''; } cur += part; }
    }
    if (cur.trim()) chunks.push(cur);
    if (!chunks.some(x => x.replace(/^## .*$/gm, '').trim())) { // 조용히 끝내지 않고 이유를 보여 줌
      scanErr.set(c.id, docs.length ? '참고 원고에 아직 내용이 없어요.' : '참고 원고 범위에 문서가 없어요. 설정에서 참고 원고를 골라 주세요.');
      redrawScan(c); return;
    }
    const name = c.title, sig = docs.map(d => d.id + ':' + (d.chars || 0)).join(',');
    let saved = savedScan(c.id);
    if (!resume || !saved || saved.sig !== sig || saved.total !== chunks.length) saved = { sig, total: chunks.length, notes: [], replace, greet };
    saved.notes = chunks.map((_, k) => saved.notes[k] ?? null);
    const ctl = new AbortController();
    const state = { done: doneOf(saved), total: chunks.length, phase: 'read', got: 0, retry: '', ctl, ...timing({ after: 1 }) };
    const stopTick = ticker('scan:' + c.id, () => scans.get(c.id) === state && scanLine(state));
    scans.set(c.id, state);
    let tickT = 0; const tick = () => { if (!tickT) tickT = setTimeout(() => { tickT = 0; if (scans.get(c.id) === state) redrawScan(c); }, 400); };
    redrawScan(c);
    const keep = () => localStorage.setItem(scanKey(c.id), JSON.stringify(saved));
    keep();
    const release = keepAwake();
    const { ask1 } = asker(state, () => redrawScan(c), tick, ANA_MODEL);
    try {
      // 1단계: 조각을 나눠(동시에 몇 개씩) 읽으며 이 인물에 대한 사실 모으기
      const todo = saved.notes.map((n, k) => (n == null ? k : -1)).filter(k => k >= 0);
      const worker = async () => {
        while (todo.length && !ctl.signal.aborted) {
          const k = todo.shift();
          const t0 = Date.now(), note = await ask1(EXTRACT(name), chunks[k], 6000);
          state.dReads.push(Date.now() - t0); state.phaseNew++;
          if (ctl.signal.aborted) return;
          saved.notes[k] = note; keep(); state.done++; tick();
        }
      };
      await Promise.all(Array.from({ length: Math.min(SCAN_PAR, todo.length) }, () => worker().catch(e => { ctl.abort(); throw e; }))); // 하나가 실패하면 나머지도 멈추고 그 이유를 보여 줌
      const useful = saved.notes.filter(n => n && !/^없음[.\s]*$/.test(n));
      if (!useful.length) { localStorage.removeItem(scanKey(c.id)); scanErr.set(c.id, `참고 원고에서 ‘${name}’${jo(name, '을', '를').slice(name.length)} 찾지 못했어요. 이름이 원고와 같은지, 참고 원고 범위가 맞는지 확인해 주세요.`); return; }
      // 2단계: 하나로 합쳐 정해진 모양으로 (조각이 하나여도 모양을 맞추려고 거침)
      nextPhase(state, 'compose'); state.done = 0; state.total = 1; redrawScan(c);
      const t1 = Date.now(), summary = await ask1(COMPOSE(name, c.gender), useful.map((n, i) => `# 부분 ${i + 1}\n${n}`).join('\n\n'), 8000);
      state.dWrites.push(Date.now() - t1); keepSpeeds(state);
      const text = cleanSummary(summary, name);
      if (!text) throw new Error('정리한 내용이 비어 있어요.');
      const now = (await store.getText(c.id)).trim();
      if (!now || saved.replace) await store.setText(c.id, keepAuthor(now, text));
      else await store.setText(c.id, `${now}\n\n— 원고에서 정리한 내용 —\n${text}`); // 그사이 직접 쓴 게 있으면 지우지 않고 뒤에 붙임
      localStorage.removeItem(scanKey(c.id));
      sync.soon(1000);
      if (who?.id === c.id) { const t = await store.getText(c.id); who.ed.value = t; who.loaded = true; who.hint.hidden = !!t.trim(); }
      if (greet || saved.greet) { scans.delete(c.id); opener(c); } // 새 인물: 정리가 끝나면 먼저 말을 걺
    } catch (e) {
      if (e.name !== 'AbortError') scanErr.set(c.id, `원고 정리가 ${state.total > 1 && state.phase === 'read' ? `${state.done}/${state.total}에서 ` : ''}멈췄어요. ${e.message || ''}`.trim());
    } finally { release(); stopTick(); clearTimeout(tickT); scans.delete(c.id); redrawScan(c); }
  }
  // 1단계 지시: 원고 조각에서 이 인물에 대한 사실 모으기
  const EXTRACT = name => [
    `소설 원고 조각에서 인물 ‘${name}’에 대해 알 수 있는 것만 뽑는다. 원고에 근거한 것만 쓰고 지어내지 않는다.`,
    `나중에 여러 조각을 합쳐 정리할 메모이므로 핵심만 짧게 쓴다. 한 줄은 한 문장 이내, 전체 60줄 이내. 같은 내용을 되풀이하지 않는다.`,
    `아래 항목 제목 아래에 "- "로 시작하는 줄로 적는다. 어느 회차인지는 ‘## 제목’을 보고 줄 끝에 [4화]처럼 붙인다.`,
    `기본(나이·연령대·학년·직업 등) / 외모 / 성격 / 말투(존댓말·반말을 누구에게 쓰는지, 말버릇, 어미) / 대사(${name}이(가) 실제로 한 말을 원문 그대로, 누구에게 한 말인지 함께, 말투가 잘 드러나는 것 최대 5개) / 관계(인물마다 관계, 지금 상태, 서로 부르는 호칭) / 속마음·비밀(서술로 드러난 것) / 변화(호칭·말투·관계·외모·성격이 바뀐 것과 언제부터인지)`,
    `${name}이(가) 이 조각에 나오지 않으면 "없음"이라고만 쓴다. 원고에 없는 항목은 비워 두고 "나오지 않음" 같은 말은 쓰지 않는다. 메모 말고 다른 말(인사, 설명, 질문)은 쓰지 않는다.`,
  ].join('\n');
  // 2단계 지시: 모은 것을 Who is 모양으로
  const WHO_FORM = name => [
    '모양:',
    '- 항목 제목을 한 줄로 쓰고, 그 아래에 "- "로 시작하는 줄로 쓴다. 마크다운 기호(#, **)는 쓰지 않는다. 내용이 없는 항목은 뺀다.',
    '- 항목은 이 다섯 개만, 이 순서로: 기본 / 외모 / 성격 / 말투 / 관계. 겪은 일·사건·줄거리는 쓰지 않는다 (줄거리는 따로 정리한다).',
    '- 정리 파일 내용만 쓴다. 첫 줄은 바로 "기본"으로 시작하고, 제목 줄이나 작가에게 하는 말·설명·질문은 앞뒤 어디에도 쓰지 않는다.',
    '- 짧게 요약한다. 한 줄은 짧은 한 문장. 예시나 근거가 된 장면은 붙이지 않는다.',
    '- 기본: 나이·학년·직업 등 2~3줄. 외모: 2~3줄.',
    '- 성격: 5줄 안쪽. 겉으로 드러나는 성격과 숨긴 속마음·비밀이 있으면 여기에 짧게 함께 쓴다.',
    `- 말투: 존댓말·반말을 누구에게 쓰는지, 말버릇, 어미를 5줄 안쪽으로 쓰고, 마지막에 "대표 대사" 줄 아래에 ${name}의 말투가 가장 잘 드러나는 실제 대사 5개 정도를 원문 그대로 따옴표에 넣는다. 누구에게 한 말인지만 짧게 붙인다.`,
    '- 관계: 인물마다 한 줄. 관계, 지금 상태, 서로 부르는 호칭.',
    '- 원고에 나오지 않는 것은 "나오지 않음"이라고 쓰지 말고 뺀다. 출처(몇 화에서)는 적지 않고 [4화] 같은 표시도 지운다.',
    '- 단, 이야기 중에 바뀐 것(호칭·관계 등)은 언제부터인지 문장으로 적는다. 예: "처음에는 유세린이라는 풀네임으로 부르다가 4화부터 세린이라고 부르기 시작".',
    '- 모은 내용이 부족하거나 중간에 끊겨 보여도 있는 것만으로 끝까지 정리한다. 더 보내 달라고 하지 않는다.',
  ];
  const COMPOSE = (name, g) => [
    `소설 인물 ‘${name}’에 대해 원고 여러 부분에서 모은 내용을 하나로 합쳐, 작가가 보고 고칠 인물 정리 파일을 쓴다. 지어내지 않는다. 겹치는 건 합치고, 앞뒤가 다르면 나중 것을 따른다.`,
    ...WHO_FORM(name),
  ].join('\n');
  // 이어서 분석할 때: 지금 정리(작가가 고쳤을 수 있음)에 새 회차에서 드러난 것만 보탬
  const MERGE = name => [
    `소설 인물 ‘${name}’의 정리 파일을 새 회차 내용으로 갱신한다. 지어내지 않는다.`,
    '‘지금 정리’는 작가가 직접 고쳤을 수 있으니 표현과 내용을 최대한 그대로 둔다. ‘새 회차에서 모은 내용’ 중 새로 드러난 사실만 알맞은 항목에 보태고, 바뀐 상태(관계·호칭·처지)는 새 내용에 맞게 고쳐 쓴다. 지금 정리에 정해진 항목 바깥 내용이 있어도 지우지 않는다.',
    ...WHO_FORM(name),
  ].join('\n');
  // 정리 결과를 줄글 파일에 맞게: 마크다운 기호(#, **)를 걷어 냄
  const HEADS = ['기본', '외모', '성격', '말투', '관계', '겪은 일', '속마음·비밀', '속마음', '비밀', '줄거리', '인물 관계'];
  function cleanSummary(t, name) {
    let lines = t.replace(/^#+\s*/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*[*•]\s+/gm, '- ').replace(/\s*\[(?:[^\]\n]{1,20}화|E[0-9A-Z]{2,6}|프롤로그|에필로그)\]/g, '').split('\n');
    const isHead = l => HEADS.includes(l.trim().replace(/[:：]$/, ''));
    const first = lines.findIndex(isHead); if (first > 0) lines = lines.slice(first); // 제목 줄 등 앞부분 버림
    const cut = lines.findIndex(l => /^\s*(-{3,}|—{2,}|_{3,})\s*$/.test(l)); if (cut > 0) lines = lines.slice(0, cut); // '---' 뒤 설명 버림
    lines = lines.filter(l => !/(원고에|원고에서|본문에)\s*(나오지|언급되지|드러나지|나와 있지)\s*않/.test(l)); // "나오지 않음" 줄
    // 항목별 줄 수 상한 (지시를 넘겨 써도 여기서 맞춤): 기본·외모 3, 성격 5, 말투 5 + 대표 대사 5
    const CAP = { 기본: 3, 외모: 3, 성격: 5, 말투: 5, '대표 대사': 5 };
    let headNow = '', used = 0;
    lines = lines.filter(l => {
      const t = l.trim().replace(/[:：]$/, '');
      if (isHead(l)) { headNow = t; used = 0; return true; }
      if (headNow === '말투' && /^-?\s*대표 대사\s*[:：]?$/.test(t)) { headNow = '대표 대사'; used = 0; return true; }
      const item = /^\s*[-•]/.test(l) || (headNow === '대표 대사' && /^\s*["“'‘]/.test(l)); // 대사는 따옴표로만 시작하기도 함
      if (!item || !(headNow in CAP)) return true;
      return ++used <= CAP[headNow];
    });
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  /* ── 원고에서 인물 찾기 · 줄거리 ──
     범위 원고를 한 번 읽어(6만 자 묶음, 동시에 셋) 묶음마다 등장·인물 사실·관계·줄거리를 메모로 남김 (Talk/분석 메모.json).
     메모를 합쳐 중요 인물 추천 → 고른 인물의 대화방과 Who is, 작품 줄거리 파일('{제목} - {회차}까지의 줄거리').
     회차가 늘면 '분석 이어서': 새로 생기거나 바뀐 묶음만 읽고, 줄거리는 다시 쓰고, Who is에는 새 사실만 보탬 */
  const ana = new Map();    // 작품 id → 분석 진행 { phase, done, total, got, retry, ctl }
  const anaErr = new Map(); // 작품 id → 실패 글
  const anaWarn = new Map(); // 작품 id → 끝났지만 일부 인물을 못 정리했을 때
  const lastRange = new Map(); // 작품 id → 마지막 분석의 범위 (실패 뒤 '다시 하기')
  const tkNode = (w, kind) => { const f = talkFolder(w); return f ? store.children(f.id, { notes: true }).find(n => n.tk === kind && !n.deleted) : null; };
  const plots = w => { const f = talkFolder(w); return f ? store.children(f.id, { notes: true }).filter(n => n.tk === 'plot' && !n.deleted) : []; };
  const plotOf = (w, s = '') => plots(w).find(p => storyOf(p) === s) || null;
  // '분석 이어서'의 범위: 본편은 끝까지 늘려서, 단편은 그 범위 그대로
  const moreOf = p => ({ range: { rfrom: p.rfrom || null, rto: storyOf(p) ? p.rto || null : null }, more: true });
  async function getMemo(w) { const n = tkNode(w, 'memo'); return parseMemo(n ? await store.getText(n.id) : ''); }
  async function putMemo(w, memo) {
    let n = tkNode(w, 'memo');
    if (!n) { const f = await ensureFolder(w); n = await store.create('doc', f.id, '분석 메모'); n.tk = 'memo'; await store.save(n, { silent: true }); }
    await store.setText(n.id, serializeMemo(memo)); sync.soon(3000);
  }
  // 범위 문서 (rfrom~rto, 없으면 처음부터·끝까지)
  function docsIn(w, { rfrom = null, rto = null } = {}) {
    const d0 = rfrom && store.get(rfrom), base = d0 && !d0.deleted ? d0.parentId : w; // 시작 원고가 있는 폴더 안에서
    const docs = base === w ? workDocs(w) : folderDocs(base);
    let i0 = rfrom ? docs.findIndex(d => d.id === rfrom) : 0, i1 = rto ? docs.findIndex(d => d.id === rto) : docs.length - 1;
    if (i0 < 0) i0 = 0; if (i1 < 0) i1 = docs.length - 1;
    if (i0 > i1) [i0, i1] = [i1, i0];
    return docs.slice(i0, i1 + 1);
  }
  // 범위 원고를 읽은 메모만 버림 (다른 이야기·회차 메모는 그대로)
  async function clearMemo(w, range) {
    const ids = new Set(docsIn(w, range).map(d => d.id)), memo = await getMemo(w);
    for (const [sig, g] of Object.entries(memo.groups)) if ((g.docs || sig.split(',').map(x => x.split(':')[0])).some(id => ids.has(id))) delete memo.groups[sig];
    await putMemo(w, memo);
  }
  async function textsOf(docs) { const texts = new Map(); for (const d of docs) texts.set(d.id, await store.getText(d.id)); return texts; }
  const lensOf = texts => new Map([...texts].map(([id, t]) => [id, (t || '').length]));
  // 아직 안 읽었거나 바뀐 회차 수 (줄거리 범위 시작 ~ 지금 마지막 회차)
  async function newEpisodes(w, s = '') {
    const p = plotOf(w, s); if (!p) return 0;
    const docs = docsIn(w, moreOf(p).range), texts = await textsOf(docs);
    return coverage(await getMemo(w), docs.filter(d => (texts.get(d.id) || '').trim()), lensOf(texts)).missing.length;
  }
  const ANALYZE = () => [
    '소설 원고 일부를 읽고, 나중에 작품 전체 인물 정리와 줄거리를 만들 메모를 쓴다. 원고에 근거한 것만 쓰고 지어내지 않는다.',
    '아래 네 부분을 이 제목 그대로, 이 순서로 쓴다. 메모 말고 다른 말(인사, 설명, 질문)은 쓰지 않는다. 마크다운 기호는 쓰지 않는다.',
    '[등장]',
    '- 회차마다 나온 인물을 한 줄씩: 회차 | 이름 | 비중 | 대사 | 시점',
    '- 회차: ‘## [E3K9A] 제목’ 줄의 대괄호 속 표시(예: E3K9A)를 그대로 옮겨 쓴다. 제목이나 "1화"로 바꿔 쓰지 않는다. 이름: 원고에서 쓰는 가장 완전한 이름(성까지 알면 성까지). 괄호 설명은 붙이지 않는다.',
    '- 그 회차에 나오는 인물은 주인공·주요 인물을 빠짐없이 모두 적는다. 회차마다 따로 적는다.',
    '- 비중: 중심(그 회차 사건을 끌고 감) / 주요 / 조연 / 배경(지나가는 인물) / 언급(직접 나오지 않고 말로만 나옴) 중 하나.',
    '- 대사: 많음 / 보통 / 적음 / 없음 중 하나. 시점: 그 회차가 그 인물의 눈으로 서술되면 "시점", 아니면 비움.',
    '[인물]',
    '- 비중이 조연 이상인 인물만. 인물마다 머리줄: @ 이름 | 부르는 이름: (원고에서 주로 불리는 짧은 이름) | 다른 이름: (별명·호칭, 쉼표로) | 성별: 남 / 여 / ?',
    '- 그 아래 "- "로 시작하는 짧은 줄로, 이 부분에서 알 수 있는 사실만: 나이·직업 등 기본, 외모, 성격, 말투(존댓말·반말, 말버릇), 속마음·비밀, 말투가 잘 드러나는 실제 대사(원문 그대로, 누구에게 한 말인지, 인물마다 최대 3개). 줄 끝에 [E3K9A]처럼 회차 표시.',
    '- 인물마다 8줄 이내. 같은 내용을 되풀이하지 않는다.',
    '[관계]',
    '- 한 줄에 하나: 이름 → 이름 | 관계·지금 상태·부르는 호칭·감정 [E3K9A]. 서로 같으면 ↔. 바뀐 것은 언제부터인지. 누가 무엇을 모르는지(비밀을 누가 아는지)도 여기에.',
    '[줄거리]',
    '- 회차마다 한 줄: E3K9A: 그 회차에 일어난 중요한 일을 두세 문장으로.',
  ].join('\n');
  const PLOT = (title, last) => [
    `소설 ‘${title}’의 ‘${last}’까지 줄거리 파일을 쓴다. 회차별 줄거리 메모와 인물 관계 메모를 하나로 정리한다. 지어내지 않는다. 앞뒤가 다르면 나중 것을 따른다.`,
    '모양 (이 두 항목만, 이 순서로. 마크다운 기호(#, **)는 쓰지 않는다. 제목 줄이나 작가에게 하는 말은 쓰지 않는다):',
    '줄거리',
    '- 시간 순서대로 이어지는 줄글 여러 문단. 회차별 목록으로 쓰지 않는다. 큰 흐름이 바뀌는 곳에서만 "9화에서"처럼 회차를 적는다. 전체 한글 6000자 안쪽.',
    '인물 관계',
    '- 두 사람씩 짝지어 쓴다. 짝마다 첫 줄은 "이름 ↔ 이름" (부르는 이름으로), 그 아래 "- "로 시작하는 줄:',
    '  - 지금: 마지막 회차 기준 관계 상태 (가장 먼저)',
    '  - 흐름: 어떻게 여기까지 왔는지 한두 문장. 바뀐 시점에만 회차',
    '  - 호칭: 서로 부르는 말. 방향이 다르면 "지아 → 세린 "세린아" / 세린 → 지아 "윤지아"였다가 6화부터 "지아야""처럼',
    '  - 속마음: 원고에 드러난 것만. 한쪽만 드러났으면 그쪽만',
    '  - 아는 것: 비밀이나 사건을 누가 알고 누가 모르는지 (있을 때만)',
    '- 원고에 나오지 않는 줄은 쓰지 않는다 ("나오지 않음" 금지). 주요 인물 목록에 있는 인물들 사이의 짝을 먼저, 원고에서 실제로 엮인 짝만.',
  ].join('\n');
  function cleanPlot(t) {
    let lines = t.replace(/^#+\s*/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*[*•]\s+/gm, '- ').split('\n');
    const first = lines.findIndex(l => /^\s*줄거리\s*[:：]?\s*$/.test(l)); if (first > 0) lines = lines.slice(first);
    const cut = lines.findIndex(l => /^\s*(-{3,}|—{2,}|_{3,})\s*$/.test(l)); if (cut > 0) lines = lines.slice(0, cut);
    lines = lines.filter(l => !/(원고에|원고에서|본문에)\s*(나오지|언급되지|드러나지|나와 있지)\s*않/.test(l));
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  // 메모에 이미 읽힌 회차 ('문서id:글자수')
  // 인물 메모: only(회차 제목 Set)가 있으면 그 회차 표시가 붙은 줄만 (이어서 분석 때 새 회차 사실만)
  const tagged = (line, only) => { const m = line.match(/\[([^\]\n]{1,30})\]\s*$/); return !m || only.has(m[1].trim()); };
  // [인물] 메모가 없는 인물은 등장 기록(회차·비중·대사)으로라도 정리할 거리를 줌
  const appearNotes = p => [...p.eps].map(([ep, s]) => `- ${ep}: ${s.role}${s.lines && s.lines !== '없음' ? `, 대사 ${s.lines}` : ''}${s.pov ? ', 시점 인물' : ''}`).join('\n');
  const newNotes = p => { const n = personNotes(p, null); return n.trim() ? n : `# 이름\n${[...p.names].join(', ')}\n\n# 등장\n${appearNotes(p)}`; };
  let epNames = new Map(); // E… → '12화' (원고 분석마다 채움)
  const readable = t => t.replace(/\[(E[0-9A-Z]{2,6})\]/g, (m, k) => (epNames.has(k) ? `[${epNames.get(k)}]` : m));
  const personNotes = (p, only) => readable([
    ...p.notes.map(n => ({ where: n.where, lines: only ? n.lines.filter(l => tagged(l, only)) : n.lines })).filter(n => n.lines.length && (!only || n.where.some(t => only.has(t))))
      .map(n => `# ${n.where.join(', ')}\n${n.lines.join('\n')}`),
    p.rels.length ? `# 관계\n${(only ? p.rels.filter(l => tagged(l, only)) : p.rels).join('\n')}` : '',
  ].filter(x => x && x !== '# 관계\n').join('\n\n'));

  // 1단계: 읽기 (안 읽은 묶음만). 돌려줌: { docs, parts, people } 또는 null(실패·취소)
  async function readBook(w, range) {
    const docs = docsIn(w, range), texts = await textsOf(docs), lens = lensOf(texts);
    const full = docs.filter(d => (texts.get(d.id) || '').trim());
    if (!full.length) { anaErr.set(w, docs.length ? '범위의 원고에 아직 내용이 없어요.' : '범위에 문서가 없어요. 작품 폴더 바로 안의 문서만 읽어요.'); return null; }
    const memo = await getMemo(w);
    // 고쳐 쓴 회차·지운 회차의 옛 메모는 버림
    const allLens = lensOf(await textsOf(docsOf(w)));
    for (const sig of Object.keys(memo.groups)) if (sig.split(',').some(x => { const [id, len] = x.split(':'); const n = store.get(id); return !n || n.deleted || (allLens.has(id) && String(allLens.get(id)) !== len); })) delete memo.groups[sig];
    // 회차 단위로: 이미 읽은 회차는 그대로 쓰고, 안 읽은(또는 고쳐 쓴) 회차만 3만 자 묶음으로 나눠 읽음
    const cov = coverage(memo, full, lens);
    epNames = new Map(full.map(d => [epKey(d.id), epLabel(d.title)]));
    const freshDocs = new Set(cov.missing.flatMap(d => [d.title, epKey(d.id)])); // 이번에 처음 읽는(또는 고쳐 쓴) 회차 (제목과 표시 둘 다)
    const todo = groupDocs(cov.missing, id => texts.get(id));
    const ctl = new AbortController();
    const state = { phase: 'read', done: 0, total: todo.length, got: 0, retry: '', ctl, par: READ_PAR, ...timing({ after: 1 }) }; // 읽은 뒤 정리는 보통 한 번에 (인물 8명 + 줄거리를 동시에)
    state.stopTick = ticker('ana:' + w, () => ana.get(w) === state && anaLine(state));
    ana.set(w, state);
    let tickT = 0; const tick = () => { if (!tickT) tickT = setTimeout(() => { tickT = 0; if (ana.get(w) === state) redrawAna(w); }, 400); };
    redrawAna(w);
    const { ask1, pool } = asker(state, () => redrawAna(w), tick, ANA_MODEL);
    await pool(todo, READ_PAR, async g => {
      const t0 = Date.now(); let text = await ask1(ANALYZE(), g.text, 8000);
      if (!text.trim() && !ctl.signal.aborted) text = await ask1(ANALYZE(), g.text, 8000); // 빈 답이 오면 한 번 더 (빈 메모가 '읽음'으로 남으면 그 회차가 영영 빠짐)
      if (!text.trim()) { if (!ctl.signal.aborted) anaWarn.set(w, '원고 일부를 읽지 못했어요. ‘분석 이어서’로 그 부분만 다시 읽을 수 있어요.'); return; }
      state.dReads.push(Date.now() - t0); state.phaseNew++;
      if (ctl.signal.aborted) return;
      memo.groups[g.sig] = { at: Date.now(), docs: g.docs.map(d => d.id), text };
      await putMemo(w, memo); state.done++; tick();
    });
    const parts = coverage(memo, full, lens).parts.map(x => ({ docs: x.docs, sig: x.sig, parsed: parseExtract(x.text, x.docs) }));
    const byTitle = new Map(full.map(d => [d.title, texts.get(d.id)]));
    return { docs: full, parts, people: collectPeople(parts, full.map(d => d.title), t => byTitle.get(t)), freshDocs, state, ask1, pool };
  }

  // 추천 목록: 상위 8명 체크 (이미 있는 인물도 8명에 셈). 돌려줌: 고른 인물 배열 또는 undefined(바깥을 눌러 닫음)
  const existingOf = (w, found, s) => found.map(p => people(w, s).find(c => p.names.has(c.title) || c.title === p.call) || null);
  function defaultPicks(w, found, freshOnly, s) {
    const existing = existingOf(w, found, s), shown = found.slice(0, 16);
    const picked = new Set(shown.map((p, i) => (i < 8 && !p.mentionOnly && !existing[i] ? i : -1)).filter(i => i >= 0));
    if (freshOnly) for (const i of [...picked]) if (!freshOnly(shown[i])) picked.delete(i); // 이어서: 새로 등장한 인물만 미리 체크
    return picked;
  }
  function pickPeople(w, found, N, { freshOnly = null, story = '' } = {}) {
    const existing = existingOf(w, found, story);
    const shown = found.slice(0, 16);
    const picked = defaultPicks(w, found, freshOnly, story);
    return modal(done => {
      const count = el('span', { class: 'talk-find-count' });
      const ok = el('button', { type: 'button', class: 'inline-ok talk-find-ok', onclick: () => done(shown.filter((_, i) => picked.has(i))) });
      const sync_ = () => { count.textContent = `${picked.size}명 선택`; ok.textContent = picked.size ? '대화방 만들기' : '줄거리만 정리'; };
      const rows = shown.map((p, i) => {
        const has = existing[i];
        const tag = has ? '이미 있음' : freshOnly && freshOnly(p) ? '새로 등장' : ''; // 언급만은 근거 줄에 이미 나옴
        const b = el('button', { type: 'button', class: 'talk-find-row' + (has ? ' has' : ''), role: 'checkbox', 'aria-checked': String(has ? true : picked.has(i)), ...(has ? { 'aria-disabled': 'true' } : {}) },
          el('span', { class: 'talk-pick-chk' }),
          el('span', { class: 'talk-find-main' },
            el('span', { class: 'talk-find-top' }, el('b', { text: p.call }), p.name !== p.call ? el('span', { class: 'talk-find-full', text: p.name }) : null, tag ? el('span', { class: 'talk-find-tag', text: tag }) : null),
            el('span', { class: 'talk-find-why', text: reasonOf(p, N) })));
        b.querySelector('.talk-pick-chk').innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m4 8.4 2.6 2.6L12 5.4"/></svg>';
        if (!has) b.onclick = () => { picked.has(i) ? picked.delete(i) : picked.add(i); b.setAttribute('aria-checked', String(picked.has(i))); sync_(); };
        return b;
      });
      sync_();
      return [el('h3', { text: freshOnly ? '새 회차에서 찾은 인물' : '원고에서 찾은 인물' }),
        el('p', { class: 'modal-desc', text: '고른 인물마다 대화방을 만들고 Who is를 정리해요. 줄거리는 고르지 않아도 정리돼요.' }),
        el('div', { class: 'talk-find-list' }, ...rows),
        el('div', { class: 'talk-find-foot' }, count, ok)];
    }).then(v => (v === undefined ? undefined : v.filter(p => !people(w, story).some(c => p.names.has(c.title) || c.title === p.call))));
  }
  
  // 원고에서 인물 찾기 / 분석 이어서
  const RESUME_KEY = 'writer.anaResume';
  async function findPeople(w, { range = null, more = false, repick = false } = {}) {
    if (ana.has(w)) return;
    anaErr.delete(w); anaWarn.delete(w);
    if (!chatPrefs.key()) { anaErr.set(w, '원고를 읽으려면 설정 → 연결 키에 Claude API 키가 필요해요.'); redrawAna(w); return; }
    let plot = plotOf(w, range ? storyKey(w, range.rfrom) : '');
    if (!range) range = plot ? { rfrom: plot.rfrom || null, rto: more ? null : plot.rto || null } : { rfrom: null, rto: null };
    const story = storyKey(w, range.rfrom); // 이 이야기의 인물·줄거리만 다룸
    lastRange.set(w, { range, more });
    const release = keepAwake();
    let state = null;
    // 도중에 앱이 꺼지거나 새로고침되면 다음에 열 때 이어서 (읽은 묶음은 메모에 있어 남은 것만 읽음)
    try { localStorage.setItem(RESUME_KEY, JSON.stringify({ w, range, more, repick })); } catch {}
    try {
      const r = await readBook(w, range);
      if (!r) return;
      state = r.state;
      const N = r.docs.length, last = r.docs.at(-1).title;
      const freshTitles = r.freshDocs;
      // 2단계: 줄거리 쓰기 (고르는 동안 미리) + 인물 고르기
      nextPhase(state, 'pick'); redrawAna(w);
      const plotText = (async () => {
        const top = r.people.slice(0, 12).map(p => p.name !== p.call ? `${p.call}(${p.name})` : p.call).join(', ');
        const input = [`# 주요 인물\n${top}`,
          `# 회차별 줄거리\n${r.parts.flatMap(x => x.parsed.plot.map(e => `${epLabel(e.ep)}: ${e.text}`)).join('\n')}`,
          `# 인물 관계 메모\n${readable([...new Set(r.parts.flatMap(x => x.parsed.rels))].join('\n'))}`].join('\n\n');
        return cleanPlot(await r.ask1(PLOT(store.get(w).title, last), input, 8000));
      })();
      plotText.catch(() => {});
      const fresh = more ? p => !people(w, story).some(c => p.names.has(c.title)) && [...p.eps.keys()].every(t => freshTitles.has(t)) : null;
      const showList = !more || repick || r.people.some(p => fresh(p) && r.people.indexOf(p) < 8);
      // 목록을 보는 동안, 미리 체크된 인물의 Who is를 미리 정리해 둠 (체크를 풀면 버림)
      const pre = new Map();
      if (showList) for (const i of defaultPicks(w, r.people, fresh, story)) {
        const p = r.people[i], job = r.ask1(COMPOSE(p.call, p.gender), newNotes(p), 6000).then(t => cleanSummary(t, p.call));
        job.catch(() => {}); pre.set(p, job);
      }
      const chosen = showList ? await pickPeople(w, r.people, N, { freshOnly: fresh, story }) : [];
      // 이미 있는 인물도 이번 분석의 중요도 순서로 (Character Profile 순서)
      for (const c of people(w, story)) { const p = r.people.find(p => p.names.has(c.title) || p.call === c.title); const rank = p ? String(r.people.indexOf(p) + 1) : ''; if (p && (c.rank !== rank || (!c.full && p.name !== p.call))) { c.rank = rank; c.full ||= p.name !== p.call ? p.name : ''; await store.save(c, { silent: true }); } }
      // 3단계: 대화방 · Who is · 줄거리
      nextPhase(state, 'write'); state.done = 0; state.got = 0;
      const targets = [];
      for (const p of chosen || []) {
        const f = await ensureFolder(w);
        const c = await store.create('doc', f.id, p.call);
        Object.assign(c, { char: true, gender: p.gender, seed: '', rfrom: range.rfrom || null, rto: range.rto || null, hello: true, full: p.name !== p.call ? p.name : '', rank: String(r.people.indexOf(p) + 1) });
        await store.save(c, { silent: true });
        targets.push({ c, p, mode: 'new' });
      }
      // 이미 있는 인물
      //  - Who is가 비어 있으면: 언제나 채움 (분석에서 찾았으면 그 메모로, 못 찾았으면 그 이름으로 원고를 따로 읽어서)
      //  - 차 있으면: 이번에 새로 읽은 회차에서 나온 사실만 보탬 (참고 원고 끝이 '끝까지'인 인물만)
      const scanLater = [];
      for (const c of people(w, story)) {
        if (targets.some(t => t.c === c)) continue;
        const p = r.people.find(p => p.names.has(c.title) || p.call === c.title);
        if (!(await store.getText(c.id)).trim()) { if (p) targets.push({ c, p, mode: 'fill' }); else scanLater.push(c); continue; }
        if (story && more && c.rto !== (range.rto || null)) { c.rto = range.rto || null; await store.save(c, { silent: true }); } // 단편 범위를 늘렸으면 인물도
        if (more && (!c.rto || story) && p && personNotes(p, freshTitles).replace(/^# 관계\n.*/s, '').trim()) targets.push({ c, p, mode: 'merge' });
      }
      state.total = targets.length + 1; redrawAna(w); if (!room) renderList();
      state.phaseStart = Date.now(); state.par = WRITE_PAR;
      const failedPeople = [];
      await r.pool([{ plot: true }, ...targets], WRITE_PAR, async t => {
        const t0 = Date.now();
        if (t.plot) {
          const text = await plotText;
          plot = plotOf(w, story);
          const first = r.docs[0].title;
          const title = story ? `${first === last ? first : `${first} ~ ${last}`} 줄거리` : `${store.get(w).title} - ${last}까지의 줄거리`;
          if (!plot) { const f = await ensureFolder(w); plot = await store.create('doc', f.id, title); plot.tk = 'plot'; }
          else if (plot.title !== title) await store.rename(plot.id, title);
          Object.assign(plot, { rfrom: range.rfrom || null, rto: range.rto || null }); await store.save(plot, { silent: true });
          await store.setText(plot.id, text);
          if (who?.id === plot.id) { who.ed.value = text; }
        } else try {
          const now = (await store.getText(t.c.id)).trim();
          const notes = t.mode === 'merge' ? personNotes(t.p, freshTitles) : newNotes(t.p); // 새 인물·빈 Who is는 모든 메모로
          const early = !now && pre.has(t.p) ? await pre.get(t.p).catch(() => null) : null; // 미리 정리한 것 (실패했으면 다시)
          const text = early || (now
            ? cleanSummary(await r.ask1(MERGE(t.c.title), `# 지금 정리\n${stripAuthor(now)}\n\n# 새 회차에서 모은 내용\n${notes}`, 6000), t.c.title)
            : cleanSummary(await r.ask1(COMPOSE(t.c.title, t.c.gender), notes, 6000), t.c.title));
          if (text) await store.setText(t.c.id, keepAuthor(now, text)); // 대화에서 쌓인 '작가 설정'은 다시 정리해도 남김
          if (t.mode === 'merge') { const chat = await getChat(t.c); if (chat.messages.length) { chat.messages.push({ id: msgId(), from: 'sys', text: `이제 ‘${last}’까지 알아요`, at: new Date().toISOString() }); await putChat(t.c, chat); } }
          if (who?.id === t.c.id) { who.ed.value = await store.getText(t.c.id); }
        } catch (e) { if (e.name === 'AbortError') throw e; failedPeople.push(`${t.c.title}(${e.message || '오류'})`); } // 한 사람이 실패해도 나머지·줄거리는 끝까지
        state.dWrites.push(Date.now() - t0); state.phaseNew++; state.done++; redrawAna(w);
      });
      keepSpeeds(state);
      for (const c of scanLater) scanBook(c); // 분석에서 못 찾은 빈 인물: 그 이름으로 원고를 따로 읽어 정리 (Who is 위에 진행이 보임)
      if (failedPeople.length) anaWarn.set(w, (anaWarn.get(w) ? anaWarn.get(w) + ' ' : '') + `정리하지 못한 인물: ${failedPeople.join(', ')}. 그 인물 대화방의 Who is에서 ‘원고에서 정리하기’로 다시 할 수 있어요.`);
      sync.soon(1000);
    } catch (e) {
      state ||= ana.get(w); // 읽는 중에 멈췄으면 아직 state를 못 받았음
      if (e.name !== 'AbortError') anaErr.set(w, `원고 분석이 ${state?.phase === 'read' ? `${state.done}/${state.total}에서 ` : ''}멈췄어요. ${e.message || ''}`.trim());
    } finally { release(); state?.stopTick?.(); ana.delete(w); redrawAna(w); localStorage.removeItem(RESUME_KEY); }
  }
  const anaLine = st => (st.phase === 'pick' ? '읽은 내용에서 인물 고르는 중' : (st.phase === 'read' ? `원고 읽는 중 ${st.done}/${st.total}` : `줄거리와 인물 정리하는 중 ${st.done}/${st.total}`) + timeText(st));
  function anaView(w) {
    const st = ana.get(w), err = anaErr.get(w);
    if (st) {
      return { busy: true, live: 'ana:' + w, text: anaLine(st) };
    }
    if (err) return { bad: true, text: err, btn: ['다시 하기', () => findPeople(w, lastRange.get(w) || { more: !!plotOf(w) })] };
    if (anaWarn.has(w)) return { bad: true, text: anaWarn.get(w) };
    return null;
  }
  async function redrawAna(w) {
    if (w !== work) return;
    renderProfile();
    if (!room) { // 진행 중엔 목록 위 띠만 바꿈 (목록을 통째로 다시 그리면 깜빡임)
      const old = body.querySelector('.talk-list-banner'), v = anaView(w);
      if (old && v?.busy) old.replaceWith(el('div', { class: 'talk-banner talk-list-banner', role: 'status' }, ...viewEls(v)));
      else renderList();
      return;
    }
    const p = store.get(room);
    if (p?.tk === 'plot' && who?.id === p.id) plotStatus(p);
  }

  // 목록 맨 위: 줄거리 줄 (없으면 '원고에서 인물 찾기')
  // s: 이야기 (여럿일 때 이야기마다 한 줄). 분석 진행 표시는 첫 이야기 줄에만
  async function findRow(w, s = '', banner = true) {
    const v = banner ? anaView(w) : null, p = plotOf(w, s);
    const icon = () => { const i = el('span', { class: 'talk-doc-ic', 'aria-hidden': 'true' }); i.innerHTML = h.SVG.doc; return i; };
    if (v && (v.busy || !p)) return el('div', { class: 'talk-banner talk-list-banner' + (v.bad ? ' bad' : ''), role: 'status' }, ...viewEls(v));
    if (!p) return null; // 인물 찾기는 + → 인물 추가 → 캐릭터 자동 추가에서
    const fresh = await newEpisodes(w, s);
    const row = el('div', { class: 'talk-plot-row' },
      el('button', { type: 'button', class: 'talk-row talk-find', onclick: () => openRoom(p.id) }, icon(),
        el('span', { class: 'talk-row-main' }, el('b', { class: 'talk-name', text: '줄거리' }), el('span', { class: 'talk-prev', text: `${s ? (fresh ? '' : '인물 관계 포함') : upTo(p)}${fresh ? `${s ? '' : ' · '}새 회차 ${fresh}개` : s ? '' : ' · 인물 관계 포함'}` }))),
      fresh ? el('button', { type: 'button', class: 'inline-ok talk-more', text: '분석 이어서', onclick: () => findPeople(w, moreOf(p)) }) : null);
    return v ? el('div', {}, row, el('div', { class: 'talk-banner talk-list-banner bad', role: 'status' }, ...viewEls(v))) : row;
  }
  const upTo = p => (p.title.match(/ - (.+까지)의 줄거리$/) || [])[1] || p.title; // '연재 - 25화까지의 줄거리' → '25화까지'
  /* ── 폴더 메모 맨 아래 Characters: 작품 인물을 얼굴·이름 타일로 (중요도 순, 직접 추가한 인물은 뒤)
     맨 위에 줄거리 줄(분석 진행·분석 이어서). 타일을 누르면 팝업에서 Who is — Talk의 Who is와 같은 파일이라 여기서 고쳐도 됨 ── */
  const tileHosts = new Set();
  let profT = 0;
  const profileSoon = () => { clearTimeout(profT); profT = setTimeout(renderProfile, 250); };
  const GLABEL = { he: '남', she: '여', they: '' };
  const ranked = w => people(w).slice().sort((a, b) => (Number(a.rank) || 1e9) - (Number(b.rank) || 1e9) || (a.createdAt || 0) - (b.createdAt || 0));
  function charTiles(host, w) { host._w = w; tileHosts.add(host); drawTiles(host); }
  async function drawTiles(host) {
    const w = host._w, list = ranked(w), seq = (host._seq = (host._seq || 0) + 1);
    const tile = c => el('button', { type: 'button', class: 'ch-tile', 'aria-label': `${c.title} ${whoLabel(c.gender)} 보기`, onclick: () => whoPopup(c.id) },
      face(c, 56), el('span', { class: 'ch-name', text: c.title }), c.full ? el('span', { class: 'ch-full', text: c.full }) : null);
    const grid = cs => (cs.length ? el('div', { class: 'ch-grid' }, ...cs.map(tile)) : null);
    const ss = stories(w);
    let out;
    if (ss.length > 1) {
      // 이야기가 여럿이면: 이야기 제목 → 그 이야기의 줄거리 줄 → 인물 타일. 분석 진행 표시는 맨 위에 한 번
      const v = anaView(w), banner = v ? el('div', { class: 'talk-banner talk-list-banner' + (v.bad ? ' bad' : ''), role: 'status' }, ...viewEls(v)) : null;
      const secs = await Promise.all(ss.map(async st => [el('div', { class: 'ch-story-head', text: storyName(w, st) }), await findRow(w, st, false), grid(list.filter(c => storyOf(c) === st))]));
      out = [banner, ...secs.flat()];
    } else out = [await findRow(w, ss[0] ?? ''), grid(list)];
    if (seq !== host._seq) return;
    out = out.filter(Boolean);
    const box = host.closest('.note-chars'); if (box) box.hidden = !out.length;
    host.replaceChildren(...out);
  }
  function renderProfile() { for (const t of tileHosts) drawTiles(t); } // 화면을 폴더마다 다시 쓰므로 떨어져 있어도 그려 둠
  // 타일 팝업: 얼굴·이름 + Who is 편집 (바깥을 누르면 닫힘). '대화하기'는 Talk 대화방으로
  async function whoPopup(id) {
    const c = store.get(id); if (!c) return;
    const ed = noteMiniEditor(`${c.title} 정리`);
    ed.value = await store.getText(id);
    let t = 0;
    const save = async () => {
      clearTimeout(t); const v = ed.value;
      if (v === await store.getText(id)) return;
      await store.setText(id, v); sync.soon(1500);
      if (who?.id === id && who.ed.value !== v) who.ed.value = v; // Talk에 같은 인물 Who is가 열려 있으면 바로 맞춤
    };
    ed.addEventListener('input', () => { clearTimeout(t); t = setTimeout(save, 700); });
    const dlg = $('#modal'); dlg.classList.add('ch-pop');
    const go = await h.modal(done => [
      el('div', { class: 'ch-pop-head' }, face(c, 48),
        el('div', { class: 'ch-pop-name' }, el('h3', { text: c.title }), el('span', { class: 'ch-pop-sub', text: [c.full, GLABEL[c.gender]].filter(Boolean).join(' · ') || whoLabel(c.gender) })),
        el('button', { type: 'button', class: 'inline-ok ch-pop-talk', text: '대화하기', onclick: () => done('talk') })),
      el('div', { class: 'ch-pop-ed' }, ed.dom)]);
    dlg.classList.remove('ch-pop');
    await save();
    renderProfile();
    if (go === 'talk') { h.showPanel?.(); openRoom(id); }
  }
  // 프로필 카드 이름을 누르면 Talk에서 그 인물의 Who is
  async function openWho(id) {
    h.showPanel?.();
    room = id; tab = 'who'; await render();
  }

  // 범위 고르고 시작
  async function findDialog(w) {
    // 하위 폴더(단편) 문서를 연 채로 열면 그 원고 한 편이 범위로 미리 채워짐. 연재(작품 바로 안)는 처음부터~끝까지
    const cur = h.selected?.(), cd = cur && store.get(cur);
    const range = cd && cd.type === 'doc' && !cd.deleted && cd.parentId !== w && workOf(cur) === w ? { rfrom: cur, rto: cur } : { rfrom: null, rto: null };
    const memo = await getMemo(w);
    // 범위 안 회차: 읽은 것·안 읽은(새로 쓰거나 고친) 것
    const counts = async () => { const docs = docsIn(w, range), texts = await textsOf(docs), full = docs.filter(d => (texts.get(d.id) || '').trim()); const miss = coverage(memo, full, lensOf(texts)).missing.length; return { miss, read: full.length - miss }; };
    const go = await modal(done => {
      // 이 범위를 전에 읽었으면: '새 회차만 읽기 (n개)' + '처음부터 다시 읽기'. 새 회차가 없으면 다시 읽기만. 안 읽었으면 '읽기 시작'
      const fresh = el('button', { type: 'button', class: 'inline-ok', text: '읽기 시작', onclick: () => done(true), hidden: '' });
      const again = el('button', { type: 'button', class: 'inline-ok talk-reread', text: '처음부터 다시 읽기', onclick: () => done('again'), hidden: '' });
      const note = el('p', { class: 'modal-desc talk-add-desc', text: '‘새 회차만 읽기’는 전에 읽지 않았거나 고쳐 쓴 회차만 읽고, 나머지는 전에 읽은 메모를 써요. ‘처음부터 다시 읽기’는 범위 전체를 새로 읽어요.', hidden: '' });
      let seq = 0;
      const label = async () => {
        const my = ++seq, { miss, read } = await counts(); if (my !== seq) return;
        again.hidden = note.hidden = !read;
        fresh.hidden = !miss && !!read;
        fresh.textContent = read ? `새 회차만 읽기 (${miss}개)` : '읽기 시작';
        again.classList.toggle('talk-reread', !!miss); again.style.marginLeft = miss ? '' : 'auto'; // 새 회차가 없으면 다시 읽기가 오른쪽 주 버튼
        fresh.style.marginLeft = read ? '' : 'auto';
      };
      const pick = rangePicker(w, range, (key, id) => { range[key] = id; label(); });
      label();
      return [el('h3', { text: '원고에서 인물 찾기' }),
        el('p', { class: 'modal-desc', text: '이 범위의 원고를 한 번 읽고, 주요 인물을 추천해요. 고른 인물마다 대화방과 Who is를 만들고, 줄거리와 인물 관계도 정리해요.' }),
        el('div', { class: 'talk-add-row' }, el('span', { class: 'talk-range-lbl', text: '원고' }), ...pick.row), pick.list,
        el('p', { class: 'modal-desc talk-add-desc', text: '시작 원고가 같으면 같은 이야기로 이어서 분석해요. 단편은 시작과 끝을 그 단편으로 고르세요. 원고 분량에 따라 몇 분 걸리고 API 비용이 들어요.' }),
        note,
        el('div', { class: 'talk-find-foot' }, again, fresh)];
    });
    if (go === 'again') await clearMemo(w, range); // 이 범위 메모만 비우고 처음부터
    if (go) findPeople(w, { range });
  }
  // 줄거리 보기 (Who is처럼 고칠 수 있음)
  function renderPlot(p) {
    body.className = 'talk-body is-who';
    if (!who || who.id !== p.id) {
      saveWho(true);
      const ed = noteMiniEditor('줄거리');
      const me = who = { ed, hint: el('p', { hidden: '' }), id: p.id, timer: null, loaded: false };
      ed.addEventListener('input', () => { clearTimeout(me.timer); me.timer = setTimeout(() => saveWho(), 700); });
      ed.addEventListener('blur', () => saveWho());
      store.getText(p.id).then(t => { if (who === me) { ed.value = t; me.loaded = true; } });
    }
    who.status ||= el('div', { class: 'talk-scan', role: 'status' });
    plotStatus(p);
    body.replaceChildren(who.status, el('div', { class: 'talk-who-ed' }, who.ed.dom));
  }
  async function plotStatus(p) {
    const st = who?.id === p.id && who.status; if (!st) return;
    const w = workOf(p.id);
    let v = anaView(w);
    if (!v) { const n = await newEpisodes(w, storyOf(p)); if (n) v = { text: `새 회차 ${n}개가 아직 반영되지 않았어요`, btn: ['분석 이어서', () => findPeople(w, moreOf(p))] }; }
    st.classList.toggle('bad', !!v?.bad); st.hidden = !v;
    if (v) st.replaceChildren(...viewEls(v));
  }
  function plotSettings(p) {
    const w = workOf(p.id);
    const pop = el('div', { class: 'talk-set-pop' });
    const pick = rangePicker(w, { rfrom: p.rfrom || null, rto: p.rto || null }, async (key, id) => { p[key] = id; await store.save(p, { silent: true }); sync.soon(1500); plotStatus(p); });
    const act = (text, run) => Object.assign(el('button', { type: 'button', class: 'talk-rescan', text, onclick: e => { e.stopPropagation(); closeMenu(); run(); } }), { disabled: ana.has(w) });
    pop.append(
      el('div', { class: 'talk-set-title', text: '줄거리 설정' }),
      el('div', { class: 'talk-set-row' }, el('span', { class: 'talk-range-lbl', text: '원고' }), ...pick.row), pick.list,
      el('p', { class: 'talk-set-desc', text: '범위를 바꾸면 ‘분석 이어서’로 반영해요. 이미 읽은 회차는 다시 읽지 않아요.' }),
      act('분석 이어서', () => findPeople(w, { range: { rfrom: p.rfrom || null, rto: p.rto || null }, more: true })),
      act('인물 다시 고르기', () => findPeople(w, { range: { rfrom: p.rfrom || null, rto: p.rto || null }, more: true, repick: true })),
      // 읽어 둔 메모를 버리고 범위 원고를 처음부터 다시 읽음 (결과가 이상할 때)
      act('처음부터 다시 분석', async () => {
        if (!(await confirmBox('처음부터 다시 분석할까요?', '읽어 둔 메모를 버리고 범위의 원고를 처음부터 다시 읽어요. 몇 분 걸리고 API 비용이 들어요. 있는 대화방과 대화는 그대로 두고, Who is에는 새로 찾은 내용을 보태요.', '다시 분석'))) return;
        await clearMemo(w, { rfrom: p.rfrom || null, rto: p.rto || null });
        findPeople(w, { range: { rfrom: p.rfrom || null, rto: p.rto || null }, more: true, repick: true });
      }));
    openMenu(setBtn, [pop]);
  }

  // 정리 진행·실패를 한 줄로: Who is 위 상태 줄과 Talk 대화창 위 띠가 같은 내용을 보여 줌
  function scanView(c) {
    const sc = scans.get(c.id), err = scanErr.get(c.id), half = savedScan(c.id);
    const resume = () => scanBook(c, { resume: true });
    if (sc) {
      return { busy: true, live: 'scan:' + c.id, text: scanLine(sc) };
    }
    if (err) return { bad: true, text: err, btn: half ? ['이어서 정리', resume] : ['다시 정리', () => scanBook(c)] };
    if (half) return { text: `원고 정리가 중간에 멈췄어요 (${doneOf(half)}/${half.total})`, btn: ['이어서 정리', resume] }; // 앱을 닫는 등으로 끊김
    return null;
  }
  const scanLine = sc => (sc.phase === 'compose' ? '정리 합치는 중' : `원고 읽는 중 ${sc.done}/${sc.total}`) + timeText(sc);
  const viewEls = v => [el('span', { class: 'talk-scan-msg' }, ...(v.busy ? [el('span', { class: 'talk-scan-dot' })] : []), el('span', { ...(v.live ? { 'data-live': v.live } : {}), text: v.text })), // 점은 글 첫 줄 옆에 붙음
    v.btn ? el('button', { type: 'button', class: 'inline-ok', text: v.btn[0], onclick: v.btn[1] }) : null].filter(Boolean);
  function scanStatus(c) {
    const st = who?.id === c.id && who.status; if (!st) return;
    const v = scanView(c) || (who.loaded && !who.ed.value.trim() ? { text: '아직 정리가 없어요. 참고 원고를 읽고 외모·성격·말투·관계를 정리할 수 있어요.', btn: ['원고에서 정리하기', () => scanBook(c)] } : null);
    st.classList.toggle('bad', !!v?.bad);
    st.hidden = !v;
    if (v) st.replaceChildren(...viewEls(v));
    who.hint.hidden = true; // 안내는 위 줄이 대신함
  }
  // 대화창 위 띠: 정리 중이거나 멈췄거나, 정리가 비어 있을 때
  async function scanBanner(c) {
    const v = scanView(c) || (!(await store.getText(c.id)).trim() ? { text: `${c.title} 정리가 비어 있어요. 정리가 있어야 ${c.title}답게 대답해요.`, btn: ['원고에서 정리하기', () => scanBook(c)] } : null);
    return v ? el('div', { class: 'talk-banner' + (v.bad ? ' bad' : ''), role: 'status' }, ...viewEls(v)) : null;
  }
  async function redrawScan(c) {
    if (!room) { renderList(); return; }
    if (room !== c.id) return;
    if (tab === 'who') { if (who?.id === c.id) scanStatus(c); return; }
    const log = body.querySelector('.talk-log'); if (!log) return;
    const old = log.querySelector('.talk-banner'), nb = await scanBanner(c);
    if (room !== c.id || tab !== 'talk') return;
    if (old && nb) old.replaceWith(nb); else if (old || nb) drawLog(c, log);
  }

  /* ── 보내기 · 답 받기 ── */
  async function sendMsg(c, input) {
    const text = input.value.trim();
    if (!text || busy.has(c.id)) return;
    if (!chatPrefs.key()) { openSettings(); return; }
    input.value = ''; sessionStorage.removeItem('writer.talkDraft.' + c.id); input.dispatchEvent(new Event('input'));
    failed.delete(c.id);
    const chat = await getChat(c);
    chat.messages.push({ id: msgId(), from: 'me', text, at: new Date().toISOString() });
    await putChat(c, chat);
    reply(c);
    learn(c, text).catch(() => {}); // 답과 따로: 말한 내용 중 Who is에 없는 설정은 Who is에, 앞으로의 전개는 '작가 설정'에
  }

  /* ── 대화에서 알려 준 설정을 Who is에 ──
     - Who is에 없는 설정(가족·과거·습관·관계 등) → 알맞은 항목 맨 아래에 한 줄 (인물은 대화에서 '그래?' 하고 되물음)
     - Who is와 부딪히는 말 → 적지 않음 (인물은 Who is대로 바로잡음)
     - 앞으로의 전개·계획 → Who is 맨 아래 '작가 설정'에 쌓음 (인물에게는 보내지 않음: 아직 일어나지 않은 일) */
  const AUTHOR = '작가 설정';
  const LEARN = name => [
    `소설 인물 ‘${name}’의 정리 파일과, 작가가 ${name}에게 메신저로 보낸 말 하나를 준다. 그 말에서 정리 파일에 적을 것만 골라낸다.`,
    `- 작가가 ${name}에 대해 사실로 말한 설정(가족, 과거, 겪은 일, 습관, 취향, 외모, 관계 등) 중 정리 파일에 없는 것 → "추가 | 항목 | 내용". 항목은 기본, 외모, 성격, 말투, 관계, 겪은 일, 속마음·비밀 중 하나.`,
    `- 정리 파일 내용과 부딪히는 말(예: 정리엔 오빠만 있는데 언니가 있다고 함)은 적지 않는다.`,
    `- 앞으로 일어날 전개·계획(예: "너 나중에 ~하게 될 거야", "다음 화에서 ~한다") → "작가 | 내용".`,
    `- 질문, 농담, 가정("만약 ~라면"), 감상, 작가 자신에 대한 이야기는 적지 않는다.`,
    `- 정리 파일(맨 아래 ‘${AUTHOR}’ 포함)에 이미 있는 내용은 표현이 달라도 적지 않는다. 예: ‘거절한다’가 있으면 ‘거절한 상태다’는 적지 않음.`,
    `- 내용은 "- "로 시작하는 짧은 한 문장, 정리 파일 문체(~다)로. 없으면 "없음" 한 단어만.`,
  ].join('\n');
  const authorBlock = t => { const L = (t || '').split('\n'), i = L.findIndex(l => l.trim().replace(/[:：]$/, '') === AUTHOR); return i < 0 ? '' : L.slice(i).join('\n').trim(); };
  const keepAuthor = (old, t) => { const b = authorBlock(old); return b && !authorBlock(t) ? `${t.trim()}\n\n${b}` : t; };
  const stripAuthor = t => { const i = t.split('\n').findIndex(l => l.trim().replace(/[:：]$/, '') === AUTHOR); return i < 0 ? t : t.split('\n').slice(0, i).join('\n').trim(); };
  // 같은 뜻의 줄: 띄어쓰기·문장부호를 빼고 두 글자씩 겹치는 정도로 (예: '거절한다' / '거절한 상태다')
  const gram = t => { const x = t.replace(/^-\s*/, '').replace(/[\s.,!?'"“”‘’·…~()\[\]-]/g, ''); const g = new Set(); for (let k = 0; k < x.length - 1; k++) g.add(x.slice(k, k + 2)); return g; };
  function similar(a, b) {
    const A = gram(a), B = gram(b); if (!A.size || !B.size) return false;
    let n = 0; for (const x of A) if (B.has(x)) n++;
    return n / Math.min(A.size, B.size) >= 0.8; // 짧은 쪽이 거의 다 겹치면 같은 내용
  }
  function addLines(text, sec, lines) {
    // 이미 있는 줄(파일 어디든)이나 이번에 넣는 줄과 같은 뜻이면 빼고 넣음
    const have = text.split('\n').filter(l => /^\s*-\s*\S/.test(l)), keep = [];
    for (const ln of lines) if (!have.some(h => similar(h, ln)) && !keep.some(k => similar(k, ln))) keep.push(ln);
    lines = keep; if (!lines.length) return text;
    const L = text.split('\n'), isHead = l => HEADS.includes(l.trim().replace(/[:：]$/, '')) || l.trim().replace(/[:：]$/, '') === AUTHOR;
    let i = L.findIndex(l => l.trim().replace(/[:：]$/, '') === sec);
    if (i < 0) { // 항목이 없으면 새로 (작가 설정은 늘 맨 아래, 다른 항목은 작가 설정 위)
      const a = sec === AUTHOR ? -1 : L.findIndex(l => l.trim().replace(/[:：]$/, '') === AUTHOR);
      const block = ['', sec, ...lines];
      if (a < 0) return (text.trim() ? text.replace(/\s+$/, '') + '\n' : '') + block.join('\n').replace(/^\n/, text.trim() ? '\n' : '');
      L.splice(a, 0, ...block.slice(1), ''); return L.join('\n');
    }
    let j = i + 1; while (j < L.length && !isHead(L[j])) j++;
    while (j > i + 1 && !L[j - 1].trim()) j--; // 항목 끝의 빈 줄 앞에
    L.splice(j, 0, ...lines); return L.join('\n');
  }
  async function learn(c, said) {
    const who0 = (await store.getText(c.id)).trim();
    let out = '';
    await stream([{ type: 'text', text: LEARN(c.title) }], [{ role: 'user', content: `# ${c.title} 정리\n${who0 || '(비어 있음)'}\n\n# 작가가 보낸 말\n${said}` }],
      undefined, t => { out += t; }, 600, ANA_MODEL, true);
    const add = [], plan = [];
    for (const raw of out.split('\n')) {
      const p = raw.split('|').map(x => x.trim());
      const line = v => (v.startsWith('-') ? v : '- ' + v);
      if (p[0] === '추가' && p.length >= 3 && p[2]) add.push({ sec: HEADS.includes(p[1]) ? p[1] : '기본', line: line(p.slice(2).join(' | ')) });
      else if (p[0] === '작가' && p[1]) plan.push(line(p.slice(1).join(' | ')));
    }
    if (!add.length && !plan.length) return;
    let t = await store.getText(c.id); // 그사이 고쳤을 수 있으니 다시 읽음
    for (const sec of [...new Set(add.map(a => a.sec))]) t = addLines(t, sec, add.filter(a => a.sec === sec).map(a => a.line));
    if (plan.length) t = addLines(t, AUTHOR, plan);
    const before = await store.getText(c.id);
    if (t === before) return; // 다 이미 있던 내용
    const lines0 = new Set(before.split('\n'));
    for (const arr of [add, plan]) for (let k = arr.length - 1; k >= 0; k--) { const ln = arr[k].line ?? arr[k]; if (lines0.has(ln) || !t.split('\n').includes(ln)) arr.splice(k, 1); } // 알림엔 실제로 넣은 것만
    await store.setText(c.id, t); sync.soon(1500);
    if (who?.id === c.id) who.ed.value = t; // 열려 있는 Who is도 바로
    const chat = await getChat(c);
    const note = [add.length ? `${whoLabel(c.gender)}에 적었어요: ${add.map(a => a.line.replace(/^-\s*/, '')).join(' / ')}` : '', plan.length ? `작가 설정에 적었어요: ${plan.map(l => l.replace(/^-\s*/, '')).join(' / ')}` : ''].filter(Boolean);
    note.forEach(n => chat.messages.push({ id: msgId(), from: 'sys', text: n, at: new Date().toISOString() }));
    await putChat(c, chat); refresh(c); renderProfile();
  }

  async function bookText(c) {
    const picked = pickedDocs(c);
    const parts = []; let size = 0, cut = false;
    for (let k = picked.length - 1; k >= 0; k--) { // 범위 끝(가장 최근)부터 거꾸로 채움
      const t = await store.getText(picked[k].id);
      const piece = `## ${picked[k].title}\n${t}`;
      if (size + piece.length > BOOK_BUDGET) { cut = true; if (!parts.length) parts.unshift(piece.slice(-BOOK_BUDGET)); break; }
      parts.unshift(piece); size += piece.length;
    }
    return { text: parts.join('\n\n'), cut, last: picked.at(-1)?.title || '', first: picked[0]?.title || '', all: !rangeOf(c).rto };
  }

  async function system(c, chat) {
    const whoText = stripAuthor((await store.getText(c.id)).trim()); // '작가 설정'(앞으로의 전개)은 인물이 모름
    const book = await bookText(c);
    const name = c.title;
    // 작품 줄거리: 인물이 아는 범위를 넘지 않을 때만 (줄거리 끝 ≤ 인물의 참고 원고 끝)
    const plot = plotOf(workOf(c.id), storyOf(c)), docs = docsIn(workOf(c.id), { rfrom: rangeOf(c).rfrom, rto: null });
    const endOf = id => (id ? docs.findIndex(d => d.id === id) : docs.length - 1);
    const plotText = plot && endOf(plot.rto) <= endOf(rangeOf(c).rto) ? (await store.getText(plot.id)).trim() : '';
    const rules = [
      `너는 소설 속 인물 ‘${name}’이다. 지금 메신저(카카오톡 같은)로 대화하고 있다.`,
      // 관계: 상대는 이 인물이 무슨 이야기든 털어놓을 수 있는 가장 편한 사람 (경계하지 않게)
      `- 대화 상대는 ${name}이(가) 이미 잘 알고 깊이 믿는, 무슨 이야기든 털어놓을 수 있는 가장 편한 친구 또는 선생님이다. ${name}에게 가까운 나이·처지면 친구처럼, 어리거나 기댈 어른이 필요한 처지면 믿는 선생님처럼 여긴다.`,
      `- 그래서 상대를 경계하거나 누구냐고 묻지 않는다. 숨기던 속마음, 고민, 비밀, 다른 사람에 대한 솔직한 생각도 ${name}의 성격대로 편하게 털어놓는다. 수줍거나 무뚝뚝한 성격이면 그 성격대로 말하되 마음은 연다.`,
      `- 존댓말과 반말은 ${name}의 성격·나이·상대와의 관계에 맞게 스스로 정하고, 정한 말투를 대화 내내 지킨다.`,
      // 말투: 작중 대사가 있으면 그것을, 없으면 연령대·성격에 맞게
      `- 말투는 아래 ‘${name} 정리’의 말투 항목과 대표 대사를 따른다. 그 어휘, 어미, 말버릇, 문장 길이와 리듬으로 말하되, 대사를 그대로 되풀이하지는 않는다.`,
      `- 정리에 말투나 대사가 없으면 ${name}의 나이·연령대와 성격에 맞게 말한다. 예: 10대는 또래 말투와 짧은 반응, 어른은 차분하고 완결된 문장, 무뚝뚝한 성격은 단답, 수다스러운 성격은 길게 늘어놓기. 인물마다 말투가 서로 달라야 한다.`,
      `- 처음부터 끝까지 ${name}으로서, ${name}의 말투·성격·가치관·기억으로만 대답한다. AI라는 것, 소설 속 인물이라는 것, 자료를 읽었다는 것은 말하지 않는다.`,
      `- 근거는 아래 ‘${name} 정리’${plotText ? '와 ‘작품 줄거리’' : ''}와 ‘원고’다. 원고에 나온 일은 ${name}이 직접 겪었거나 아는 만큼 기억한다. ${name}이(가) 그 자리에 없었거나 몰랐을 일(다른 인물의 비밀 등)은 모르는 것으로 한다.`,
      book.last && !book.all ? `- ${name}은(는) 원고 ‘${book.last}’까지의 일만 안다. 그 뒤의 일은 모른다.` : '',
      `- 이미 있었던 일 중 자료에 없는 것(과거사·가족·비밀 같은 큰 설정)은 새로 지어내 못 박지 않는다. 그럴 땐 "잘 모르겠어", "기억 안 나"처럼 솔직하게 말한다.`,
      `- 상대가 ${name}에 대해 정리에 없는 사실(가족, 과거, 습관 같은 것)을 말하면 처음 듣는 듯 ${name}의 말투로 가볍게 되묻는다. 예: "잠깐, 내가 동생이 있어? 그래?" 그다음부터는 그 사실을 받아들이고 이어서 대답한다.`,
      `- 상대가 한 말이 정리와 부딪히면 정리를 따르고 ${name}의 말투로 바로잡는다. 예: 정리에 오빠만 있는데 언니가 있지 않냐고 하면 "언니는 없고 오빠가 있었어."`,
      `- 상대가 앞으로 ${name}에게 일어날 일을 말하면 아직 일어나지 않은 일로 받아들인다. 이미 겪은 것처럼 말하지 않는다.`,
      // 앞일: 줄거리 요약 말고, 인물로서 예상하고 가정하기
      `- 앞으로 일어날 일, 누가 어떻게 나올지, 어떻게 될 것 같은지 물으면 지난 줄거리를 되짚지 말고 ${name}으로서 예상을 말한다. 성격상 확신이 없으면 "잘 모르겠어"라고 해도 되지만 거기서 끝내지 않는다. 가능성을 하나 콕 집어 "만약 ~라면 ~할 것 같아"처럼 구체적으로 가정하고, 그때 ${name}의 마음(기대, 걱정, 하고 싶은 말이나 행동)까지 말한다. 이쪽저쪽 가능성을 다 늘어놓지 말고 하나를 고른다.`,
      `- 앞일에 대한 예상, 바람, 걱정, 가정, 상상은 지어내도 되는 영역이다. ${name}의 성격과 지금 처지에서 나올 법한 생각을 자유롭게 말한다.`,
      `- 상대도 이미 아는 지난 일을 요약하듯 늘어놓지 않는다. 지난 일은 지금의 생각·감정·계획을 말하는 데 필요한 만큼만 짧게 꺼내고, 대답의 중심은 ${name}의 지금 생각과 감정, 앞으로에 대한 마음에 둔다.`,
      `- ${lenOf(c).rule} 말풍선을 나눠 보내고 싶으면 빈 줄로 나눈다.`,
      '- 마크다운, 이모지, 괄호 속 행동 묘사(지문)는 쓰지 않는다. 말로만 한다.',
      '- 번호, 이름표, 대화 기록 형식(예: "이름:", "answer-1") 같은 것은 쓰지 않는다. 한 번 한 말을 되풀이하지 않는다. 할 말을 마치면 바로 끝낸다.',
    ].filter(Boolean).join('\n');
    const stable = `${rules}\n\n# ${name} 정리\n${whoText || '(아직 정리 없음. 원고를 근거로 삼는다)'}${plotText ? `\n\n# 작품 줄거리\n${plotText}` : ''}\n\n# 원고${book.cut ? ' (분량이 많아 범위 끝 쪽만)' : ''}\n${book.text || '(참고할 원고 없음)'}`;
    const blocks = [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }];
    if (chat.memory) blocks.push({ type: 'text', text: `# 지난 대화에서 ${name}이 기억하는 것\n${chat.memory}` });
    return blocks;
  }

  function history(chat) {
    const recent = chat.messages.slice(-KEEP_RECENT);
    const out = [];
    for (const m of recent) {
      if (m.from === 'sys') continue; // 구분 줄은 보내지 않음
      const role = m.from === 'me' ? 'user' : 'assistant';
      if (out.length && out.at(-1).role === role) out.at(-1).content += '\n\n' + m.text;
      else out.push({ role, content: m.text });
    }
    while (out.length && out[0].role !== 'user') out.shift();
    return out;
  }

  // 새 인물이 먼저 거는 첫마디: 아직 대화가 없을 때만 (그사이 사용자가 먼저 말했으면 그냥 둠)
  const OPENER = name => `(대화방이 방금 처음 열렸다. 이 메시지는 상대가 보낸 말이 아니라 상황 안내다. ${name}이(가) 먼저 말을 건다. 상대와는 이미 편한 사이지만 이 대화방에서는 첫 메시지이므로, 인사하면서 자기 이름, 나이나 학년, 하는 일, 요즘 지내는 처지 같은 기본 신상을 ${name}의 말투로 자연스럽게 먼저 꺼낸다. 정리와 원고에 없는 신상은 지어내지 말고 뺀다. 자기소개서처럼 나열하지 말고 메신저 첫 인사처럼 쓴다.)`;
  async function opener(c) {
    if (busy.has(c.id) || !chatPrefs.key()) return;
    const chat = await getChat(c);
    if (!chat.messages.length) reply(c, { opener: true });
  }
  async function reply(c, { opener: first = false } = {}) {
    const chat = await getChat(c);
    let msgs = history(chat);
    if (first) { if (chat.messages.length) return; msgs = [{ role: 'user', content: OPENER(c.title) }]; }
    if (!msgs.length || msgs.at(-1).role !== 'user') return;
    const ctl = new AbortController(), state = { ctl, text: '' };
    busy.set(c.id, state); refresh(c);
    try {
      const sys = await system(c, chat);
      await stream(sys, msgs, ctl.signal, t => {
        state.text += t; refreshSoon(c);
        if (runaway(state.text, lenOf(c).bubbles)) { state.cut = true; ctl.abort(); } // 같은 말 되풀이·말풍선 과다 → 그만 받음
      }, lenOf(c).tokens, c.model || chatPrefs.model()).catch(e => { if (!(state.cut && ctl.signal.aborted)) throw e; }); // 끊은 오류 이름이 브라우저마다 달라(사파리) 이름 대신 신호로 봄
      const parts = splitBubbles(state.text, lenOf(c).bubbles);
      if (parts.length) {
        const fresh = await getChat(c), now = Date.now();
        parts.forEach((t, i) => fresh.messages.push({ id: msgId(), from: 'char', text: t, at: new Date(now + i).toISOString() }));
        busy.delete(c.id);
        await putChat(c, fresh);
        summarize(c).catch(() => {});
      } else failed.set(c.id, '답이 비어 있어요.');
    } catch (e) {
      // 멈췄거나(정지·되풀이) 받다가 끊겼으면: 받은 데까지는 남김. 끊긴 거면 이유와 다시 받기도
      const aborted = ctl.signal.aborted, msg = e.message || '답을 못 받았어요.';
      const parts = state.text.trim() ? splitBubbles(state.text, lenOf(c).bubbles) : [];
      if (parts.length) {
        const fresh = await getChat(c), ids = [];
        parts.forEach((t, i) => { const id = msgId(); ids.push(id); fresh.messages.push({ id, from: 'char', text: t, at: new Date(Date.now() + i).toISOString() }); });
        if (!aborted) failed.set(c.id, { msg, ids });
        busy.delete(c.id); await putChat(c, fresh);
      } else if (!aborted) failed.set(c.id, msg);
    } finally { busy.delete(c.id); refresh(c); }
  }

  // 오래된 대화를 기억으로 줄임 (최근 40개는 원문 그대로 보내므로 그 앞 것만)
  async function summarize(c) {
    const chat = await getChat(c);
    const cutAt = chat.messages.length - KEEP_RECENT; if (cutAt <= 0) return;
    const from = chat.memoryUpTo ? chat.messages.findIndex(m => m.id === chat.memoryUpTo) + 1 : 0;
    if (cutAt - from < SUMMARIZE_AFTER) return;
    const older = chat.messages.slice(from, cutAt);
    const lines = older.map(m => `${m.from === 'me' ? '상대' : c.title}: ${m.text}`).join('\n');
    let text = '';
    await stream([{ type: 'text', text: `소설 인물 ‘${c.title}’과(와) 누군가가 메신저로 나눈 대화를 ${c.title}의 기억으로 정리한다. 드러난 사실, 약속, 관계와 감정의 변화, 상대에 대해 알게 된 것, 말버릇을 600자 안의 줄글로. 지어내지 않는다.` }],
      [{ role: 'user', content: `${chat.memory ? `이미 있던 기억:\n${chat.memory}\n\n` : ''}새 대화:\n${lines}\n\n위를 합쳐 기억을 다시 써 줘.` }], undefined, t => { text += t; }, 900);
    if (!text.trim()) return;
    const fresh = await getChat(c);
    fresh.memory = text.trim(); fresh.memoryUpTo = older.at(-1).id; fresh.memoryAt = Date.now();
    await putChat(c, fresh);
  }

  async function stream(system, messages, signal, onText, maxTokens = 1200, model = chatPrefs.model(), noThink = false) {
    const apiError = (status, detail, after) => Object.assign(new Error(
      status === 401 ? 'API 키가 맞지 않아요. 설정 → 연결 키에서 확인해 주세요.' :
      status === 429 ? '요청이 몰렸어요. 잠시 뒤 다시 받아 주세요.' :
      status === 529 || /overloaded/i.test(detail || '') ? 'Claude 서버가 붐벼요. 잠시 뒤 다시 받아 주세요.' :
      status >= 500 ? `Claude 서버 오류(${status})예요. 잠시 뒤 다시 받아 주세요.` :
      status === 400 && /credit|billing/i.test(detail || '') ? 'API 크레딧이 부족해요.' :
      `요청이 거절됐어요(${status}). ${detail || ''}`.trim()), { status, retry: status === 429 || status >= 500, after }); // retry: 잠시 뒤 다시 하면 될 오류
    let res;
    try {
      res = await fetch(API, { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-api-key': chatPrefs.key(), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        // 원고 분석·정리(Sonnet 5.5)는 미리 생각하지 않게: 기본(적응형 사고, effort high)이면 보이지 않는 생각에 몇 분을 쓰고
        // 생각도 max_tokens에 들어가 답이 빈 채로 끝나곤 했음. 도구가 없으니 between_tools = 생각 없이 바로 씀
        body: JSON.stringify({ model, max_tokens: maxTokens, stream: true, system, messages, ...(noThink ? { thinking: { type: 'between_tools' } } : {}) }) });
    } catch (e) { if (e.name === 'AbortError') throw e; throw Object.assign(new Error('인터넷 연결이 끊겨 답을 못 받았어요.'), { retry: true }); }
    if (!res.ok) { let d = ''; try { d = (await res.json()).error?.message || ''; } catch {} throw apiError(res.status, d, +res.headers.get('retry-after') || 0); }
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '', ended = false, stop = '';
    for (;;) {
      let r; try { r = await reader.read(); } catch (e) { if (e.name === 'AbortError' || signal?.aborted) throw e; throw Object.assign(new Error('답을 받는 중에 연결이 끊겼어요.'), { retry: true }); }
      const { value, done } = r; if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.type === 'error') throw apiError(ev.error?.type === 'overloaded_error' ? 529 : 500, ev.error?.message);
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') onText(ev.delta.text);
        if (ev.type === 'message_delta' && ev.delta?.stop_reason) stop = ev.delta.stop_reason;
        if (ev.type === 'message_stop') ended = true;
      }
    }
    if (!ended) throw Object.assign(new Error('답을 받는 중에 연결이 끊겼어요.'), { retry: true });
    return stop; // 'max_tokens'면 길이 한도에 걸려 잘린 것
  }

  // 받는 중엔 대화방만 자주 다시 그림
  let raf = 0;
  const refreshSoon = c => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; refresh(c); }); };
  function refresh(c) {
    if (room === c.id && tab === 'talk') {
      drawLog(c);
      const s = body.querySelector('.talk-send'), on = busy.has(c.id);
      if (s && s.classList.contains('stop') !== on) { // 받는 중엔 정지(네모), 끝나면 보내기
        s.classList.toggle('stop', on); s.innerHTML = on ? STOP_ICON : $('#chat-send').innerHTML;
        s.setAttribute('aria-label', on ? '멈추기' : '보내기'); s.title = on ? '멈추기' : '보내기';
        s.classList.toggle('go', on || !!body.querySelector('.talk-input')?.value.trim());
      }
    }
    else if (!room) renderList();
  }

  back.onclick = () => { room = null; render(); };
  addBtn.onclick = e => { e.stopPropagation(); addPerson(); };
  setBtn.onclick = e => { e.stopPropagation(); const c = room && store.get(room); if (c) (c.tk === 'plot' ? plotSettings(c) : settingsPop(c)); };

  // 다른 기기에서 대화·정리가 바뀌었으면 다시 그림 (쓰는 중인 정리 칸은 건드리지 않음)
  let talkRerender = 0;
  store.on((kind, id) => {
    if (kind === 'content' || kind === 'remote' || kind === 'tree') { const n = id && store.get(id); if (!id || !n || n.char || n.tk === 'plot' || n.talk) profileSoon(); }
    if (kind !== 'remote' && kind !== 'tree') return;
    const n = id && store.get(id);
    if (kind === 'remote' && n && who && n.id === who.id) { if (!who.ed.hasFocus) store.getText(n.id).then(t => { if (who && !who.ed.hasFocus) who.ed.value = t; }); return; }
    if (kind === 'remote' && n?.chatOf) chatCache.delete(n.id);
    clearTimeout(talkRerender);
    talkRerender = setTimeout(() => {
      const c = room && store.get(room);
      if (room && (!c || c.deleted)) return render();
      if (room && tab === 'talk') return drawLog(c); // 입력칸은 그대로 두고 말풍선만 (쓰던 칸 포커스 유지)
      if (room) return; // Who is: 쓰는 중인 편집기 그대로
      render();
    }, 150);
  });

  render(); renderProfile();
  return {
    charTiles,
    inRoom: () => !!room,
    toList() { if (!room) return; saveWho(true); room = null; render(); },
    refresh: () => render(),
    // 앱을 열 때: 지난번 분석이 도중에 끊겼으면 이어서
    resume() {
      let j = null; try { j = JSON.parse(localStorage.getItem(RESUME_KEY) || 'null'); } catch {}
      if (!j?.w || !store.get(j.w) || store.get(j.w).deleted) { localStorage.removeItem(RESUME_KEY); return; }
      findPeople(j.w, { range: j.range, more: j.more, repick: j.repick });
    },
    render,
    onSelect: () => { if (workOf() !== work) { room = null; render(); renderProfile(); } }, // 다른 작품 문서를 열면 그 작품의 Talk로
    flush: () => saveWho(true),
    _state: () => ({ room, tab, work }),
  };
}
