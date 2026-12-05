// Talk 대화 기록 (드라이브 '{인물} 대화.json'). 메시지는 한 줄에 하나씩 적어 사람이 열어 봐도 읽히게.
// { character, memory, memoryUpTo, memoryAt, cleared, messages: [{ id, from: 'me' | 'char' | 'sys', text, at }] }  (sys: '이제 26화까지 알아요' 같은 구분 줄)
//  - memory: 오래된 대화를 줄인 기억 (memoryUpTo까지의 메시지를 요약)
//  - cleared: '대화 지우기'를 한 시각. 그 전 메시지는 합칠 때도 되살아나지 않음

export function parseChat(text) {
  let d = {};
  try { d = text ? JSON.parse(text) : {}; } catch { d = {}; }
  const messages = Array.isArray(d.messages) ? d.messages.filter(m => m && m.id && typeof m.text === 'string' && (m.from === 'me' || m.from === 'char' || m.from === 'sys')) : [];
  return { character: d.character || '', memory: d.memory || '', memoryUpTo: d.memoryUpTo || '', memoryAt: d.memoryAt || 0, cleared: d.cleared || 0, messages };
}

export function serializeChat(c) {
  const head = JSON.stringify({ character: c.character || '', memory: c.memory || '', memoryUpTo: c.memoryUpTo || '', memoryAt: c.memoryAt || 0, cleared: c.cleared || 0 });
  const msgs = (c.messages || []).map(m => '  ' + JSON.stringify({ id: m.id, from: m.from, text: m.text, at: m.at }));
  return head.slice(0, -1) + ',\n "messages": [\n' + msgs.join(',\n') + '\n ]\n}\n';
}

const time = m => Date.parse(m.at) || 0;
const order = (a, b) => time(a) - time(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// 두 기기에서 따로 이어 간 대화를 메시지 id로 합침 (같은 메시지는 하나만)
export function mergeChat(aText, bText) {
  const a = parseChat(aText), b = parseChat(bText);
  const cleared = Math.max(a.cleared, b.cleared);
  const byId = new Map();
  for (const m of [...a.messages, ...b.messages]) if (time(m) > cleared && !byId.has(m.id)) byId.set(m.id, m);
  const mem = (a.memoryAt || 0) >= (b.memoryAt || 0) ? a : b;
  const out = { character: b.character || a.character, memory: mem.memory, memoryUpTo: mem.memoryUpTo, memoryAt: mem.memoryAt, cleared, messages: [...byId.values()].sort(order) };
  if (cleared && mem.memoryAt && mem.memoryAt <= cleared) { out.memory = ''; out.memoryUpTo = ''; out.memoryAt = 0; }
  return serializeChat(out);
}

export const msgId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
