// 사이드바 아래쪽 Claude 대화창. Anthropic API를 브라우저에서 바로 호출한다 (키는 이 기기에만 저장).
const API = 'https://api.anthropic.com/v1/messages';
const KEY = 'writer.apiKey';
const MODEL = 'writer.model';
const HIST = 'writer.chat';
export const MODELS = [['claude-sonnet-5-5', 'Sonnet 5.5 (빠름)'], ['claude-opus-5-5', 'Opus 5.5 (깊게)'], ['claude-haiku-5-5', 'Haiku 5.5 (가장 빠름)']];

export const chatPrefs = {
  key: () => localStorage.getItem(KEY) || '',
  setKey: v => (v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY)),
  model: () => localStorage.getItem(MODEL) || MODELS[0][0],
  setModel: v => localStorage.setItem(MODEL, v),
};

let history = [];
try { history = JSON.parse(localStorage.getItem(HIST)) || []; } catch {}
const saveHist = () => { try { localStorage.setItem(HIST, JSON.stringify(history.slice(-60))); } catch {} };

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
      const ins = document.createElement('button'); ins.textContent = '커서에 넣기';
      ins.onclick = () => insertAtCursor(t.textContent);
      const cp = document.createElement('button'); cp.textContent = '복사';
      cp.onclick = () => navigator.clipboard?.writeText(t.textContent).then(() => { cp.textContent = '복사됨'; setTimeout(() => (cp.textContent = '복사'), 1200); }).catch(() => {});
      bar.append(ins, cp); b.append(bar);
    }
    box.append(b);
    box.scrollTop = box.scrollHeight;
    return t;
  };

  function render() {
    box.replaceChildren();
    if (!chatPrefs.key()) {
      const p = document.createElement('button'); p.className = 'chat-empty';
      p.textContent = '설정에서 Anthropic API 키를 넣으면 여기서 Claude와 대화할 수 있어요. (지금 열린 문서를 같이 보여줍니다)';
      p.onclick = openSettings; box.append(p); return;
    }
    if (!history.length) {
      const p = document.createElement('div'); p.className = 'chat-empty';
      p.textContent = '지금 열린 문서를 보고 답해요. 예: "이 장면 긴장감 살려줘", "맞춤법 봐줘"';
      box.append(p);
    }
    history.forEach(m => bubble(m.role, m.content));
  }

  async function ask() {
    const q = input.value.trim();
    if (!q || busy) return;
    if (!chatPrefs.key()) { openSettings(); return; }
    input.value = ''; autosize();
    if (!history.length) box.replaceChildren();
    history.push({ role: 'user', content: q }); saveHist();
    bubble('user', q);
    const out = bubble('assistant', '');
    out.parentElement.classList.add('pending');
    const ctx = await getContext();
    const system = '당신은 한국어로 소설을 쓰는 작가를 돕는 편집자입니다. 짧고 구체적으로 답하고, 고쳐 쓴 문장을 줄 때는 설명 없이 문장만 따로 주세요.' +
      (ctx ? `\n\n지금 작가가 보고 있는 원고 "${ctx.title}":\n<원고>\n${ctx.text}\n</원고>` : '');
    busy = new AbortController();
    send.textContent = '중지';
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
      saveHist(); busy = null; send.textContent = '보내기';
    }
  }

  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 140) + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => {
    if (isRepeatChar(e)) { e.preventDefault(); input.setRangeText(e.key, input.selectionStart, input.selectionEnd, 'end'); autosize(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); ask(); }
  });
  send.onclick = () => (busy ? busy.abort() : ask());
  document.getElementById('chat-clear').onclick = () => { if (busy) busy.abort(); history = []; saveHist(); render(); };
  render();
  return { render };
}
