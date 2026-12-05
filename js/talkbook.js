// 원고 분석 (원고에서 인물 찾기 · 줄거리): 화면·API와 상관없는 계산만 모음
//  - 범위 원고를 6만 자 안팎 묶음으로 나눔 (회차 순서 그대로, 같은 원고면 같은 묶음 → 바뀐 묶음만 다시 읽음)
//  - 묶음마다 Claude가 쓴 메모를 읽어 등장·인물 사실·관계·줄거리로 나눔
//  - 묶음들의 메모를 합쳐 같은 인물(다른 이름 포함)을 하나로 묶고, 중요도 점수를 매김

// 회차 표시: 제목은 '1 - 그 여자, 뭔가 이상해'처럼 제각각이라 Claude가 다르게 옮겨 적기 쉬움 → 문서마다 짧은 고정 표시 [E…]를 붙여 그대로 옮기게 함
export const epKey = id => { let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return 'E' + h.toString(36).slice(0, 5).toUpperCase(); };
// 회차를 사람이 읽는 짧은 이름으로: '12 - 미소' → '12화', '프롤로그' → '프롤로그'
export const epLabel = title => { const m = String(title).match(/^\s*(\d+)(?!\d)/); return m ? `${Number(m[1])}화` : String(title); };
export const GROUP_CHARS = 30000; // 1.13.0: 60k → 30k (묶음이 작을수록 메모가 짧아 빨리 끝나고, 여러 개를 동시에 읽음)

// 묶음: [{ sig, docs:[{id,title}], text }]. sig는 '문서id:글자수'를 이은 것 (한 문서가 길면 ':조각번호/조각 수'까지)
export function groupDocs(docs, getText, limit = GROUP_CHARS) {
  const groups = []; let cur = null;
  const close = () => { if (cur && cur.text.trim()) groups.push(cur); cur = null; };
  for (const d of docs) {
    const body = getText(d.id) || '';
    const piece = `## [${epKey(d.id)}] ${d.title}\n${body}\n\n`;
    if (piece.length > limit) { // 한 회차가 너무 길면 그 회차만 여러 묶음으로
      close();
      const n = Math.ceil(piece.length / limit);
      for (let i = 0, k = 0; i < piece.length; i += limit, k++) {
        const part = (i ? `## [${epKey(d.id)}] ${d.title} (이어서)\n` : '') + piece.slice(i, i + limit);
        groups.push({ sig: `${d.id}:${body.length}:${k}/${n}`, docs: [{ id: d.id, title: d.title }], text: part });
      }
      continue;
    }
    if (cur && cur.text.length + piece.length > limit) close();
    if (!cur) cur = { sigs: [], docs: [], text: '' };
    cur.sigs.push(`${d.id}:${body.length}`); cur.docs.push({ id: d.id, title: d.title }); cur.text += piece;
  }
  close();
  for (const g of groups) if (g.sigs) { g.sig = g.sigs.join(','); delete g.sigs; }
  return groups;
}

// 메모 파일 (Talk 폴더 안 숨은 .json): { kind, groups: { sig: { at, docs:[id], text } } }
export function parseMemo(text) {
  try { const m = JSON.parse(text || '{}'); if (m && typeof m.groups === 'object') return { kind: 'talk-memo', groups: m.groups }; } catch {}
  return { kind: 'talk-memo', groups: {} };
}
export const serializeMemo = m => JSON.stringify({ kind: 'talk-memo', groups: m.groups }, null, 1);
// 두 기기에서 따로 읽었으면 묶음별로 합침 (같은 묶음이면 나중 것)
export function mergeMemo(a, b) {
  const A = parseMemo(a), B = parseMemo(b), out = { ...A.groups };
  for (const [k, v] of Object.entries(B.groups)) if (!out[k] || (v.at || 0) > (out[k].at || 0)) out[k] = v;
  return serializeMemo({ groups: out });
}

const ROLES = { 중심: 3, 주요: 2, 조연: 1, 배경: 0, 언급: 0.3 };
const LINES = { 많음: 1, 보통: 0.5, 적음: 0.2, 없음: 0 };
const GENERIC = new Set(['엄마', '아빠', '어머니', '아버지', '선생님', '쌤', '형', '누나', '언니', '오빠', '동생', '할머니', '할아버지', '사장님', '선배', '후배', '아저씨', '아줌마', '그', '그녀', '걔', '얘']);
// 받침에 맞는 조사: jo('지아','이','가') → '지아가' (한글이 아니면 '이(가)'처럼 둘 다)
export function jo(w, withB, noB) {
  const ch = (w || '').trim().slice(-1), code = ch.charCodeAt(0) - 0xAC00;
  if (code < 0 || code > 11171) return `${w}${withB}(${noB})`;
  return w + (code % 28 ? withB : noB);
}
const clean = s => (s || '').replace(/[*"“”‘’]/g, '').trim();

// 묶음 하나의 메모 → { seen:[{ep,name,role,lines,pov}], people:[{name,call,aliases,gender,notes:[]}], rels:[], plot:[{ep,text}] }
export function parseExtract(text, docs = []) {
  const out = { seen: [], people: [], rels: [], plot: [] };
  let sec = '', person = null;
  const matchEp = raw => {
    const t = clean(raw).replace(/\s*\(이어서\)$/, '');
    const key = t.match(/E[0-9A-Z]{2,6}/i)?.[0]?.toUpperCase(); // 고정 표시 [E…]
    let hit = key && docs.find(d => epKey(d.id) === key);
    if (!hit) hit = docs.find(d => d.title === t) || docs.find(d => t && (d.title.startsWith(t) || t.startsWith(d.title)));
    if (!hit) { const n = t.match(/^(\d+)\s*(?:화|회|편|$|[-.\s])/)?.[1]; if (n) hit = docs.find(d => epLabel(d.title) === `${Number(n)}화`); } // '1화' ↔ '1 - 그 여자…'
    if (!hit && t) hit = docs.find(d => d.title.includes(t) && t.length >= 2); // '프롤로그'
    return hit ? hit.title : null;
  };
  const epOf = raw => matchEp(raw) || docs[0]?.title || clean(raw);
  for (const raw of (text || '').split('\n')) {
    // 실제 모델은 제목을 **[등장]**, ## 등장, 1. 등장처럼 쓰거나 줄 앞에 '- '를 붙이기도 함 → 모두 받아들임
    const line = raw.trim().replace(/^\*\*(.+)\*\*$/, '$1').trim(); if (!line) continue;
    const bare = line.replace(/^[#>\d.\s]+/, '').replace(/[*\[\]【】:：]/g, '').trim();
    const head = ['등장', '인물', '관계', '줄거리'].find(h => bare === h || bare === h + ' 인물' || bare === h + '표');
    if (head && line.length < 20) { sec = head; person = null; continue; }
    if (/^[-|:\s]+$/.test(line)) continue; // 표 구분 줄
    if (sec === '등장') {
      const f = line.replace(/^[-•*]\s*/, '').replace(/^\|/, '').replace(/\|$/, '').split('|').map(clean); if (f.length < 3 || f[0] === '회차') continue;
      const role = Object.keys(ROLES).find(r => f[2].includes(r)) || '배경';
      for (const nm of f[1].split(/\s*(?:[,，、·&\/]|\s와\s|\s및\s)\s*/).map(x => x.replace(/\s*[(（][^)）]*[)）]\s*/g, '').trim()).filter(Boolean)) out.seen.push({ ep: epOf(f[0]), name: nm, role, lines: Object.keys(LINES).find(l => (f[3] || '').includes(l)) || '없음', pov: /시점/.test(f[4] || '') });
    } else if (sec === '인물') {
      if (/^[-•*]?\s*@/.test(line)) {
        const f = line.replace(/^[-•*]?\s*@\s*/, '').split('|').map(clean);
        const field = key => (f.find(x => x.startsWith(key)) || '').replace(key, '').replace(/^[:：]\s*/, '').trim();
        const name = f[0];
        const plain = x => clean(x).replace(/\s*[(（][^)）]*[)）]\s*/g, '').trim(); // '톰슨가젤(중학교 때 별명)' → '톰슨가젤'
        person = { name: plain(name), call: plain(field('부르는 이름')) || plain(name), aliases: field('다른 이름').split(/[,，、/]/).map(plain).filter(Boolean), gender: field('성별'), notes: [] };
        out.people.push(person);
      } else if (person && /^[-•*]/.test(line)) person.notes.push('- ' + line.replace(/^[-•*]\s*/, ''));
    } else if (sec === '관계') {
      out.rels.push(line.replace(/^[-•*]\s*/, ''));
    } else if (sec === '줄거리') {
      const ln = line.replace(/^[-•*]\s*/, ''), m = ln.match(/^(.{1,30}?)\s*[:：]\s*(.+)$/), ep = m && matchEp(m[1]);
      if (ep) out.plot.push({ ep, text: m[2] });
      else if (out.plot.length) out.plot.at(-1).text += ' ' + ln; else out.plot.push({ ep: docs[0]?.title || '', text: ln });
    }
  }
  return out;
}

// 여러 묶음의 메모를 인물별로 합치고 점수 매김
//  parts: [{ docs:[{id,title}], parsed }] (원고 순서), epTitles: 범위 안 회차 제목 순서
//  textOf(title): 그 회차 원고 (있으면 이름이 실제로 나온 회차를 직접 세어 등장 회차 수·점수에 씀 — Claude 표시가 틀려도 정확)
export function collectPeople(parts, epTitles, textOf = null) {
  const byName = new Map(); const list = [];
  const keyOf = n => byName.get(n);
  const link = (p, n) => { n = clean(n); if (!n || n.length < 2 && !/[A-Za-z]/.test(n) || GENERIC.has(n)) return; if (!byName.has(n)) byName.set(n, p); };
  const mergeInto = (a, b) => { // b를 a에 합침
    if (a === b) return a;
    for (const [k, v] of byName) if (v === b) byName.set(k, a);
    a.names = new Set([...a.names, ...b.names]); a.calls.push(...b.calls); a.genders.push(...b.genders); a.notes.push(...b.notes); a.heads = (a.heads || []).concat(b.heads || []);
    for (const [ep, s] of b.eps) if (!a.eps.has(ep) || ROLES[s.role] > ROLES[a.eps.get(ep).role]) a.eps.set(ep, s);
    list.splice(list.indexOf(b), 1); return a;
  };
  const hangul = n => /^[가-힣]+$/.test(n);
  const given = n => (hangul(n) && n.length === 3 ? [n.slice(1)] : hangul(n) && n.length === 4 ? [n.slice(2), n.slice(1)] : []);
  const stem = n => (hangul(n) && n.length >= 3 && /[이야아]$/.test(n) ? n.slice(0, -1) : null);
  const variant = (x, y) => stem(x) === y || stem(y) === x || given(x).includes(y) || given(y).includes(x) || (stem(x) && given(y).includes(stem(x))) || (stem(y) && given(x).includes(stem(y)));
  // 같은 회차 등장 표에 따로 적힌 두 이름은 서로 다른 사람 → 합치지 않음 (세린·세린이처럼 한쪽이 다른 쪽의 변형이면 예외)
  const apart = new Set();
  parts.forEach(({ parsed }) => { const byEp = new Map(); for (const s of parsed.seen) { const k = s.ep; if (!byEp.has(k)) byEp.set(k, new Set()); byEp.get(k).add(clean(s.name)); }
    for (const set of byEp.values()) for (const x of set) for (const y of set) if (x !== y && !variant(x, y)) apart.add(x + '\u0000' + y); });
  const clash = (a, b) => [...a.names].some(x => [...b.names].some(y => apart.has(x + '\u0000' + y)));
  // 이름 → 사람. strong(본이름·부르는 이름)은 같은 사람끼리 합치고, 별칭은 아직 주인이 없을 때만 붙임 (다른 사람 이름이면 버림)
  const get = (strong, weak = []) => {
    let p = null;
    for (const n of strong) { const hit = keyOf(clean(n)); if (hit && hit !== p) { if (p && clash(p, hit)) continue; p = p ? mergeInto(p, hit) : hit; } }
    if (!p) { p = { names: new Set(), calls: [], genders: [], notes: [], eps: new Map(), rels: [] }; list.push(p); }
    for (const n of strong) { const c = clean(n); if (!c) continue; const owner = keyOf(c); if (owner && owner !== p) continue; p.names.add(c); link(p, c); }
    for (const n of weak) { const c = clean(n); if (!c || (keyOf(c) && keyOf(c) !== p)) continue; p.names.add(c); link(p, c); }
    return p;
  };
  // 1) 인물 메모의 본이름·부르는 이름 먼저 (모든 묶음), 2) 별칭, 3) 등장 표
  parts.forEach(({ docs, parsed }) => {
    const where = docs.map(d => d.title);
    for (const x of parsed.people) {
      const p = get([x.name, x.call]);
      p.calls.push(x.call || x.name); p.heads = (p.heads || []).concat(x.name); if (x.gender) p.genders.push(x.gender);
      if (x.notes.length) p.notes.push({ where, lines: x.notes });
      x._p = p;
    }
  });
  parts.forEach(({ parsed }) => { for (const x of parsed.people) for (const a of x.aliases) { const c = clean(a); if (c && !keyOf(c)) { x._p.names.add(c); link(x._p, c); } } });
  parts.forEach(({ parsed }) => {
    for (const s of parsed.seen) {
      const p = get([s.name]);
      const prev = p.eps.get(s.ep);
      if (!prev || ROLES[s.role] > ROLES[prev.role]) p.eps.set(s.ep, { role: s.role, lines: s.lines, pov: s.pov || prev?.pov });
      else if (s.pov) prev.pov = true;
    }
  });
  // 같은 사람이 다른 이름으로 따로 잡힌 경우 합침: '세린'(성 뺀 이름)·'세린이'(뒤에 '이')가 '유세린' 하나에만 들어맞을 때
  for (let again = true; again;) {
    again = false;
    outer: for (const p of list) for (const n of p.names) {
      const keys = [n, stem(n)].filter(Boolean);
      const hits = list.filter(q => q !== p && [...q.names].some(m => keys.some(k => given(m).includes(k) || m === k || stem(m) === k)));
      // 맞는 사람이 여럿이어도, 그들끼리도 서로 변형 이름이면(유세린·세린·세린이) 모두 한 사람
      const allSame = hits.length > 1 && hits.every(a => hits.every(b => a === b || [...a.names].some(x => [...b.names].some(y => x === y || variant(x, y)))));
      if ((hits.length === 1 || allSame) && hits.every(h => !clash(h, p))) { let into = hits[0]; for (const h of hits.slice(1)) into = mergeInto(into, h); mergeInto(into, p); again = true; break outer; }
    }
  }
  // 관계 줄: 양쪽 이름이 들어 있는 인물에게 붙임
  const allRels = parts.flatMap(({ parsed }) => parsed.rels);
  const N = epTitles.length || 1, recentFrom = Math.floor(N * 2 / 3);
  const idx = new Map(epTitles.map((t, i) => [t, i]));
  for (const p of list) {
    const count = (arr) => { const m = new Map(); arr.forEach(x => m.set(x, (m.get(x) || 0) + 1)); return [...m].sort((a, b) => b[1] - a[1])[0]?.[0]; };
    // 전체 이름: 인물 머리줄(@ 이름)에 가장 많이 쓰인 이름. 없으면 가장 긴 이름
    p.name = count((p.heads || []).filter(Boolean)) || [...p.names].sort((a, b) => b.length - a.length)[0] || '';
    // 부르는 이름: 메모에 적힌 것 중 가장 많이 나온 것. 없으면 세 글자 한글 이름은 성을 뺀 두 글자 (강도현 → 도현)
    p.call = count(p.calls) || [...p.names].filter(n => n.length >= 2).sort((a, b) => a.length - b.length).find(n => !given(p.name).length || n.length < p.name.length) || given(p.name)[0] || p.name;
    if (p.call === p.name && given(p.name).length) p.call = given(p.name)[0];
    const g = count(p.genders.map(x => (/여/.test(x) ? '여' : /남/.test(x) ? '남' : '?')));
    p.gender = g === '여' ? 'she' : g === '남' ? 'he' : 'they';
    let score = 0, direct = 0, pov = 0, talk = 0, maxRole = 0, mention = 0;
    for (const [ep, s] of p.eps) {
      const w = (ROLES[s.role] + LINES[s.lines] + (s.pov ? 2 : 0)) * ((idx.get(ep) ?? 0) >= recentFrom ? 1.3 : 1);
      score += w;
      if (s.role === '언급') mention++; else direct++;
      if (s.pov) pov++;
      if (LINES[s.lines] >= 0.5) talk++;
      maxRole = Math.max(maxRole, ROLES[s.role]);
    }
    // 원고에서 이름이 실제로 나온 회차를 셈 (호칭·흔한 말은 빼고 두 글자 이상 이름만)
    let seenIn = 0;
    if (textOf) { const keys = [...p.names].filter(n => n.length >= 2 && !GENERIC.has(n) && !/\s/.test(n)); if (keys.length) for (const t of epTitles) { const tx = textOf(t) || ''; if (keys.some(k => tx.includes(k))) seenIn++; } }
    if (seenIn > direct && direct > 0) { score += (seenIn - direct) * 1.2; direct = seenIn; } // Claude가 놓친 회차만큼 더함
    else if (direct === 0 && p.notes.length && seenIn > 0) { score += seenIn * 1.5; direct = seenIn; maxRole = 1; } // 메모는 있는데 등장 표에 없던 인물: 원고에 실제로 나온 회차로
    score += direct / N * 10;
    Object.assign(p, { score, direct, pov, talk, mention, maxRole, seenIn });
    const names = [...p.names];
    p.rels = allRels.filter(r => names.some(n => n.length >= 2 && r.includes(n)));
  }
  // 주연급(상위 셋)과 엮인 정도를 더함
  const core = [...list].sort((a, b) => b.score - a.score).slice(0, 3);
  for (const p of list) {
    if (core.includes(p)) continue;
    const tie = core.reduce((s, c) => s + p.rels.filter(r => [...c.names].some(n => n.length >= 2 && r.includes(n))).length, 0);
    p.score += Math.min(6, tie * 1.5);
    p.tie = core.find(c => p.rels.some(r => [...c.names].some(n => n.length >= 2 && r.includes(n))));
  }
  // 거의 안 나온 인물(배경으로 한두 번)은 뺌. 언급만 된 인물은 '언급만'으로 남김
  return list.filter(p => p.notes.length || (p.direct > 0 ? !(p.direct <= 1 && p.maxRole === 0) : p.mention >= 2)) // 메모가 있는 인물은 빼지 않음
    .map(p => ({ ...p, mentionOnly: p.direct === 0 }))
    .sort((a, b) => b.score - a.score);
}

// 추천 목록에 보일 근거 한 줄
export function reasonOf(p, N) {
  if (p.mentionOnly) return `언급만 · ${p.mention}화에 걸쳐 언급`;
  const bits = [`${N}화 중 ${p.direct}화`];
  if (p.pov) bits.push('시점 인물');
  if (p.talk >= Math.max(2, p.direct / 2)) bits.push('대사 많음');
  if (p.tie && bits.length < 3) bits.push(`${jo(p.tie.call, '과', '와')} 자주 엮임`);
  return bits.join(' · ');
}

// 회차 단위로 이미 읽었는지: 회차(지금 글자 수)가 담긴 메모 묶음이 있고, 그 묶음의 회차가 모두 범위 안이면 읽은 것.
//  긴 회차는 조각(k/n)이 모두 있어야. 묶음 크기가 바뀌어도 읽은 회차는 다시 읽지 않음.
//  docs: 범위 문서 [{id,title}] (순서대로), lens: 문서id → 지금 글자 수
//  돌려줌: { parts: [{ sig, docs:[{id,title}], text }] (원고 순서), missing: [문서] }
export function coverage(memo, docs, lens) {
  const inRange = new Map(docs.map((d, i) => [d.id, i]));
  const entries = Object.entries(memo.groups || {}).filter(([, v]) => v && v.text && v.text.trim()) // 빈 메모(읽기 실패)는 안 읽은 것으로.sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  const parse = sig => sig.split(',').map(x => { const [id, len, kn] = x.split(':'); const [k, n] = (kn || '').split('/'); return { id, len, k, n: Number(n) || 0 }; });
  const used = new Map(), missing = [];
  for (const d of docs) {
    const L = String(lens.get(d.id));
    const ok = ([sig]) => parse(sig).every(p => inRange.has(p.id) && String(lens.get(p.id)) === p.len);
    const whole = entries.find(e => ok(e) && parse(e[0]).some(p => p.id === d.id && p.len === L && !p.k));
    if (whole) { used.set(whole[0], whole[1]); continue; }
    const pieces = entries.filter(e => ok(e) && parse(e[0]).some(p => p.id === d.id && p.len === L && p.k));
    const n = pieces.length ? parse(pieces[0][0]).find(p => p.id === d.id).n : 0;
    const ks = new Set(pieces.map(e => parse(e[0]).find(p => p.id === d.id).k));
    if (n && ks.size >= n) { for (const e of pieces) used.set(e[0], e[1]); continue; }
    missing.push(d);
  }
  const first = sig => Math.min(...parse(sig).map(p => inRange.get(p.id)));
  const parts = [...used].sort((a, b) => first(a[0]) - first(b[0]) || a[0].localeCompare(b[0]))
    .map(([sig, v]) => ({ sig, docs: [...new Set(parse(sig).map(p => p.id))].map(id => docs[inRange.get(id)]), text: v.text }));
  return { parts, missing };
}
