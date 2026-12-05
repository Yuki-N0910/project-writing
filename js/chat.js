// 사이드바 아래쪽 Claude 대화창. Anthropic API를 브라우저에서 바로 호출한다 (키는 이 기기에만 저장).
const API = 'https://api.anthropic.com/v1/messages';
const KEY = 'writer.apiKey';
const MODEL = 'writer.model';
const HIST = 'writer.chat';
const SESS = 'writer.chatSessions';
export const MODELS = [['claude-sonnet-5-5', 'Sonnet 5.5 (빠름)'], ['claude-opus-5-5', 'Opus 5.5 (깊게)'], ['claude-haiku-5-5', 'Haiku 5.5 (가장 빠름)']];

export const chatPrefs = {
  key: () => localStorage.getItem(KEY) || '',
  setKey: v => (v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY)),
  model: () => localStorage.getItem(MODEL) || MODELS[0][0],
  setModel: v => localStorage.setItem(MODEL, v),
};

// 대화 세션: 입력창에 쓰면 새 세션, 지난 세션은 목록에서 골라 이어감
let sessions = [];
try { sessions = JSON.parse(localStorage.getItem(SESS)) || []; } catch {}
try { const old = JSON.parse(localStorage.getItem(HIST)); if (old?.length && !sessions.length) { sessions = [{ id: 's' + Date.now(), title: old[0].content.slice(0, 40), updatedAt: Date.now(), messages: old }]; localStorage.removeItem(HIST); } } catch {}
let current = null; // 열린 세션 id (null이면 목록)
let history = [];
/* 답변의 마크다운(**굵게**, *기울임*, `코드`, # 제목, - 목록, > 인용, ``` 코드 블록)을 화면용으로 바꿈.
   먼저 HTML을 전부 이스케이프하므로 답변 안의 태그는 글자로만 보임. */
const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = t => esc(t)
  .replace(/`([^`\n]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
  .replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
  .replace(/(^|[^*])\*([^*\s][^*\n]*?)\*(?!\*)/g, '$1<em>$2</em>')
  .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
export function md(src) {
  const lines = src.replace(/\r/g, '').split('\n'); const out = []; let list = null, para = [];
  const flushPara = () => { if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>` + list.items.map(i => '<li>' + inline(i) + '</li>').join('') + `</${list.tag}>`); list = null; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]; let m;
    if (/^\s*```/.test(l)) { flushPara(); flushList(); const code = []; while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]); out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>'); continue; }
    if (!l.trim()) { flushPara(); flushList(); continue; }
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { flushPara(); flushList(); out.push(`<h${Math.min(m[1].length + 2, 6)}>${inline(m[2])}</h${Math.min(m[1].length + 2, 6)}>`); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flushPara(); flushList(); out.push('<hr>'); continue; }
    if ((m = l.match(/^\s*>\s?(.*)$/))) { flushPara(); flushList(); out.push('<blockquote>' + inline(m[1]) + '</blockquote>'); continue; }
    if ((m = l.match(/^\s*[-*•]\s+(.*)$/)) || (m = l.match(/^\s*\d+[.)]\s+(.*)$/))) {
      const tag = /^\s*\d/.test(l) ? 'ol' : 'ul'; flushPara();
      if (list && list.tag !== tag) flushList(); if (!list) list = { tag, items: [] };
      list.items.push(m[1]); continue;
    }
    flushList(); para.push(l);
  }
  flushPara(); flushList();
  return out.join('');
}
// 길게 누르기(0.5초): 손가락·트랙패드·마우스 모두. 움직이면 취소. 복사는 손을 뗄 때 실행(아이패드 클립보드 허용 조건)
function longPress(el, { onArm, onFire }) {
  let t = null, sx = 0, sy = 0, armed = false, pid = null;
  const cancel = () => { clearTimeout(t); t = null; el.classList.remove('pressing'); };
  el.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    pid = e.pointerId; sx = e.clientX; sy = e.clientY; armed = false; el.classList.add('pressing');
    t = setTimeout(() => { t = null; armed = true; el.classList.remove('pressing'); onArm?.(); }, 500);
  });
  el.addEventListener('pointermove', e => { if (e.pointerId === pid && t && Math.hypot(e.clientX - sx, e.clientY - sy) > 8) cancel(); });
  el.addEventListener('pointerup', e => {
    if (e.pointerId !== pid) return; cancel();
    if (armed) { armed = false; el.dataset.lpDone = '1'; setTimeout(() => delete el.dataset.lpDone, 400); onFire(); }
  });
  el.addEventListener('pointercancel', () => { cancel(); armed = false; });
  el.addEventListener('click', e => { if (el.dataset.lpDone) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
}
function copyText(text) {
  const fallback = () => { const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0;top:0'; document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch {} ta.remove(); };
  try { const p = navigator.clipboard?.writeText(text); if (p) p.catch(fallback); else fallback(); } catch { fallback(); }
}
// 제목을 그 자리에서 고치기 (대화 머리줄·목록 공용)
function editInPlace(el, s, after) {
  if (el.isContentEditable) return;
  el.contentEditable = 'true'; el.classList.add('editing'); el.focus();
  const r = document.createRange(); r.selectNodeContents(el); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  let done = false;
  const finish = save => {
    if (done) return; done = true;
    el.contentEditable = 'false'; el.classList.remove('editing');
    const v = el.textContent.replace(/\s+/g, ' ').trim();
    if (save && v) { s.title = v; saveSessions(s); }
    el.textContent = s.title || '(제목 없음)'; el.scrollLeft = 0; after?.();
  };
  el.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true); el.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); el.blur(); }
  };
  el.addEventListener('blur', () => finish(true), { once: true });
}
// 바뀌면 드라이브로 올릴 표시 (다른 기기와 공유)
const changed = () => { localStorage.setItem('writer.chatsPending', '1'); window.dispatchEvent(new Event('writer-chats-changed')); };
const saveSessions = (s) => { if (s) s.rev = Date.now(); try { localStorage.setItem(SESS, JSON.stringify(sessions.slice(0, 50))); } catch {} changed(); };
const forget = id => { try { const d = JSON.parse(localStorage.getItem('writer.chatDeleted') || '{}'); d[id] = Date.now(); localStorage.setItem('writer.chatDeleted', JSON.stringify(d)); } catch {} };
const saveHist = () => {
  const s = sessions.find(x => x.id === current);
  if (s) { s.messages = history.slice(-60); s.updatedAt = Date.now(); s.rev = Date.now(); }
  changed();
  sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  try { localStorage.setItem(SESS, JSON.stringify(sessions.slice(0, 50))); } catch {}
};

/* 세션 줄을 왼쪽으로 밀면 오른쪽에서 '삭제' 버튼이 따라 나옴.
   손가락을 1:1로 따라가고, 놓을 때 속도를 반영해 열림/닫힘을 정함. 끝을 넘어가면 고무줄처럼 저항.
   트랙패드 두 손가락 가로 스크롤(wheel deltaX)로도 열림. 한 번에 한 줄만 열림. */
const DEL_W = 76;
export const swipe = (() => { // Talk 인물 목록도 같은 방식으로 씀
  let openRow = null, suppress = null;
  const xOf = el => { const m = new DOMMatrixReadOnly(getComputedStyle(el).transform); return m.m41 || 0; };
  const rubber = (over, dim = 120, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over));
  const place = (row, x, anim) => {
    row.classList.toggle('animating', !!anim);
    row.style.transform = x ? `translateX(${x}px)` : '';
    const wrap = row.parentElement;
    wrap.classList.toggle('open', x <= -DEL_W / 2);
    clearTimeout(wrap._hide);
    if (x < 0) wrap.classList.add('reveal');
    else wrap._hide = setTimeout(() => wrap.classList.remove('reveal'), anim ? 320 : 0); // 다 닫힌 뒤 숨김
  };
  const close = (wrap, anim = true) => { if (!wrap) return; place(wrap._row, 0, anim); if (openRow === wrap) openRow = null; };
  const open = wrap => { if (openRow && openRow !== wrap) close(openRow); place(wrap._row, -DEL_W, true); openRow = wrap; };
  // 다른 곳을 누르면 열린 줄이 닫힘
  document.addEventListener('pointerdown', e => { if (openRow && !openRow.contains(e.target)) close(openRow); }, true);
  const clampX = x => x > 0 ? rubber(x) : x < -DEL_W ? -DEL_W + rubber(x + DEL_W) : x;
  return {
    isOpen: wrap => openRow === wrap,
    consumeClick(wrap) {
      if (suppress === wrap) { suppress = null; return true; }
      if (openRow === wrap) { close(wrap); return true; } // 열린 줄을 누르면 닫기만
      return false;
    },
    attach(wrap, row) {
      wrap._row = row;
      let id = null, sx = 0, sy = 0, base = 0, dir = null, hist = [];
      row.addEventListener('pointerdown', e => {
        if (e.button > 0) return;
        id = e.pointerId; sx = e.clientX; sy = e.clientY; dir = null; hist = [[e.clientX, e.timeStamp]];
        base = xOf(row); // 움직이는 중이면 지금 보이는 위치에서 이어서 잡음
        if (base) place(row, base, false);
      });
      row.addEventListener('pointermove', e => {
        if (e.pointerId !== id) return;
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (!dir) {
          if (Math.hypot(dx, dy) < 8) return;
          dir = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
          if (dir === 'y') { id = null; return; }
          row.setPointerCapture(id);
          if (openRow && openRow !== wrap) close(openRow);
        }
        hist.push([e.clientX, e.timeStamp]); if (hist.length > 5) hist.shift();
        place(row, clampX(base + dx), false);
      });
      const end = e => {
        if (e.pointerId !== id) return; id = null;
        if (dir !== 'x') return;
        suppress = wrap; setTimeout(() => { if (suppress === wrap) suppress = null; }, 400);
        const [a, b] = [hist[0], hist[hist.length - 1]];
        const v = b[1] > a[1] ? (b[0] - a[0]) / (b[1] - a[1]) * 1000 : 0; // px/s
        const projected = xOf(row) + (v / 1000) * 0.99 / (1 - 0.99);     // 속도로 멈출 위치 예측
        projected < -DEL_W / 2 ? open(wrap) : close(wrap);
      };
      row.addEventListener('pointerup', end);
      row.addEventListener('pointercancel', end);
      // 트랙패드 가로 스크롤
      let wx = null, wt = null;
      wrap.addEventListener('wheel', e => {
        if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
        e.preventDefault();
        if (wx === null) { wx = xOf(row); if (openRow && openRow !== wrap) close(openRow); }
        wx -= e.deltaX; place(row, clampX(wx), false);
        clearTimeout(wt);
        wt = setTimeout(() => { const x = xOf(row); wx = null; x < -DEL_W / 2 ? open(wrap) : close(wrap); }, 120);
      }, { passive: false });
    },
  };
})();

export function initChat({ getContext, insertAtCursor, openSettings, isRepeatChar, tools, openMenu }) {
  const box = document.getElementById('chat-msgs');
  const input = document.getElementById('chat-input');
  const send = document.getElementById('chat-send');
  let busy = null;

  // 답이 시작되기까지 걸린 시간: 말풍선 오른쪽 아래 작은 회색 글씨 (12초, 1분 5초)
  const fmtTime = ms => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분${s % 60 ? ' ' + (s % 60) + '초' : ''}`; };
  const bubble = (role, text, meta) => {
    const b = document.createElement('div');
    b.className = 'msg ' + role;
    const t = document.createElement('div'); t.className = 'msg-text';
    t.set = v => { t.raw = v; if (role === 'assistant') t.innerHTML = md(v); else t.textContent = v; };
    t.set(text);
    b.append(t);
    t.time = ms => { b.querySelector('.msg-time')?.remove(); if (ms) b.append(Object.assign(document.createElement('div'), { className: 'msg-time', textContent: fmtTime(ms) })); };
    if (role === 'assistant') t.time(meta?.ms);
    // 말풍선을 길게 누르면 메뉴: 복사 (마크다운 기호는 빼고 보이는 글자 그대로) / 여기서 새 대화로 이어가기
    const copy = () => {
      copyText(role === 'assistant' ? t.innerText.replace(/\n{3,}/g, '\n\n').trim() : t.raw);
      b.classList.add('copied'); setTimeout(() => b.classList.remove('copied'), 1100);
    };
    longPress(b, {
      onArm: () => b.classList.add('armed'),
      onFire: () => {
        b.classList.remove('armed');
        if (!openMenu) return copy();
        const idx = [...box.querySelectorAll('.msg')].indexOf(b);
        openMenu(b, [
          { label: '복사', run: copy },
          busy || idx < 0 ? null : { label: '여기서 새 대화로 이어가기', run: () => branchAt(idx, role) },
        ].filter(Boolean));
      },
    });
    box.append(b);
    box.scrollTop = box.scrollHeight;
    return t;
  };

  // 대화 갈래: 이 말풍선까지의 대화를 복사해 새 대화를 열고 거기서 이어감 (원래 대화는 그대로)
  //  - Claude 답에서: 그 답까지 가져감  - 내 질문에서: 그 질문 앞까지 가져가고, 질문은 입력칸에 넣어 고쳐 보낼 수 있게
  function branchAt(i, role) {
    const src = sessions.find(x => x.id === current); if (!src) return;
    const upto = role === 'assistant' ? i + 1 : i;
    const base = (src.title || '대화').replace(/ \(이어가기( \d+)?\)$/, '');
    const n = sessions.filter(x => (x.title || '').startsWith(base + ' (이어가기')).length;
    const s = { id: 's' + Date.now(), title: `${base} (이어가기${n ? ' ' + (n + 1) : ''})`, updatedAt: Date.now(), from: src.id,
      messages: JSON.parse(JSON.stringify(history.slice(0, upto))) };
    sessions.unshift(s); current = s.id; history = s.messages; saveSessions(s); render();
    if (role === 'user') { input.value = src.messages[i]?.content || ''; autosize(); }
    input.focus();
    box.scrollTop = box.scrollHeight;
  }

  const back = document.getElementById('chat-back'), titleEl = document.getElementById('chat-title');
  function render() {
    box.replaceChildren();
    back.hidden = !current;
    document.getElementById('chat').classList.toggle('in-session', !!current); // 대화 안: 'AI' 대신 ‹ 제목
    titleEl.textContent = current ? (sessions.find(s => s.id === current)?.title || '') : '';
    if (!current) {
      // 세션 목록
      if (!chatPrefs.key()) {
        const p = document.createElement('button'); p.className = 'chat-empty';
        p.textContent = '설정에서 API 키를 넣으면 Claude와 대화할 수 있어요.'; p.onclick = openSettings; box.append(p); return;
      }
      if (!sessions.length) { const p = document.createElement('div'); p.className = 'chat-empty'; p.textContent = '아래에 질문을 쓰면 새 대화가 시작돼요. 열린 문서를 보고 답해요.'; box.append(p); return; }
      for (const s of sessions) {
        const wrap = document.createElement('div'); wrap.className = 'chat-sess-wrap';
        const del = document.createElement('button'); del.className = 'chat-sess-del'; del.textContent = '삭제'; del.tabIndex = -1;
        const b = document.createElement('button'); b.className = 'chat-sess';
        const t = document.createElement('span'); t.className = 'chat-sess-title'; t.textContent = s.title || '(제목 없음)';
        const d = document.createElement('span'); d.className = 'chat-sess-date'; d.textContent = new Date(s.updatedAt).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' });
        b.append(t, d);
        b.onclick = e => {
          if (swipe.consumeClick(wrap)) return;
          if (t.isContentEditable) return;
          // 제목 글자를 두 번 연속 누르면 그 자리에서 이름 바꾸기. 한 번이면 0.3초 뒤 대화 열기 (나머지 부분은 바로 열기)
          const open = () => { current = s.id; history = s.messages || []; render(); };
          if (e.target.closest('.chat-sess-title')) {
            if (b._openT) { clearTimeout(b._openT); b._openT = 0; editInPlace(t, s); return; }
            b._openT = setTimeout(() => { b._openT = 0; if (!t.isContentEditable) open(); }, 300);
            return;
          }
          open();
        };
        del.onclick = () => {
          wrap.style.height = wrap.offsetHeight + 'px'; wrap.offsetHeight;
          wrap.classList.add('removing'); wrap.style.height = '0px';
          setTimeout(() => { forget(s.id); sessions = sessions.filter(x => x.id !== s.id); saveSessions(); render(); }, 220);
        };
        wrap.append(del, b); swipe.attach(wrap, b);
        b.addEventListener('keydown', e => { if (t.isContentEditable && e.key === ' ') e.stopPropagation(); });
        box.append(wrap);
      }
      return;
    }
    if (!chatPrefs.key()) {
      const p = document.createElement('button'); p.className = 'chat-empty';
      p.textContent = '설정에서 API 키를 넣으면 Claude와 대화할 수 있어요.';
      p.onclick = openSettings; box.append(p); return;
    }
    if (!history.length) {
      const p = document.createElement('div'); p.className = 'chat-empty';
      p.textContent = '열린 문서를 보고 답해요. 예: "맞춤법 봐줘"';
      box.append(p);
    }
    history.forEach(m => bubble(m.role, m.content, m));
  }

  // Claude에게 보내고 답을 받음. AI가 도구(목록·읽기·찾기)를 쓰면 실행해서 결과를 돌려주고 이어서 답을 받음
  // 실패 이유를 알아듣기 쉬운 말로. retry: 잠깐 뒤 한 번 더 해볼 만한 실패
  const apiError = (status, detail) => {
    const e = new Error(
      status === 401 ? 'API 키가 맞지 않아요. 설정 → 연결 키에서 다시 확인해 주세요.' :
      status === 429 ? '요청이 너무 많이 몰렸어요. 잠시 뒤 다시 보내 주세요.' :
      status === 529 || /overloaded/i.test(detail || '') ? 'Claude 서버가 붐벼서 답을 못 받았어요. 잠시 뒤 다시 보내 주세요.' :
      status >= 500 ? `Claude 서버 오류(${status})로 답을 못 받았어요. 잠시 뒤 다시 보내 주세요.` :
      status === 400 && /credit|billing/i.test(detail || '') ? 'API 크레딧이 부족해요. Anthropic 콘솔에서 결제 상태를 확인해 주세요.' :
      `요청이 거절됐어요(${status}). ${detail || ''}`.trim());
    e.retry = status === 429 || status === 529 || status >= 500 || /overloaded/i.test(detail || '');
    return e;
  };
  async function callOnce(system, messages, out, state, { final = false } = {}) {
    // 길게 반복되는 앞부분(지침·원고·지금까지 대화)은 캐시: 문서를 더 읽으러 갈 때마다 처음부터 다시 읽히지 않게
    const msgs = messages.map((m, i) => {
      if (i !== messages.length - 1) return m;
      const c = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content.map(b => ({ ...b }));
      c[c.length - 1] = { ...c[c.length - 1], cache_control: { type: 'ephemeral' } };
      return { role: m.role, content: c };
    });
    let res;
    try {
      res = await fetch(API, {
        method: 'POST', signal: busy.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': chatPrefs.key(),
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({ model: chatPrefs.model(), max_tokens: 8000, stream: true,
          system, messages: msgs,
          tools: tools?.defs || undefined,
          // 마지막 차례엔 도구를 못 쓰게 해서 반드시 글로 답하게 함
          tool_choice: tools?.defs && final ? { type: 'none' } : undefined }),
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      const err = new Error('인터넷 연결이 끊겨 답을 못 받았어요. 연결을 확인하고 다시 보내 주세요.'); err.retry = true; throw err;
    }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).error?.message || ''; } catch {}
      throw apiError(res.status, detail);
    }
    const blocks = []; let stop = null; let ended = false;
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.type === 'error') throw apiError(ev.error?.type === 'overloaded_error' ? 529 : 500, ev.error?.message);
        if (ev.type === 'message_stop') ended = true;
        if (ev.type === 'content_block_start') blocks[ev.index] = ev.content_block.type === 'tool_use' ? { ...ev.content_block, json: '' } : { type: 'text', text: '' };
        if (ev.type === 'content_block_delta') {
          const b = blocks[ev.index]; if (!b) continue;
          if (ev.delta.type === 'text_delta') { b.text += ev.delta.text; state.text += ev.delta.text; state.onText?.(); out.set(state.text); box.scrollTop = box.scrollHeight; }
          if (ev.delta.type === 'input_json_delta') b.json += ev.delta.partial_json;
        }
        if (ev.type === 'message_delta' && ev.delta?.stop_reason) stop = ev.delta.stop_reason;
      }
    }
    if (!ended && !stop) { const e = new Error('답을 받는 중에 연결이 끊겼어요.'); e.retry = !state.text; throw e; }
    const content = blocks.filter(Boolean).map(b => b.type === 'tool_use'
      ? { type: 'tool_use', id: b.id, name: b.name, input: (() => { try { return JSON.parse(b.json || '{}'); } catch { return {}; } })() }
      : { type: 'text', text: b.text }).filter(b => b.type === 'tool_use' || b.text);
    return { content, stop };
  }

  async function ask() {
    const q = input.value.trim();
    if (!q || busy) return;
    if (!chatPrefs.key()) { openSettings(); return; }
    input.value = ''; autosize();
    if (!current) { // 목록에서 쓰면 새 세션
      const s = { id: 's' + Date.now(), title: q.replace(/\s+/g, ' ').slice(0, 40), updatedAt: Date.now(), messages: [] };
      sessions.unshift(s); current = s.id; history = s.messages; render();
    }
    if (!history.length) box.replaceChildren();
    history.push({ role: 'user', content: q }); saveHist();
    bubble('user', q);
    const out = bubble('assistant', '');
    const started = Date.now();
    const wrap = out.parentElement; wrap.classList.add('pending');
    const status = document.createElement('div'); status.className = 'msg-status'; wrap.append(status);
    // 보내자마자 바로 알림. 글이 오기 전까지는 무엇을 하는 중인지와 걸린 시간을 계속 보여 줌
    busy = new AbortController();
    send.classList.add('busy'); send.title = '중지';
    let phase = '요청을 받았어요. 살펴보는 중', t0 = Date.now(), streaming = false;
    const showStatus = () => { const sec = Math.round((Date.now() - t0) / 1000); status.textContent = streaming ? '' : `${phase}… ${sec >= 3 ? sec + '초' : ''}`.trim(); };
    const setPhase = p => { phase = p; t0 = Date.now(); streaming = false; showStatus(); };
    showStatus(); const tick = setInterval(showStatus, 1000);
    const ctx = await getContext();
    const system = '당신은 한국어로 소설을 쓰는 작가를 돕는 편집자입니다. 짧고 구체적으로 답하고, 고쳐 쓴 문장을 줄 때는 설명 없이 문장만 따로 주세요.\n' +
      '작가의 원고 전체에 접근할 수 있습니다. 다른 화나 설정이 필요하면 "보이지 않는다"고 하지 말고 도구(list_documents, read_document, search)로 직접 찾아 읽으세요.\n' +
      '도구를 쓰기 전에는 먼저 무엇을 확인할지 한 문장으로 말하세요 (예: "3화와 설정집을 확인하고 답할게요."). 도구는 꼭 필요한 만큼만, 많아도 네 번 안에서 쓰고, 마지막에는 반드시 글로 답하세요.\n' +
      '메모 속 [이미지: 이름 #img_…] 줄은 작가가 붙인 그림이에요. 내용이 필요하면 view_image로 보세요. 원고 속 ⟦커서⟧는 작가의 커서 위치예요.';
    // 캐시는 앞에서부터 같은 만큼만 재사용됨: 잘 안 바뀌는 것(지침·목록·폴더 메모)을 앞에, 자주 바뀌는 지금 문서를 뒤에
    const c = typeof ctx === 'string' ? { stable: ctx, doc: '' } : (ctx || {});
    const systemBlocks = [{ type: 'text', text: system + (c.stable || ''), cache_control: { type: 'ephemeral' } }];
    if (c.doc) systemBlocks.push({ type: 'text', text: c.doc, cache_control: { type: 'ephemeral' } });
    let firstMs = 0; // 답이 시작되기까지 걸린 시간 (첫 글자가 온 때)
    const state = { text: '', onText: () => { if (!firstMs) firstMs = Date.now() - started; if (!streaming) { streaming = true; showStatus(); } } };
    const msgs = history.slice(-20).map(m => ({ role: m.role, content: m.content }));
    const MAX_ROUNDS = 6;
    // 서버가 붐비거나 잠깐 끊기면 한 번 더 시도
    const call = async final => {
      try { return await callOnce(systemBlocks, msgs, out, state, { final }); }
      catch (e) {
        if (!e.retry || e.name === 'AbortError') throw e;
        setPhase('잠깐 끊겨서 다시 시도하는 중'); await new Promise(r => setTimeout(r, 2500));
        return await callOnce(systemBlocks, msgs, out, state, { final });
      }
    };
    let note = '', answered = false;
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const final = round === MAX_ROUNDS - 1;
        if (round > 0) setPhase('읽은 내용을 바탕으로 답을 쓰는 중');
        const { content, stop } = await call(final);
        if (stop === 'max_tokens') note = '(답이 길이 제한에 걸려 여기서 잘렸어요. "이어서"라고 보내면 계속 써요.)';
        if (stop === 'refusal') note = '(Claude가 이 요청에는 답하지 않았어요.)';
        const uses = content.filter(b => b.type === 'tool_use');
        if (stop !== 'tool_use' || !uses.length || !tools) break;
        msgs.push({ role: 'assistant', content });
        const results = [];
        for (const u of uses) {
          setPhase(tools.label(u.name, u.input).replace(/…$/, ''));
          let r; try { r = await tools.run(u.name, u.input); } catch (e) { r = '오류: ' + e.message; }
          results.push({ type: 'tool_result', tool_use_id: u.id, content: Array.isArray(r) ? r : String(r) }); // 이미지 보기는 그림이 함께 감
        }
        msgs.push({ role: 'user', content: results });
        if (state.text && !/\n$/.test(state.text)) { state.text += '\n\n'; }
      }
      let text = state.text.trim();
      if (!text) text = '답을 만들지 못했어요. 질문을 조금 더 구체적으로 바꿔서 다시 보내 주세요.';
      if (note) text += '\n\n' + note;
      history.push({ role: 'assistant', content: text, ms: firstMs || Date.now() - started }); answered = true;
    } catch (e) {
      if (e.name === 'AbortError') { history.push({ role: 'assistant', content: (state.text.trim() ? state.text.trim() + ' ' : '') + '(중지함)' }); answered = true; }
      else { out.set((state.text ? state.text + '\n\n' : '') + '⚠︎ ' + e.message); history.pop(); input.value = q; }
    } finally {
      clearInterval(tick);
      status.remove();
      wrap.classList.remove('pending');
      if (answered) { out.set(history[history.length - 1].content); out.time(history[history.length - 1].ms); } // 오류면 오류 글을 그대로 둠 (앞 답으로 덮지 않게)
      saveHist(); busy = null; send.classList.remove('busy'); send.title = '보내기';
    }
  }

  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 140) + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => {
    if (isRepeatChar(e)) { e.preventDefault(); input.setRangeText(e.key, input.selectionStart, input.selectionEnd, 'end'); autosize(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); ask(); }
  });
  // 대화 안 제목: 두 번 연속 눌러야 이름 바꾸기
  let titleT = 0;
  titleEl.onclick = () => {
    if (titleEl.isContentEditable) return;
    if (Date.now() - titleT < 400) { titleT = 0; const s = sessions.find(x => x.id === current); if (s) editInPlace(titleEl, s); }
    else titleT = Date.now();
  };
  send.onclick = () => (busy ? busy.abort() : ask());
  back.onclick = () => { if (busy) busy.abort(); current = null; history = []; render(); };
  // 접기: 접으면 'AI'와 접기 버튼만 보임
  const chatEl = document.getElementById('chat');
  const applyFold = f => { chatEl.classList.toggle('folded', f); document.body.classList.toggle('chat-folded', f); chatEl.querySelector('.chat-fold .caret').classList.toggle('open', !f); };
  applyFold(localStorage.getItem('writer.chatFolded') === '1');
  document.getElementById('chat-fold').onclick = () => { const f = !chatEl.classList.contains('folded'); localStorage.setItem('writer.chatFolded', f ? '1' : ''); applyFold(f); };
  render();
  // 다른 기기에서 바뀐 대화를 받았을 때 (답을 받는 중이면 끝난 뒤 다음 동기화 때)
  function reload() {
    if (busy) return;
    try { sessions = JSON.parse(localStorage.getItem(SESS)) || []; } catch {}
    const s = sessions.find(x => x.id === current);
    if (current && !s) { current = null; history = []; } else if (s) history = s.messages || [];
    render();
  }
  return { render, reload };
}
