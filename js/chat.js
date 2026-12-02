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
const saveSessions = () => { try { localStorage.setItem(SESS, JSON.stringify(sessions.slice(0, 50))); } catch {} };
const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const saveHist = () => {
  const s = sessions.find(x => x.id === current);
  if (s) { s.messages = history.slice(-60); s.updatedAt = Date.now(); }
  sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  try { localStorage.setItem(SESS, JSON.stringify(sessions.slice(0, 50))); } catch {}
};

/* 세션 줄을 왼쪽으로 밀면 오른쪽에서 '삭제' 버튼이 따라 나옴.
   손가락을 1:1로 따라가고, 놓을 때 속도를 반영해 열림/닫힘을 정함. 끝을 넘어가면 고무줄처럼 저항.
   트랙패드 두 손가락 가로 스크롤(wheel deltaX)로도 열림. 한 번에 한 줄만 열림. */
const DEL_W = 76;
const swipe = (() => {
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
  const close = (wrap, anim = true) => { if (!wrap) return; place(wrap.querySelector('.chat-sess'), 0, anim); if (openRow === wrap) openRow = null; };
  const open = wrap => { if (openRow && openRow !== wrap) close(openRow); place(wrap.querySelector('.chat-sess'), -DEL_W, true); openRow = wrap; };
  // 다른 곳을 누르면 열린 줄이 닫힘
  document.addEventListener('pointerdown', e => { if (openRow && !openRow.contains(e.target)) close(openRow); }, true);
  const clampX = x => x > 0 ? rubber(x) : x < -DEL_W ? -DEL_W + rubber(x + DEL_W) : x;
  return {
    consumeClick(wrap) {
      if (suppress === wrap) { suppress = null; return true; }
      if (openRow === wrap) { close(wrap); return true; } // 열린 줄을 누르면 닫기만
      return false;
    },
    attach(wrap, row) {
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

export function initChat({ getContext, insertAtCursor, openSettings, isRepeatChar }) {
  const box = document.getElementById('chat-msgs');
  const input = document.getElementById('chat-input');
  const send = document.getElementById('chat-send');
  let busy = null;

  const bubble = (role, text) => {
    const b = document.createElement('div');
    b.className = 'msg ' + role;
    const t = document.createElement('div'); t.className = 'msg-text'; t.textContent = text;
    b.append(t);
    if (role === 'assistant') {
      const bar = document.createElement('div'); bar.className = 'msg-tools';
      const cp = document.createElement('button'); cp.className = 'icon msg-copy'; cp.title = '복사'; cp.setAttribute('aria-label', '복사'); cp.innerHTML = ICON_COPY;
      cp.onclick = () => navigator.clipboard?.writeText(t.textContent).then(() => { cp.innerHTML = ICON_CHECK; cp.title = '복사됨'; setTimeout(() => { cp.innerHTML = ICON_COPY; cp.title = '복사'; }, 1200); }).catch(() => {});
      bar.append(cp); b.append(bar);
    }
    box.append(b);
    box.scrollTop = box.scrollHeight;
    return t;
  };

  const back = document.getElementById('chat-back'), titleEl = document.getElementById('chat-title');
  function render() {
    box.replaceChildren();
    back.hidden = !current;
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
        b.onclick = () => { if (swipe.consumeClick(wrap)) return; current = s.id; history = s.messages || []; render(); };
        del.onclick = () => {
          wrap.style.height = wrap.offsetHeight + 'px'; wrap.offsetHeight;
          wrap.classList.add('removing'); wrap.style.height = '0px';
          setTimeout(() => { sessions = sessions.filter(x => x.id !== s.id); saveSessions(); render(); }, 220);
        };
        wrap.append(del, b); swipe.attach(wrap, b);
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
    history.forEach(m => bubble(m.role, m.content));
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
    out.parentElement.classList.add('pending');
    const ctx = await getContext();
    const system = '당신은 한국어로 소설을 쓰는 작가를 돕는 편집자입니다. 짧고 구체적으로 답하고, 고쳐 쓴 문장을 줄 때는 설명 없이 문장만 따로 주세요.' +
      (ctx ? `\n\n지금 작가가 보고 있는 원고 "${ctx.title}":\n<원고>\n${ctx.text}\n</원고>` : '');
    busy = new AbortController();
    send.classList.add('busy'); send.title = '중지';
    let text = '';
    try {
      const res = await fetch(API, {
        method: 'POST', signal: busy.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': chatPrefs.key(),
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({ model: chatPrefs.model(), max_tokens: 4096, stream: true, system, messages: history.slice(-20) }),
      });
      if (!res.ok) {
        let msg = `오류 ${res.status}`;
        try { msg += ': ' + ((await res.json()).error?.message || ''); } catch {}
        if (res.status === 401) msg = 'API 키가 맞지 않아요. 설정에서 다시 확인해 주세요.';
        throw new Error(msg);
      }
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          try {
            const ev = JSON.parse(line.slice(5));
            if (ev.type === 'content_block_delta' && ev.delta?.text) { text += ev.delta.text; out.textContent = text; box.scrollTop = box.scrollHeight; }
            if (ev.type === 'error') throw new Error(ev.error?.message || '오류');
          } catch (e) { if (e.message && !(e instanceof SyntaxError)) throw e; }
        }
      }
      history.push({ role: 'assistant', content: text || '(빈 답변)' });
    } catch (e) {
      if (e.name === 'AbortError') history.push({ role: 'assistant', content: text + ' (중지함)' });
      else { out.textContent = (text ? text + '\n\n' : '') + '⚠︎ ' + e.message; history.pop(); input.value = q; }
    } finally {
      out.parentElement.classList.remove('pending');
      if (history[history.length - 1]?.role === 'assistant') out.textContent = history[history.length - 1].content;
      saveHist(); busy = null; send.classList.remove('busy'); send.title = '보내기';
    }
  }

  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 140) + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => {
    if (isRepeatChar(e)) { e.preventDefault(); input.setRangeText(e.key, input.selectionStart, input.selectionEnd, 'end'); autosize(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); ask(); }
  });
  titleEl.onclick = () => {
    const s = sessions.find(x => x.id === current); if (!s || titleEl.isContentEditable) return;
    titleEl.contentEditable = 'true'; titleEl.classList.add('editing'); titleEl.focus();
    const r = document.createRange(); r.selectNodeContents(titleEl); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    let done = false;
    const finish = save => {
      if (done) return; done = true;
      titleEl.contentEditable = 'false'; titleEl.classList.remove('editing');
      const v = titleEl.textContent.replace(/\s+/g, ' ').trim();
      if (save && v) { s.title = v; saveSessions(); }
      titleEl.textContent = s.title; titleEl.scrollLeft = 0;
    };
    titleEl.onkeydown = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (isRepeatChar(e)) { e.preventDefault(); document.execCommand('insertText', false, e.key); return; }
      if (e.key === 'Enter') { e.preventDefault(); finish(true); titleEl.blur(); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); titleEl.blur(); }
    };
    titleEl.addEventListener('blur', () => finish(true), { once: true });
  };
  send.onclick = () => (busy ? busy.abort() : ask());
  back.onclick = () => { if (busy) busy.abort(); current = null; history = []; render(); };
  // 접기: 접으면 'AI'와 접기 버튼만 보임
  const chatEl = document.getElementById('chat');
  const applyFold = f => { chatEl.classList.toggle('folded', f); document.body.classList.toggle('chat-folded', f); chatEl.querySelector('.chat-fold .caret').classList.toggle('open', !f); };
  applyFold(localStorage.getItem('writer.chatFolded') === '1');
  document.getElementById('chat-fold').onclick = () => { const f = !chatEl.classList.contains('folded'); localStorage.setItem('writer.chatFolded', f ? '1' : ''); applyFold(f); };
  render();
  return { render };
}
