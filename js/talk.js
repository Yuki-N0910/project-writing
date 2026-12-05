// Talk: 작품(맨 위 폴더)마다 인물과 메신저처럼 대화하는 탭.
//  - 목록: 인물 대화방 (얼굴 · 이름 · 마지막 말 · 시각 · 안 읽은 수). + 로 인물 추가 (이름 · 성별 · 참고할 원고 범위)
//  - 대화방: 위쪽 칩 'Talk' | 'Who is he/she?' / 'Who are they?'
//      Talk: 말풍선 대화. 인물은 Who is 정리 + 범위 안 원고 + 지난 대화 기억으로 그 인물답게 답함
//      Who is: 그 인물에 대한 줄글 정리 (드라이브 '작품/Talk/{이름}.txt' — 드라이브에서 직접 고쳐도 됨)
//  - 대화 기록은 드라이브 '작품/Talk/{이름} 대화.json' (기기끼리 메시지 단위로 합침, talkdata.js)
import { store } from './store.js';
import { sync } from './sync.js';
import { chatPrefs } from './chat.js';
import { parseChat, serializeChat, msgId } from './talkdata.js';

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
const GENDERS = [['he', 'He'], ['she', 'She'], ['they', 'They']];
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

// 받침에 맞는 조사: jo('지아','이','가') → '지아가' (한글이 아니면 '이(가)'처럼 둘 다)
export function jo(w, withB, noB) {
  const ch = (w || '').trim().slice(-1), code = ch.charCodeAt(0) - 0xAC00;
  if (code < 0 || code > 11171) return `${w}${withB}(${noB})`;
  return w + (code % 28 ? withB : noB);
}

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
  const people = w => { const f = talkFolder(w); return f ? store.children(f.id, { notes: true }).filter(n => n.char) : []; };
  const seen = () => { try { return JSON.parse(localStorage.getItem('writer.talkSeen') || '{}'); } catch { return {}; } };
  const markSeen = (id, at) => { const s = seen(); if (!at || (s[id] && s[id] >= at)) return; s[id] = at; localStorage.setItem('writer.talkSeen', JSON.stringify(s)); };
  const docsOf = w => (w ? store.descendantsDocs(w) : []);
  // 참고 원고: 작품 폴더 바로 안의 문서 중 시작 ~ 끝 (하위 폴더 속 문서는 안 봄). 인물 노드 rfrom·rto (없으면 처음부터·끝까지)
  const workDocs = w => (w ? store.children(w).filter(n => n.type === 'doc') : []);
  function rangeOf(c) {
    // 1.8.1에서 체크로 고른 것 → 첫 문서 ~ 마지막 문서
    if (!c.rfrom && !c.rto) { try { const r = JSON.parse(localStorage.getItem('writer.talkRefs') || '{}')[c.id]; if (Array.isArray(r) && r.length) return { rfrom: r[0], rto: r.at(-1) }; } catch {} }
    return { rfrom: c.rfrom || null, rto: c.rto || null };
  }
  function pickedDocs(c) {
    const docs = workDocs(workOf(c.id)), { rfrom, rto } = rangeOf(c);
    let i0 = rfrom ? docs.findIndex(d => d.id === rfrom) : 0, i1 = rto ? docs.findIndex(d => d.id === rto) : docs.length - 1;
    if (i0 < 0) i0 = 0; if (i1 < 0) i1 = docs.length - 1;
    if (i0 > i1) [i0, i1] = [i1, i0];
    return docs.slice(i0, i1 + 1);
  }
  // 시작 ~ 끝 버튼. 누르면 바로 아래에 스크롤 목록이 펼쳐지고, 하나 고르면 닫힘
  function rangePicker(w, init, onChange) {
    const docs = workDocs(w), val = { ...init };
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
      const row = (id, text) => { const on = id === cur; const b = el('button', { type: 'button', role: 'option', 'aria-selected': String(on), class: 'talk-pick-row' + (on ? ' on' : '') + (id ? '' : ' all'), onclick: e => { e.stopPropagation(); val[open] = id; const k = open; open = null; draw(); onChange(k, id); } }, el('span', { class: 'talk-pick-chk' }), el('span', { class: 'talk-pick-name', text })); b.firstChild.innerHTML = check; return b; };
      list.replaceChildren(row(null, open === 'rfrom' ? '처음부터' : '끝까지'), ...docs.map(d => row(d.id, d.title)));
      if (!docs.length) list.append(el('p', { class: 'talk-pick-empty', text: '작품 폴더 바로 안에 문서가 없어요.' }));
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
    $('#talk').classList.toggle('in-room', !!room); // AI 탭처럼: 대화방 안에선 'Talk' 대신 ‹ 제목
    title.replaceChildren();
    if (room) await renderRoom(); else await renderList();
  }

  async function renderList() {
    saveWho(true); who = null;
    body.className = 'talk-body is-list';
    if (!work) { body.replaceChildren(el('p', { class: 'syn-empty', text: '작품 폴더 안의 문서를 열면 그 작품의 인물이 보여요.' })); return; }
    const list = people(work);
    if (!list.length) {
      body.replaceChildren(el('p', { class: 'syn-empty', text: '아직 인물이 없어요. 위의 + 를 눌러 인물을 추가하세요.' }));
      return;
    }
    const s = seen();
    const rows = await Promise.all(list.map(async c => {
      const chat = await getChat(c), last = chat.messages.at(-1);
      const unread = chat.messages.filter(m => m.from === 'char' && (!s[c.id] || m.at > s[c.id])).length;
      let preview = last ? last.text : '';
      if (!preview) { const t = (await store.getText(c.id)).trim(); preview = t ? t.split('\n')[0] : '대화를 시작해 보세요'; }
      const isBusy = busy.has(c.id);
      return { c, at: last?.at || new Date(c.createdAt || 0).toISOString(), node: el('button', { type: 'button', class: 'talk-row', 'aria-label': `${c.title}와(과) 대화`, onclick: () => openRoom(c.id) },
        face(c, 44),
        el('span', { class: 'talk-row-main' },
          el('span', { class: 'talk-row-top' }, el('b', { class: 'talk-name', text: c.title }), el('span', { class: 'talk-when', text: last ? when(last.at) : '' })),
          el('span', { class: 'talk-row-bot' }, el('span', { class: 'talk-prev' + (isBusy ? ' typing' : '') + (last ? '' : ' none'), text: isBusy ? '입력 중…' : preview }),
            unread ? el('span', { class: 'talk-badge', text: String(unread), 'aria-label': `안 읽은 메시지 ${unread}개` }) : null))) };
    }));
    rows.sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : 0));
    body.replaceChildren(...rows.map(r => r.node));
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
    if (f && !b) frag.append(el('div', { class: 'talk-fail' }, el('span', { text: f }), el('button', { type: 'button', class: 'inline-ok', text: '다시 받기', onclick: () => { failed.delete(c.id); reply(c, { opener: !chat.messages.length }); } })));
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
      return [el('h3', { text: '인물 추가' }),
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

  function openRoom(id) { room = id; tab = 'talk'; render(); }

  /* ── 원고에서 인물 정리: 범위 원고를 끝까지 읽고 Who is에 외모·성격·말투·관계·겪은 일 ──
     원고가 길면 나눠 읽어 사실을 모은 뒤 합침. 정리 칸이 비어 있을 때만 채움 (다시 정리는 바꿈) */
  const SCAN_CHUNK = 60000; // 조각이 작을수록 한 번에 뽑는 양이 줄어 길이 한도에 덜 걸리고 빨리 끝남 (1.9.4: 120k → 60k)
  const SCAN_PAR = 3;       // 조각을 동시에 몇 개까지 읽을지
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
    const state = { done: doneOf(saved), total: chunks.length, phase: 'read', got: 0, retry: '', ctl };
    scans.set(c.id, state);
    let tickT = 0; const tick = () => { if (!tickT) tickT = setTimeout(() => { tickT = 0; if (scans.get(c.id) === state) redrawScan(c); }, 400); };
    redrawScan(c);
    const keep = () => localStorage.setItem(scanKey(c.id), JSON.stringify(saved));
    keep();
    const release = keepAwake();
    // 서버가 붐비거나(429·5xx) 연결이 끊기면 잠시 뒤 다시 (앱을 벗어나 끊겼으면 돌아올 때까지 기다렸다가)
    const retrying = async run => {
      for (let n = 0; ; n++) {
        try { const r = await run(); if (state.retry) { state.retry = ''; tick(); } return r; } catch (e) {
          if (e.name === 'AbortError' || !e.retry || n >= 4) throw e;
          const why = e.status === 429 ? '요청 몰림' : e.status === 529 || /붐벼/.test(e.message) ? '서버 혼잡' : e.status ? '서버 오류' : '연결 끊김';
          state.retry = `${why}, 다시 시도 중`; redrawScan(c);
          await visible(); await wait((e.after || [3, 8, 20, 40][n]) * 1000, ctl.signal);
        }
      }
    };
    // 길이 한도(max_tokens)에 걸려 잘리면 끊긴 답 + '이어 써' 사용자 메시지로 이어 받음 (최신 모델은 prefill을 400으로 거절)
    // 원고 조각은 캐시해 두어, 이어 받을 때 다시 읽는 값이 거의 들지 않게 함
    const ask1 = async (system, user, tokens) => {
      let out = '';
      for (let k = 0; k < 3; k++) {
        const msgs = [{ role: 'user', content: [{ type: 'text', text: user, cache_control: { type: 'ephemeral' } }] }];
        if (out) msgs.push({ role: 'assistant', content: out.trimEnd() }, { role: 'user', content: CONTINUE });
        let part = '';
        const stop = await retrying(() => { state.got -= part.length; part = ''; return stream([{ type: 'text', text: system }], msgs, ctl.signal, t => { part += t; state.got += t.length; tick(); }, tokens); });
        if (stop === 'refusal') throw new Error('Claude가 이 원고로는 정리를 거절했어요.');
        if (!out) { out = part; } else { const joined = joinCont(out, part); if (joined.length <= out.trimEnd().length) break; out = joined; } // 새로 이어진 게 없으면 그만
        if (stop !== 'max_tokens') break;
      }
      return out.trim();
    };
    try {
      // 1단계: 조각을 나눠(동시에 몇 개씩) 읽으며 이 인물에 대한 사실 모으기
      const todo = saved.notes.map((n, k) => (n == null ? k : -1)).filter(k => k >= 0);
      const worker = async () => {
        while (todo.length && !ctl.signal.aborted) {
          const k = todo.shift();
          const note = await ask1(EXTRACT(name), chunks[k], 6000);
          if (ctl.signal.aborted) return;
          saved.notes[k] = note; keep(); state.done++; tick();
        }
      };
      await Promise.all(Array.from({ length: Math.min(SCAN_PAR, todo.length) }, () => worker().catch(e => { ctl.abort(); throw e; }))); // 하나가 실패하면 나머지도 멈추고 그 이유를 보여 줌
      const useful = saved.notes.filter(n => n && !/^없음[.\s]*$/.test(n));
      if (!useful.length) { localStorage.removeItem(scanKey(c.id)); scanErr.set(c.id, `참고 원고에서 ‘${name}’${jo(name, '을', '를').slice(name.length)} 찾지 못했어요. 이름이 원고와 같은지, 참고 원고 범위가 맞는지 확인해 주세요.`); return; }
      // 2단계: 하나로 합쳐 정해진 모양으로 (조각이 하나여도 모양을 맞추려고 거침)
      state.phase = 'compose'; state.got = 0; redrawScan(c);
      const summary = await ask1(COMPOSE(name, c.gender), useful.map((n, i) => `# 부분 ${i + 1}\n${n}`).join('\n\n'), 8000);
      const text = cleanSummary(summary, name);
      if (!text) throw new Error('정리한 내용이 비어 있어요.');
      const now = (await store.getText(c.id)).trim();
      if (!now || saved.replace) await store.setText(c.id, text);
      else await store.setText(c.id, `${now}\n\n— 원고에서 정리한 내용 —\n${text}`); // 그사이 직접 쓴 게 있으면 지우지 않고 뒤에 붙임
      localStorage.removeItem(scanKey(c.id));
      sync.soon(1000);
      if (who?.id === c.id) { const t = await store.getText(c.id); who.ed.value = t; who.loaded = true; who.hint.hidden = !!t.trim(); }
      if (greet || saved.greet) { scans.delete(c.id); opener(c); } // 새 인물: 정리가 끝나면 먼저 말을 걺
    } catch (e) {
      if (e.name !== 'AbortError') scanErr.set(c.id, `원고 정리가 ${state.total > 1 && state.phase === 'read' ? `${state.done}/${state.total}에서 ` : ''}멈췄어요. ${e.message || ''}`.trim());
    } finally { release(); clearTimeout(tickT); scans.delete(c.id); redrawScan(c); }
  }
  // 1단계 지시: 원고 조각에서 이 인물에 대한 사실 모으기
  const EXTRACT = name => [
    `소설 원고 조각에서 인물 ‘${name}’에 대해 알 수 있는 것만 뽑는다. 원고에 근거한 것만 쓰고 지어내지 않는다.`,
    `나중에 여러 조각을 합쳐 정리할 메모이므로 핵심만 짧게 쓴다. 한 줄은 한 문장 이내, 전체 60줄 이내. 같은 내용을 되풀이하지 않는다.`,
    `아래 항목 제목 아래에 "- "로 시작하는 줄로 적는다. 어느 회차인지는 ‘## 제목’을 보고 줄 끝에 [4화]처럼 붙인다.`,
    `기본(나이·연령대·학년·직업 등) / 외모 / 성격 / 말투(존댓말·반말을 누구에게 쓰는지, 말버릇, 어미) / 대사(${name}이(가) 실제로 한 말을 원문 그대로, 누구에게 한 말인지 함께, 말투가 잘 드러나는 것 최대 5개) / 관계(인물마다 관계와 서로 부르는 호칭) / 겪은 일(중요한 일만 일어난 순서대로) / 속마음·비밀(서술로 드러난 것) / 변화(호칭·말투·관계·외모·성격이 바뀐 것과 언제부터인지)`,
    `${name}이(가) 이 조각에 나오지 않으면 "없음"이라고만 쓴다. 원고에 없는 항목은 비워 두고 "나오지 않음" 같은 말은 쓰지 않는다. 메모 말고 다른 말(인사, 설명, 질문)은 쓰지 않는다.`,
  ].join('\n');
  // 2단계 지시: 모은 것을 Who is 모양으로
  const COMPOSE = (name, g) => [
    `소설 인물 ‘${name}’에 대해 원고 여러 부분에서 모은 내용을 하나로 합쳐, 작가가 보고 고칠 인물 정리 파일을 쓴다. 지어내지 않는다. 겹치는 건 합치고, 앞뒤가 다르면 나중 것을 따른다.`,
    '모양:',
    '- 항목 제목을 한 줄로 쓰고, 그 아래에 "- "로 시작하는 줄로 쓴다. 마크다운 기호(#, **)는 쓰지 않는다. 내용이 없는 항목은 뺀다.',
    '- 항목 순서: 기본 / 외모 / 성격 / 말투 / 관계 / 겪은 일 / 속마음·비밀',
    '- 정리 파일 내용만 쓴다. 첫 줄은 바로 "기본"으로 시작하고, 제목 줄(예: "○○ 인물 정리")이나 작가에게 하는 말·설명·질문은 앞뒤 어디에도 쓰지 않는다.',
    '- 원고에 나오지 않는 것은 "나오지 않음"이라고 쓰지 말고 아예 뺀다.',
    '- 모은 내용이 부족하거나 중간에 끊겨 보여도 있는 것만으로 끝까지 정리한다. 더 보내 달라고 하지 않는다.',
    '- 전체 길이는 한글 5000자 안쪽으로, 항목마다 핵심만.',
    '- 출처(몇 화에서 나왔는지)는 적지 않는다. [4화] 같은 표시도 모두 지운다.',
    '- 단, 이야기 중에 바뀐 것은 언제부터 바뀌었는지 문장으로 적는다. 예: "처음에는 유세린이라는 풀네임으로 부르다가 4화부터 세린이라고 부르기 시작". 회차는 제목 앞 번호(4화)처럼 짧게.',
    `- 말투: 존댓말·반말을 누구에게 쓰는지, 말버릇, 어미, 문장 길이를 쓰고, 마지막에 "대표 대사" 줄 아래에 ${name}의 말투가 가장 잘 드러나는 실제 대사 5개 정도를 원문 그대로 따옴표에 넣는다. 누구에게 한 말인지만 짧게 붙이고 회차는 적지 않는다.`,
    '- 관계: 인물마다 한 줄. 관계와 서로 부르는 호칭. 바뀐 게 있으면 위 방식으로.',
    '- 겪은 일: 회차별 목록이 아니라 시간 순서대로 이어지는 줄거리로 한두 문단 쓴다. "몇 화에서"는 쓰지 않는다. 예: "1년 전 병원에서 세린이를 우연히 알게 되었고, 이후 ~~일을 겪으며 친해지게 되어 결국 겨울 무렵 사귀게 되었다."',
  ].join('\n');
  // 정리 결과를 줄글 파일에 맞게: 마크다운 기호(#, **)를 걷어 냄
  const HEADS = ['기본', '외모', '성격', '말투', '관계', '겪은 일', '속마음·비밀', '속마음', '비밀'];
  function cleanSummary(t, name) {
    let lines = t.replace(/^#+\s*/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*[*•]\s+/gm, '- ').replace(/\s*\[[^\]\n]{1,20}화\]/g, '').split('\n');
    const isHead = l => HEADS.includes(l.trim().replace(/[:：]$/, ''));
    const first = lines.findIndex(isHead); if (first > 0) lines = lines.slice(first); // 제목 줄 등 앞부분 버림
    const cut = lines.findIndex(l => /^\s*(-{3,}|—{2,}|_{3,})\s*$/.test(l)); if (cut > 0) lines = lines.slice(0, cut); // '---' 뒤 설명 버림
    lines = lines.filter(l => !/(원고에|원고에서|본문에)\s*(나오지|언급되지|드러나지|나와 있지)\s*않/.test(l)); // "나오지 않음" 줄
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  // 정리 진행·실패를 한 줄로: Who is 위 상태 줄과 Talk 대화창 위 띠가 같은 내용을 보여 줌
  function scanView(c) {
    const sc = scans.get(c.id), err = scanErr.get(c.id), half = savedScan(c.id);
    const resume = () => scanBook(c, { resume: true });
    if (sc) {
      const got = sc.got > 0 && !sc.retry ? ` · ${sc.got.toLocaleString()}자` : '';
      const base = sc.phase === 'compose' ? `정리 합치는 중${got}` : `원고 읽는 중 ${sc.done}/${sc.total}${got}`;
      return { busy: true, text: sc.retry ? `${base} · ${sc.retry}` : base };
    }
    if (err) return { bad: true, text: err, btn: half ? ['이어서 정리', resume] : ['다시 정리', () => scanBook(c)] };
    if (half) return { text: `원고 정리가 중간에 멈췄어요 (${doneOf(half)}/${half.total})`, btn: ['이어서 정리', resume] }; // 앱을 닫는 등으로 끊김
    return null;
  }
  const viewEls = v => [el('span', { class: 'talk-scan-msg' }, ...(v.busy ? [el('span', { class: 'talk-scan-dot' })] : []), v.text), // 점은 글 첫 줄 옆에 붙음
    v.btn ? el('button', { type: 'button', class: 'inline-ok', text: v.btn[0], onclick: v.btn[1] }) : null].filter(Boolean);
  function scanStatus(c) {
    const st = who?.id === c.id && who.status; if (!st) return;
    const v = scanView(c) || (who.loaded && !who.ed.value.trim() ? { text: '아직 정리가 없어요. 참고 원고를 읽고 외모·성격·말투·관계·겪은 일을 정리할 수 있어요.', btn: ['원고에서 정리하기', () => scanBook(c)] } : null);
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
    const whoText = (await store.getText(c.id)).trim();
    const book = await bookText(c);
    const name = c.title;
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
      `- 근거는 아래 ‘${name} 정리’와 ‘원고’다. 원고에 나온 일은 ${name}이 직접 겪었거나 아는 만큼 기억한다.`,
      book.last && !book.all ? `- ${name}은(는) 원고 ‘${book.last}’까지의 일만 안다. 그 뒤의 일은 모른다.` : '',
      `- 이미 있었던 일 중 자료에 없는 것(과거사·가족·비밀 같은 큰 설정)은 새로 지어내 못 박지 않는다. 그럴 땐 "잘 모르겠어", "기억 안 나"처럼 솔직하게 말한다.`,
      // 앞일: 줄거리 요약 말고, 인물로서 예상하고 가정하기
      `- 앞으로 일어날 일, 누가 어떻게 나올지, 어떻게 될 것 같은지 물으면 지난 줄거리를 되짚지 말고 ${name}으로서 예상을 말한다. 성격상 확신이 없으면 "잘 모르겠어"라고 해도 되지만 거기서 끝내지 않는다. 가능성을 하나 콕 집어 "만약 ~라면 ~할 것 같아"처럼 구체적으로 가정하고, 그때 ${name}의 마음(기대, 걱정, 하고 싶은 말이나 행동)까지 말한다. 이쪽저쪽 가능성을 다 늘어놓지 말고 하나를 고른다.`,
      `- 앞일에 대한 예상, 바람, 걱정, 가정, 상상은 지어내도 되는 영역이다. ${name}의 성격과 지금 처지에서 나올 법한 생각을 자유롭게 말한다.`,
      `- 상대도 이미 아는 지난 일을 요약하듯 늘어놓지 않는다. 지난 일은 지금의 생각·감정·계획을 말하는 데 필요한 만큼만 짧게 꺼내고, 대답의 중심은 ${name}의 지금 생각과 감정, 앞으로에 대한 마음에 둔다.`,
      `- ${lenOf(c).rule} 말풍선을 나눠 보내고 싶으면 빈 줄로 나눈다.`,
      '- 마크다운, 이모지, 괄호 속 행동 묘사(지문)는 쓰지 않는다. 말로만 한다.',
      '- 번호, 이름표, 대화 기록 형식(예: "이름:", "answer-1") 같은 것은 쓰지 않는다. 한 번 한 말을 되풀이하지 않는다. 할 말을 마치면 바로 끝낸다.',
    ].filter(Boolean).join('\n');
    const stable = `${rules}\n\n# ${name} 정리\n${whoText || '(아직 정리 없음. 원고를 근거로 삼는다)'}\n\n# 원고${book.cut ? ' (분량이 많아 범위 끝 쪽만)' : ''}\n${book.text || '(참고할 원고 없음)'}`;
    const blocks = [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }];
    if (chat.memory) blocks.push({ type: 'text', text: `# 지난 대화에서 ${name}이 기억하는 것\n${chat.memory}` });
    return blocks;
  }

  function history(chat) {
    const recent = chat.messages.slice(-KEEP_RECENT);
    const out = [];
    for (const m of recent) {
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
      }, lenOf(c).tokens).catch(e => { if (!(state.cut && e.name === 'AbortError')) throw e; });
      const parts = splitBubbles(state.text, lenOf(c).bubbles);
      if (parts.length) {
        const fresh = await getChat(c), now = Date.now();
        parts.forEach((t, i) => fresh.messages.push({ id: msgId(), from: 'char', text: t, at: new Date(now + i).toISOString() }));
        busy.delete(c.id);
        await putChat(c, fresh);
        summarize(c).catch(() => {});
      } else failed.set(c.id, '답이 비어 있어요.');
    } catch (e) {
      if (e.name !== 'AbortError') failed.set(c.id, e.message || '답을 못 받았어요.');
      else if (state.text.trim()) { // 멈춘 데까지는 남김
        const fresh = await getChat(c);
        splitBubbles(state.text, lenOf(c).bubbles).forEach((t, i) => fresh.messages.push({ id: msgId(), from: 'char', text: t, at: new Date(Date.now() + i).toISOString() }));
        busy.delete(c.id); await putChat(c, fresh);
      }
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

  async function stream(system, messages, signal, onText, maxTokens = 1200) {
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
        body: JSON.stringify({ model: chatPrefs.model(), max_tokens: maxTokens, stream: true, system, messages }) });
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
  setBtn.onclick = e => { e.stopPropagation(); const c = room && store.get(room); if (c) settingsPop(c); };

  // 다른 기기에서 대화·정리가 바뀌었으면 다시 그림 (쓰는 중인 정리 칸은 건드리지 않음)
  let talkRerender = 0;
  store.on((kind, id) => {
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

  render();
  return {
    render,
    onSelect: () => { if (workOf() !== work) { room = null; render(); } }, // 다른 작품 문서를 열면 그 작품의 Talk로
    flush: () => saveWho(true),
    _state: () => ({ room, tab, work }),
  };
}
