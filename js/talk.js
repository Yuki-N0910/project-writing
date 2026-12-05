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
    if (f && !b) frag.append(el('div', { class: 'talk-fail' }, el('span', { text: f }), el('button', { type: 'button', class: 'inline-ok', text: '다시 받기', onclick: () => { failed.delete(c.id); reply(c); } })));
    if (!chat.messages.length && !b) frag.append(el('p', { class: 'syn-empty talk-hint', text: `${c.title}에게 말을 걸어 보세요. ${whoLabel(c.gender)}에 정리한 내용과 참고 원고를 바탕으로 ${c.title}답게 대답해요.` }));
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
      ed.addEventListener('input', () => { hint.hidden = !!ed.value.trim(); clearTimeout(me.timer); me.timer = setTimeout(() => saveWho(), 700); });
      ed.addEventListener('blur', () => saveWho());
      store.getText(c.id).then(t => { if (who === me) { ed.value = t; me.loaded = true; hint.hidden = !!t.trim(); } });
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
        if (!(await confirmBox('대화를 지울까요?', `${c.title}와(과)의 대화가 모두 지워져요. ${whoLabel(c.gender)} 정리는 그대로 남아요.`, '지우기'))) return;
        const chat = await getChat(c); chat.messages = []; chat.memory = ''; chat.memoryUpTo = ''; chat.memoryAt = 0; chat.cleared = Date.now();
        await putChat(c, chat); render();
      } },
      '-',
      { label: '인물 삭제', danger: true, run: async () => {
        if (!(await confirmBox(`‘${c.title}’을(를) 삭제할까요?`, `${whoLabel(c.gender)} 정리와 대화가 휴지통으로 가요. 휴지통에서 되살릴 수 있어요.`, '삭제'))) return;
        busy.get(c.id)?.ctl.abort();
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
    room = c.id; tab = 'who'; // 처음엔 정리부터
    h.showPanel();
    render();
    scanBook(c); // 범위 원고를 끝까지 읽고 Who is에 정리
  }

  function openRoom(id) { room = id; tab = 'talk'; render(); }

  /* ── 원고에서 인물 정리: 범위 원고를 끝까지 읽고 Who is에 외모·성격·말투·관계·겪은 일 ──
     원고가 길면 나눠 읽어 사실을 모은 뒤 합침. 정리 칸이 비어 있을 때만 채움 (다시 정리는 바꿈) */
  const SCAN_CHUNK = 120000;
  const rangeDocs = async c => pickedDocs(c);
  async function scanBook(c, { replace = false } = {}) {
    if (scans.has(c.id)) return;
    scanErr.delete(c.id);
    if (!chatPrefs.key()) { scanErr.set(c.id, '원고를 읽어 정리하려면 설정 → 연결 키에 Claude API 키가 필요해요.'); redrawWho(c); return; }
    const docs = await rangeDocs(c);
    const chunks = []; let cur = '';
    for (const d of docs) {
      const piece = `## ${d.title}\n${await store.getText(d.id)}\n\n`;
      if (cur && cur.length + piece.length > SCAN_CHUNK) { chunks.push(cur); cur = ''; }
      for (let i = 0; i < piece.length; i += SCAN_CHUNK) { const part = piece.slice(i, i + SCAN_CHUNK); if (cur.length + part.length > SCAN_CHUNK) { chunks.push(cur); cur = ''; } cur += part; }
    }
    if (cur.trim()) chunks.push(cur);
    if (!chunks.length) return;
    const name = c.title, state = { done: 0, total: chunks.length };
    scans.set(c.id, state); redrawWho(c);
    const ask1 = async (system, user, tokens) => { let out = ''; await stream([{ type: 'text', text: system }], [{ role: 'user', content: user }], undefined, t => { out += t; }, tokens); return out.trim(); };
    const SECTIONS = '외모 / 성격 / 말투 / 관계 / 겪은 일 / 그 밖에';
    try {
      const notes = [];
      for (const ch of chunks) { // 나눠 읽으며 사실 모으기
        notes.push(await ask1(`소설 원고에서 인물 ‘${name}’에 대해 알 수 있는 사실만 뽑는다. 원고에 근거한 것만, 지어내지 않는다. ${SECTIONS}로 묶어 짧은 줄로 적고, 겪은 일에는 어느 회차인지(## 제목) 괄호로 붙인다. ${name}이(가) 이 부분에 안 나오면 "없음"이라고만 쓴다.`, ch, 3000));
        state.done++; redrawWho(c);
      }
      const useful = notes.filter(n => n && !/^없음[.\s]*$/.test(n));
      if (!useful.length) { scanErr.set(c.id, `참고 원고에서 ‘${name}’을(를) 찾지 못했어요. 이름이 원고와 같은지, 참고 원고 범위가 맞는지 확인해 주세요.`); return; }
      const summary = useful.length === 1 ? useful[0] : await ask1(
        `소설 인물 ‘${name}’에 대해 원고 여러 부분에서 모은 사실을 하나로 합쳐 정리한다. 겹치는 건 합치고, 앞뒤가 다르면 나중 회차 쪽을 따르되 바뀐 것을 적는다. 지어내지 않는다.`,
        useful.map((n, i) => `# 부분 ${i + 1}\n${n}`).join('\n\n'), 3500);
      const text = cleanSummary(summary, name);
      const now = (await store.getText(c.id)).trim();
      if (!now || replace) await store.setText(c.id, text);
      else await store.setText(c.id, `${now}\n\n— 원고에서 정리한 내용 —\n${text}`); // 그사이 직접 쓴 게 있으면 지우지 않고 뒤에 붙임
      sync.soon(1000);
      if (who?.id === c.id) { const t = await store.getText(c.id); who.ed.value = t; who.loaded = true; who.hint.hidden = !!t.trim(); }
    } catch (e) {
      scanErr.set(c.id, `원고 정리를 못 했어요. ${e.message || ''}`.trim());
    } finally { scans.delete(c.id); redrawWho(c); }
  }
  // 정리 결과를 줄글 파일에 맞게: 마크다운 기호(#, **)를 걷어 냄
  function cleanSummary(t, name) {
    return t.replace(/^#+\s*/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*[*•]\s+/gm, '- ').replace(/\n{3,}/g, '\n\n').trim();
  }
  // 정리 진행·실패 줄만 바꿈 (쓰던 정리 칸은 그대로)
  function scanStatus(c) {
    const st = who?.id === c.id && who.status; if (!st) return;
    const sc = scans.get(c.id), err = scanErr.get(c.id);
    st.hidden = !sc && !err; st.classList.toggle('bad', !sc && !!err);
    if (sc) st.replaceChildren(el('span', { class: 'talk-scan-dot' }), el('span', { text: sc.total > 1 ? `원고를 읽고 정리하는 중… (${sc.done}/${sc.total})` : '원고를 읽고 정리하는 중…' }));
    else if (err) st.replaceChildren(el('span', { class: 'talk-scan-msg', text: err }), el('button', { type: 'button', class: 'inline-ok', text: '다시 정리', onclick: () => { scanErr.delete(c.id); scanBook(c); } }));
    if (sc) who.hint.hidden = true; else who.hint.hidden = !!who.ed.value.trim();
  }
  const redrawWho = c => { if (room === c.id && tab === 'who' && who?.id === c.id) scanStatus(c); else if (!room) renderList(); };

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
      `- 처음부터 끝까지 ${name}으로서, ${name}의 말투·성격·가치관·기억으로만 대답한다. AI라는 것, 소설 속 인물이라는 것, 자료를 읽었다는 것은 말하지 않는다.`,
      `- 근거는 아래 ‘${name} 정리’와 ‘원고’다. 원고에 나온 일은 ${name}이 직접 겪었거나 아는 만큼 기억한다.`,
      book.last && !book.all ? `- ${name}은(는) 원고 ‘${book.last}’까지의 일만 안다. 그 뒤의 일은 모른다.` : '',
      `- 자료에 없는 것을 물으면 ${name}이라면 할 법하게 대답하되, 과거사·가족·비밀 같은 큰 설정을 새로 지어내 못 박지 않는다. 그럴 땐 피하지 말고 "잘 모르겠어", "생각해 본 적 없어"처럼 솔직하게 말한다.`,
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

  async function reply(c) {
    const chat = await getChat(c);
    const msgs = history(chat);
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
    const apiError = (status, detail) => new Error(
      status === 401 ? 'API 키가 맞지 않아요. 설정 → 연결 키에서 확인해 주세요.' :
      status === 429 ? '요청이 몰렸어요. 잠시 뒤 다시 받아 주세요.' :
      status === 529 || /overloaded/i.test(detail || '') ? 'Claude 서버가 붐벼요. 잠시 뒤 다시 받아 주세요.' :
      status >= 500 ? `Claude 서버 오류(${status})예요. 잠시 뒤 다시 받아 주세요.` :
      status === 400 && /credit|billing/i.test(detail || '') ? 'API 크레딧이 부족해요.' :
      `요청이 거절됐어요(${status}). ${detail || ''}`.trim());
    let res;
    try {
      res = await fetch(API, { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-api-key': chatPrefs.key(), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: chatPrefs.model(), max_tokens: maxTokens, stream: true, system, messages }) });
    } catch (e) { if (e.name === 'AbortError') throw e; throw new Error('인터넷 연결이 끊겨 답을 못 받았어요.'); }
    if (!res.ok) { let d = ''; try { d = (await res.json()).error?.message || ''; } catch {} throw apiError(res.status, d); }
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '', ended = false;
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.type === 'error') throw apiError(ev.error?.type === 'overloaded_error' ? 529 : 500, ev.error?.message);
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') onText(ev.delta.text);
        if (ev.type === 'message_stop') ended = true;
      }
    }
    if (!ended) throw new Error('답을 받는 중에 연결이 끊겼어요.');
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
