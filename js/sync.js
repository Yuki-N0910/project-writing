import { images } from './images.js';
// 기기 저장소 <-> 원격(드라이브) 동기화.
// 원칙: 어떤 경우에도 한쪽 내용을 조용히 버리지 않는다. 충돌하면 양쪽을 다 남긴다.
import { store, uid, countChars, deviceName } from './store.js';
import { db } from './db.js';
import { drive, AuthError } from './drive.js';
import { mergeLog } from './writing.js';
import { mergeChat } from './talkdata.js';
import { mergeMemo } from './talkbook.js';

let running = null;
let again = false;
let timer = null;
let status = { state: 'local', detail: '' };
const statusListeners = new Set();

function setStatus(state, detail = '') {
  status = { state, detail };
  statusListeners.forEach(fn => fn(status));
}

const fileName = n => (n.type !== 'doc' ? n.title : n.chatOf || n.tk === 'memo' ? `${n.title}.json` : n.note && n.parentId == null ? `${n.title}.md` : `${n.title}.txt`); // AI 지침은 .md, Talk 대화 기록은 .json
// Talk: 드라이브 파일 속성 ↔ 노드 (인물 성별·얼굴·참고 원고 범위, 대화 기록이 누구 것인지)
const talkProps = n => ({ talk: n.talk ? '1' : '', char: n.char ? '1' : '', chatOf: n.chatOf || '', gender: n.gender || '', seed: n.seed || '', rfrom: n.rfrom || '', rto: n.rto || '', len: n.len || '', tk: n.tk || '', full: n.full || '', rank: n.rank || '', model: n.model || '' });
const talkFromProps = (n, p) => { n.talk = p.talk === '1'; n.char = p.char === '1'; n.chatOf = p.chatOf || null; n.gender = p.gender || ''; n.seed = p.seed || ''; n.rfrom = p.rfrom || null; n.rto = p.rto || null; n.len = p.len || ''; n.tk = p.tk || ''; n.full = p.full || ''; n.rank = p.rank || ''; n.model = p.model || ''; };
const stripExt = name => name.replace(/\.(txt|md|json)$/, '');
const stamp = () => new Date().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function conflictCopy(local, remoteText, editor) {
  // 양쪽에서 같은 부분을 다르게 고친 경우에만: 다른 기기 내용을 형제 문서로 보존 (내 쪽은 그대로 둔다)
  const who = editor || '다른 기기';
  const copy = await store.create('doc', local.parentId, `${local.title} (${who} 버전 ${stamp()})`, { afterId: local.id });
  copy.origin = who; await store.save(copy, { silent: true });
  await store.setText(copy.id, remoteText);
  return copy;
}

// 마지막으로 드라이브와 맞춘 본문(기준본). 이걸 기준으로 '누가 실제로 본문을 바꿨는지' 판단한다.
const getBase = id => db.getMeta('base:' + id);
const setBase = (id, text) => db.setMeta('base:' + id, text);

// 양쪽이 다 바뀐 것처럼 보일 때 진짜 충돌인지 가림
//  - 내용이 같음 → 충돌 아님
//  - 드라이브 쪽 본문은 기준본 그대로(제목·순서만 바뀜) → 내 것 유지
//  - 내 본문은 기준본 그대로 → 드라이브 것 받기
//  - 문단 단위로 서로 다른 곳을 고쳤으면 → 자동으로 합침
//  - 같은 곳을 다르게 고쳤을 때만 → 사본
async function resolve(node, remoteText, mine, editor) {
  if (remoteText === mine) return 'same';
  if (node.chatOf || node.tk === 'memo') { // Talk 대화 기록은 메시지 단위로, 분석 메모는 묶음 단위로 합침 (사본을 만들지 않음)
    const merged = node.chatOf ? mergeChat(mine, remoteText) : mergeMemo(mine, remoteText);
    if (merged === remoteText) { await store.applyRemote(node, remoteText); await setBase(node.id, remoteText); store.notify('remote', node.id); return 'theirs'; }
    await store.applyRemote(node, merged); node.dirty = true; await store.applyRemote(node); store.notify('remote', node.id); return 'merged';
  }
  const base = await getBase(node.id);
  if (base != null && remoteText === base) return 'mine';
  if (base != null && mine === base) { await store.applyRemote(node, remoteText); await setBase(node.id, remoteText); store.notify('remote', node.id); return 'theirs'; }
  if (base != null) {
    const merged = merge3(base, mine, remoteText);
    if (merged != null) { await store.applyRemote(node, merged); node.dirty = true; await store.applyRemote(node); store.notify('remote', node.id); return 'merged'; }
  }
  await conflictCopy(node, remoteText, editor);
  return 'copy';
}

// 문단(줄) 단위 3자 합치기: 두 쪽이 기준본의 서로 다른 구간을 고쳤으면 합치고, 겹치면 null
function merge3(base, a, b) {
  const B = base.split('\n');
  const region = X => {
    let s = 0; while (s < B.length && s < X.length && B[s] === X[s]) s++;
    let e = 0; while (e < B.length - s && e < X.length - s && B[B.length - 1 - e] === X[X.length - 1 - e]) e++;
    return { start: s, end: B.length - e, mid: X.slice(s, X.length - e) }; // 기준본의 [start,end)를 mid로 바꿈
  };
  const ra = region(a.split('\n')), rb = region(b.split('\n'));
  const [first, second] = ra.start <= rb.start ? [ra, rb] : [rb, ra];
  const overlap = first.end > second.start || (first.start === second.start && first.end === second.end);
  if (overlap) return null;
  return [...B.slice(0, first.start), ...first.mid, ...B.slice(first.end, second.start), ...second.mid, ...B.slice(second.end)].join('\n');
}

async function pull(rootId) {
  const remote = await drive.listAll();
  const seen = new Set();
  const byRemote = new Map(store.all().filter(n => n.remoteId).map(n => [n.remoteId, n]));
  const touched = []; // [node, remoteFile]

  for (const f of remote) {
    seen.add(f.id);
    const p = f.appProperties || {};
    let local = byRemote.get(f.id) || (p.lid && store.get(p.lid) && !store.get(p.lid).remoteId ? store.get(p.lid) : null);
    if (!local) {
      local = {
        id: p.lid && !store.get(p.lid) ? p.lid : uid(), parentId: null,
        type: p.type === 'folder' ? 'folder' : 'doc',
        title: p.type === 'folder' ? f.name : stripExt(f.name),
        order: Number(p.order) || 0, updatedAt: Date.parse(f.modifiedTime) || Date.now(),
        origin: p.origin || '', createdAt: Number(p.created) || Date.parse(f.createdTime) || 0,
        dirty: false, deleted: false, remoteId: f.id, remoteVersion: f.version,
        chars: Number(p.chars) || 0, hasContent: false, icon: p.icon || '', color: p.color || '', note: p.note === '1',
      };
      talkFromProps(local, p);
      touched.push([local, f]);
      byRemote.set(f.id, local);
      continue;
    }
    local.remoteId = f.id;
    if (!local.origin && p.origin) { local.origin = p.origin; await store.applyRemote(local); }
    if (!local.createdAt) { local.createdAt = Number(p.created) || Date.parse(f.createdTime) || 0; if (local.createdAt) await store.applyRemote(local); }
    if (f.version === local.remoteVersion) continue;
    if (!local.dirty) {
      local.title = local.type === 'folder' ? f.name : stripExt(f.name);
      local.order = Number(p.order) || local.order;
      local.icon = p.icon || ''; local.color = p.color || ''; local.note = p.note === '1'; talkFromProps(local, p);
      await db.setMeta('btitle:' + local.id, local.title);
      local.chars = Number(p.chars) || local.chars;
      local.remoteVersion = f.version;
      if (local.type === 'doc') { local.hasContent = false; await store.dropLocalContent(local.id); }
      touched.push([local, f]);
      store.notify('remote', local.id);
    } else {
      // 양쪽에서 다 바뀜: 원격 본문을 사본으로 살리고, 내 버전을 올린다
      if (local.type === 'doc') {
        const remoteText = await drive.download(f.id);
        const mine = await db.getContent(local.id);
        await resolve(local, remoteText, mine ?? '', p.editor);
      }
      // 제목: 내가 안 바꿨고 드라이브 쪽만 바뀌었으면 드라이브 제목을 받음
      const remoteTitle = local.type === 'folder' ? f.name : stripExt(f.name);
      if (remoteTitle !== local.title && local.title === (await db.getMeta('btitle:' + local.id))) { local.title = remoteTitle; await db.setMeta('btitle:' + local.id, remoteTitle); }
      local.remoteVersion = f.version;
      await store.applyRemote(local);
    }
  }

  // 부모 연결 (모든 노드가 매핑된 뒤에)
  for (const [node, f] of touched) {
    const pr = f.parents?.[0];
    node.parentId = !pr || pr === rootId ? null : (byRemote.get(pr)?.id ?? null);
    await store.applyRemote(node);
  }

  // 원격에서 사라진 것: 지우지 않고 휴지통으로 (내가 고친 게 있으면 다시 올림)
  for (const n of store.all()) {
    if (!n.remoteId || seen.has(n.remoteId) || n.deleted) continue;
    if (n.dirty) { n.remoteId = null; n.remoteVersion = null; await store.applyRemote(n); }
    else { n.deleted = true; n.deletedAt = Date.now(); n.remoteId = null; await store.applyRemote(n); }
  }
  store.notify('tree');
}

// 앱 아이콘: 드라이브 최상위 폴더에 '앱 아이콘.png'로 저장. 다른 기기에서 같은 계정으로 로그인하면 그대로 받아옴
async function syncIcon(rootId) {
  const remote = await drive.findRole('icon');
  if (localStorage.getItem('writer.iconPending')) {
    const iconId = localStorage.getItem('writer.icon') || 'graphite';
    const png = localStorage.getItem('writer.iconPng');
    if (png) {
      const r = await drive.uploadImage({ id: remote?.id, name: '앱 아이콘.png', parent: rootId, props: { writerRole: 'icon', iconId }, dataUrl: png });
      localStorage.setItem('writer.iconRemoteVersion', r.version);
    }
    localStorage.removeItem('writer.iconPending');
    return;
  }
  if (!remote || remote.version === localStorage.getItem('writer.iconRemoteVersion')) return;
  const iconId = remote.appProperties?.iconId || 'custom';
  if (iconId === 'custom') localStorage.setItem('writer.iconCustom', await drive.downloadDataUrl(remote.id));
  localStorage.setItem('writer.icon', iconId);
  localStorage.setItem('writer.iconRemoteVersion', remote.version);
  store.notify('icon');
}

// 기기 사이에 공유할 설정(GitHub 읽기 토큰 등): 드라이브 프로젝트 폴더의 '앱 설정.json'
const SHARED = ['writer.ghToken', 'writer.apiKey', 'writer.panels', 'writer.noteSections', 'writer.goals', 'writer.writeLog', 'writer.talkRefs']; // 드라이브 '앱 설정.json'으로 모든 기기에 공유 (탭 배치·작품별 목표·집필 기록 포함)
const KEEP_LOCAL = new Set(['writer.panels', 'writer.noteSections', 'writer.goals', 'writer.writeLog', 'writer.talkRefs']); // 드라이브 파일에 아직 없으면 이 기기 값을 지우지 않음
// 집필 기록은 기기마다 따로 쌓이므로 덮지 않고 합침 (그날 처음 값은 이른 것, 마지막 값은 늦은 것)
const MERGE = { 'writer.writeLog': (a, b) => { try { return JSON.stringify(mergeLog(JSON.parse(a || '{}'), JSON.parse(b || '{}'))); } catch { return b || a; } } };
async function syncSettings(rootId) {
  const remote = await drive.findRole('settings');
  if (localStorage.getItem('writer.settingsPending')) {
    // 드라이브에 있는 값 위에, 이 기기에서 값이 있는 항목만 덮어씀 (키가 없는 기기가 다른 기기의 키를 지우지 않게)
    const snap = {}; for (const k of SHARED) snap[k] = localStorage.getItem(k); // 올리는 동안 또 바뀌면 그 값은 지키고 다음에 다시 올림
    let data = {};
    if (remote) { try { data = JSON.parse(await drive.download(remote.id)) || {}; } catch {} }
    for (const k of SHARED) { const v = localStorage.getItem(k); if (v) data[k] = MERGE[k] ? MERGE[k](data[k], v) : v; else if (localStorage.getItem('writer.cleared.' + k)) delete data[k]; }
    const json = JSON.stringify(data, null, 2);
    const dataUrl = 'data:application/json;base64,' + btoa(unescape(encodeURIComponent(json)));
    const r = await drive.uploadImage({ id: remote?.id, name: '앱 설정.json', parent: rootId, props: { writerRole: 'settings' }, dataUrl });
    localStorage.setItem('writer.settingsRemoteVersion', r.version);
    const changedMeanwhile = SHARED.some(k => localStorage.getItem(k) !== snap[k]);
    if (!changedMeanwhile) localStorage.removeItem('writer.settingsPending');
    for (const k of SHARED) {
      if (localStorage.getItem(k) !== snap[k]) continue; // 올리는 사이 이 기기에서 바꾼 값(탭 켜기 등)은 덮지 않음
      localStorage.removeItem('writer.cleared.' + k); if (data[k]) localStorage.setItem(k, data[k]);
    }
    store.notify('settings');
    return;
  }
  if (!remote || remote.version === localStorage.getItem('writer.settingsRemoteVersion')) return;
  try {
    const data = JSON.parse(await drive.download(remote.id));
    if (localStorage.getItem('writer.settingsPending')) return; // 받는 사이 이 기기에서 바꿨으면 이 기기 것을 다음에 올림
    for (const k of SHARED) { if (data[k]) localStorage.setItem(k, MERGE[k] ? MERGE[k](localStorage.getItem(k), data[k]) : data[k]); else if (!KEEP_LOCAL.has(k)) localStorage.removeItem(k); } // 배치·목표가 아직 없는 파일이면 이 기기 값 유지
    localStorage.setItem('writer.settingsRemoteVersion', remote.version);
    store.notify('settings');
  } catch {}
}

function depth(n) { let d = 0; for (let p = n.parentId; p; p = store.get(p)?.parentId) d++; return d; }

async function push(rootId) {
  const dirty = store.all().filter(n => n.dirty).sort((a, b) => depth(a) - depth(b));
  for (const n of dirty) {
    const startedAt = n.updatedAt;
    if (n.deleted) {
      if (n.remoteId) {
        try { const r = await drive.update(n.remoteId, { trashed: true }); n.remoteVersion = r.version; }
        catch (e) { if (!String(e.message).includes('404')) throw e; }
      }
      if (n.updatedAt === startedAt) n.dirty = false;
      await store.applyRemote(n);
      continue;
    }
    const parentRemote = n.parentId ? store.get(n.parentId)?.remoteId : rootId;
    if (!parentRemote) continue; // 부모가 아직 안 올라감: 다음 동기화 때
    const props = { lid: n.id, type: n.type, order: String(n.order), chars: String(n.chars || 0), origin: n.origin || '', created: String(n.createdAt || ''), editor: deviceName(),
      icon: n.icon || '', color: n.color || '', note: n.note ? '1' : '', ...talkProps(n) };
    let text = n.type === 'doc' && n.hasContent ? (await db.getContent(n.id)) ?? '' : undefined;
    let r;
    if (!n.remoteId) {
      r = await drive.create({ name: fileName(n), parent: parentRemote, isFolder: n.type === 'folder', props, text });
      n.remoteId = r.id;
    } else {
      const meta = await drive.getMeta(n.remoteId);
      if (meta.version !== n.remoteVersion && n.type === 'doc' && !meta.trashed) {
        const remoteText = await drive.download(n.remoteId);
        const how = await resolve(n, remoteText, text ?? '', meta.appProperties?.editor);
        if (how === 'theirs' || how === 'merged') text = (await db.getContent(n.id)) ?? text;
      }
      r = await drive.update(n.remoteId, {
        name: fileName(n), props, trashed: false, text,
        addParent: parentRemote, removeParent: meta.parents?.[0],
      });
    }
    n.remoteVersion = r.version;
    if (text !== undefined) await setBase(n.id, text);
    await db.setMeta('btitle:' + n.id, n.title);
    if (n.updatedAt === startedAt) n.dirty = false; // 올리는 중에 또 고쳤으면 다음에 다시 올림
    await store.applyRemote(n);
  }
}

// 본문이 없는 문서를 뒤에서 미리 받아둔다 (오프라인에서도 읽을 수 있게)
/* AI 대화: 드라이브 '앱 설정.json' 옆 'AI 대화.json'에 모든 기기가 같이 씀.
   세션마다 마지막으로 바뀐 시각(rev)이 더 늦은 쪽을 쓰고, 지운 세션은 지운 시각을 남겨 다른 기기에서 되살아나지 않게 함 */
const CHAT_KEY = 'writer.chatSessions', CHAT_DEL = 'writer.chatDeleted';
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
async function syncChats(rootId) {
  const remote = await drive.findRole('chats');
  const pending = localStorage.getItem('writer.chatsPending');
  if (!pending && (!remote || remote.version === localStorage.getItem('writer.chatsRemoteVersion'))) return;
  let r = { sessions: [], deleted: {} };
  if (remote) { try { r = JSON.parse(await drive.download(remote.id)) || r; } catch {} }
  const local = readJSON(CHAT_KEY, []), ldel = readJSON(CHAT_DEL, {});
  const deleted = { ...(r.deleted || {}) };
  for (const [id, t] of Object.entries(ldel)) deleted[id] = Math.max(deleted[id] || 0, t);
  const rev = s => s.rev || s.updatedAt || 0;
  const byId = new Map();
  for (const s of [...(r.sessions || []), ...local]) {
    if ((deleted[s.id] || 0) >= rev(s)) continue;
    const cur = byId.get(s.id); if (!cur || rev(s) > rev(cur)) byId.set(s.id, s);
  }
  const merged = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50);
  const old = Date.now() - 90 * 864e5; for (const id of Object.keys(deleted)) if (deleted[id] < old) delete deleted[id];
  const localChanged = JSON.stringify(merged) !== JSON.stringify(local);
  try { localStorage.setItem(CHAT_KEY, JSON.stringify(merged)); localStorage.setItem(CHAT_DEL, JSON.stringify(deleted)); } catch {}
  if (pending || !remote || JSON.stringify(merged) !== JSON.stringify(r.sessions || [])) {
    const json = JSON.stringify({ sessions: merged, deleted });
    const dataUrl = 'data:application/json;base64,' + btoa(unescape(encodeURIComponent(json)));
    const up = await drive.uploadImage({ id: remote?.id, name: 'AI 대화.json', parent: rootId, props: { writerRole: 'chats' }, dataUrl });
    localStorage.setItem('writer.chatsRemoteVersion', up.version);
  } else localStorage.setItem('writer.chatsRemoteVersion', remote.version);
  localStorage.removeItem('writer.chatsPending');
  if (localChanged) store.notify('chats');
}

async function prefetch() {
  const missing = store.all().filter(n => n.type === 'doc' && !n.deleted && !n.hasContent && n.remoteId);
  let i = 0;
  const worker = async () => {
    while (i < missing.length) {
      const n = missing[i++];
      try { await store.getText(n.id); } catch (e) { if (e instanceof AuthError) throw e; }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

const checked = new Map();
// 마지막 입력 후 이만큼 입력이 없을 때만 올림 (설정 '동기화 대기', 기본 2초, 이 기기에만 저장)
const idleMs = () => Number(localStorage.getItem('writer.syncIdle')) || 2000;
let lastTyped = 0;
const typing = () => Date.now() - lastTyped < idleMs();
export const sync = {
  status: () => status,
  onStatus(fn) { statusListeners.add(fn); fn(status); return () => statusListeners.delete(fn); },

  init() {
    store.setRemoteFetcher(async n => {
      if (!drive.hasValidToken()) return null;
      const t = await drive.download(n.remoteId);
      await setBase(n.id, t);
      return t;
    });
    window.addEventListener('online', () => this.run());
    window.addEventListener('offline', () => setStatus('offline'));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.run(); });
    // 혼자 쓰는 원고라 주기적으로 묻지 않음. 다른 기기 글이 필요한 순간(앱으로 돌아올 때, 맥에서 창을 다시 클릭할 때)에만 받음
    let lastFocusRun = 0;
    window.addEventListener('focus', () => { if (Date.now() - lastFocusRun > 5000 && !typing()) { lastFocusRun = Date.now(); this.run(); } });
    if (!drive.hasValidToken()) setStatus(localStorage.getItem('writer.clientId') ? 'auth' : 'local');
  },

  // 글을 쓰려고 커서를 대는 순간: 그 문서 하나만 드라이브 버전을 확인하고, 바뀌었으면 최신본을 받음.
  // 확인하는 사이 친 글자가 있으면 먼저 저장한 뒤 세 갈래 비교(마지막 동기화본·내 것·드라이브 것)로 합침.
  async checkOne(id) {
    // 전체 동기화가 도는 중이어도 이 문서 하나는 따로 바로 확인 (기다리면 1~2초 늦어짐)
    if (!localStorage.getItem('writer.clientId') || !drive.hasValidToken() || !navigator.onLine) return;
    const n = store.get(id);
    if (!n || n.type !== 'doc' || n.deleted || !n.remoteId) return;
    const now = Date.now();
    if (now - (checked.get(id) || 0) < 3000) return; // 같은 문서를 연달아 확인하지 않음
    checked.set(id, now);
    try {
      // 작은 문서(약 3만 자 이하)는 버전 확인과 내용 받기를 동시에 보내 왕복을 한 번으로.
      // 큰 문서는 데이터를 아끼려고 버전부터 확인하고, 바뀌었을 때만 받음.
      const small = (n.chars || 0) < 30000;
      const textP = small ? drive.download(n.remoteId).catch(() => null) : null;
      const f = await drive.getMeta(n.remoteId);
      if (!f || f.trashed || f.version === n.remoteVersion) return;
      const remoteText = small ? await textP : await drive.download(n.remoteId);
      if (remoteText == null || f.version === n.remoteVersion) return; // 그사이 전체 동기화가 이미 받았으면 끝
      if (this.beforeRun) await this.beforeRun(); // 확인하는 사이 친 글자를 먼저 저장
      const p = f.appProperties || {};
      const remoteTitle = stripExt(f.name);
      if (!n.dirty) {
        n.title = remoteTitle; await db.setMeta('btitle:' + n.id, remoteTitle);
        n.chars = Number(p.chars) || n.chars; n.remoteVersion = f.version; n.hasContent = true;
        await store.applyRemote(n, remoteText); await setBase(n.id, remoteText);
        store.notify('remote', n.id); store.notify('tree');
      } else {
        const mine = await db.getContent(n.id);
        await resolve(n, remoteText, mine ?? '', p.editor);
        if (remoteTitle !== n.title && n.title === (await db.getMeta('btitle:' + n.id))) { n.title = remoteTitle; await db.setMeta('btitle:' + n.id, remoteTitle); }
        n.remoteVersion = f.version;
        await store.applyRemote(n);
        store.notify('tree');
        this.soon(500); // 합친 결과를 올림
      }
    } catch (e) { console.warn('문서 확인 실패', e); }
  },

  // 편집 후 몇 초 뒤에 몰아서 동기화
  // 치는 동안엔 가만히 있다가, 마지막 입력 후 정한 시간(기본 2초) 동안 입력이 없으면 그때 한 번 올림
  soon(ms = 1500) {
    clearTimeout(timer);
    const wait = Math.max(ms, idleMs() - (Date.now() - lastTyped));
    timer = setTimeout(() => (typing() ? this.soon(0) : this.run()), wait);
  },
  typed() { lastTyped = Date.now(); },
  // 앱을 나갈 때처럼 기다리면 안 될 때
  now() { clearTimeout(timer); return this.run(); },

  async run() {
    if (!localStorage.getItem('writer.clientId')) { setStatus('local'); return; }
    if (!drive.hasValidToken()) { setStatus('auth'); return; }
    if (!navigator.onLine) { setStatus('offline'); return; }
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        if (this.beforeRun) await this.beforeRun();
        setStatus('syncing');
        let rootId = await db.getMeta('driveRoot');
        if (!rootId || !localStorage.getItem('writer.containerOk')) {
          rootId = await drive.ensureRoot(); await db.setMeta('driveRoot', rootId);
          localStorage.setItem('writer.containerOk', '1');
        }
        // 사이드바 맨 위 이름 = 드라이브 최상위 폴더 이름
        const local = localStorage.getItem('writer.projectName');
        if (localStorage.getItem('writer.projectNamePending') && local) {
          await drive.update(rootId, { name: local });
          localStorage.removeItem('writer.projectNamePending');
        } else {
          const meta = await drive.getMeta(rootId);
          if (meta.name && meta.name !== local) { localStorage.setItem('writer.projectName', meta.name); store.notify('project'); }
        }
        await syncIcon(rootId);
        await syncSettings(rootId);
        await syncChats(rootId);
        try { await images.upload(rootId); } catch (e) { console.warn('이미지 올리기 실패', e); } // 폴더 메모 이미지
        await pull(rootId);
        await push(rootId);
        setStatus('synced', new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }));
        prefetch().catch(() => {});
      } catch (e) {
        console.error(e);
        if (e instanceof AuthError) setStatus('auth');
        else if (!navigator.onLine) setStatus('offline');
        else setStatus('error', e.message);
      } finally {
        running = null;
        if (again) { again = false; this.soon(500); }
      }
    })();
    return running;
  },

  async resetRemoteLink() {
    // 다른 드라이브 계정으로 바꿀 때: 기기 원고는 그대로, 원격 연결 정보만 지움
    await db.setMeta('driveRoot', null);
    for (const n of store.all()) { n.remoteId = null; n.remoteVersion = null; n.dirty = true; await store.applyRemote(n); }
  },
};

export { countChars, merge3 };
