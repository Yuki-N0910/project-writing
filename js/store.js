// 원고 트리와 본문을 관리한다. UI는 이것만 알고, 저장 위치(기기/드라이브)는 몰라도 된다.
import { db } from './db.js';

const listeners = new Set();
const nodes = new Map();
let remoteFetcher = null; // 기기에 본문이 없을 때 원격에서 받아오는 함수 (sync.js가 등록)

// 이 기기 이름 (설정에서 바꿀 수 있음). 겹치는 제목 뒤에 'by iPad Pro_20261203'처럼 붙일 때 씀
export function deviceName() {
  const saved = localStorage.getItem('writer.deviceName');
  if (saved) return saved;
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  return '이 기기';
}
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));

export function countChars(text) {
  if (!text) return { withSpaces: 0, noSpaces: 0 };
  const noBreaks = text.replace(/\r?\n/g, '');
  return {
    withSpaces: [...noBreaks].length,
    noSpaces: [...text.replace(/\s/g, '')].length,
  };
}

function emit(kind, id) { listeners.forEach(fn => fn(kind, id)); }
// 숨은 노드: 폴더 메모, Talk 폴더·인물·대화. 원고 목록·글자 수·찾기·통계에는 안 나오고 드라이브에만 같이 올라감
export const isHidden = n => !!(n.note || n.talk || n.char || n.chatOf || n.tk); // tk: Talk 줄거리('plot')·분석 메모('memo')

export const store = {
  on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  setRemoteFetcher(fn) { remoteFetcher = fn; },

  async load() {
    nodes.clear();
    (await db.allNodes()).forEach(n => nodes.set(n.id, n));
    // 30일 지난 휴지통 항목 정리 (원격에 반영된 것만)
    const cutoff = Date.now() - 30 * 864e5;
    for (const n of nodes.values()) {
      if (n.deleted && !n.dirty && n.deletedAt && n.deletedAt < cutoff) await this.purge(n.id);
    }
  },

  get: id => nodes.get(id),
  all: () => [...nodes.values()],

  // 폴더 메모(note)는 폴더 안의 숨은 문서라 목록·글자 수·이어 이동에는 안 나옴. 지우기·되살리기 때만 같이 다룸
  children(parentId, { includeDeleted = false, notes = false } = {}) {
    const out = [];
    for (const n of nodes.values()) {
      if (n.parentId === parentId && (includeDeleted || !n.deleted) && (notes || !isHidden(n))) out.push(n);
    }
    return out.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  },

  // 폴더 안의 모든 문서를 바인더 순서대로 (이어보기용)
  descendantsDocs(id) {
    const out = [];
    const walk = pid => {
      for (const c of this.children(pid)) {
        if (c.type === 'doc') out.push(c);
        walk(c.id);
      }
    };
    const n = nodes.get(id);
    if (n && n.type === 'doc') return [n];
    walk(id);
    return out;
  },

  // 폴더 메모: 폴더마다 하나. 두 기기가 동시에 만들었으면 먼저 만든 것을 씀
  noteOf(folderId) {
    let best = null;
    for (const n of nodes.values()) if (n.note && n.parentId === folderId && !n.deleted && (!best || (n.createdAt || 0) < (best.createdAt || 0))) best = n;
    return best;
  },
  // folderId가 null이면 프로젝트 맨 위의 메모 = 'AI 지침' (모든 AI 대화에 항상 함께 보냄)
  async createNote(folderId, title = folderId == null ? 'AI 지침' : '폴더 메모') {
    const node = {
      id: uid(), parentId: folderId ?? null, type: 'doc', note: true, title, origin: deviceName(), createdAt: Date.now(),
      order: 0, updatedAt: Date.now(), dirty: true, deleted: false, remoteId: null, remoteVersion: null, chars: 0, hasContent: true,
    };
    nodes.set(node.id, node);
    await db.putNodeAndContent(node, '');
    return node;
  },

  trash() {
    // 부모가 휴지통에 없는 최상위 삭제 항목만
    // 인물(Talk)은 휴지통에 보여서 되살릴 수 있음. 대화 기록·Talk 폴더·폴더 메모는 안 보임
    return [...nodes.values()].filter(n => n.deleted && (!isHidden(n) || n.char) && !(n.parentId && nodes.get(n.parentId)?.deleted))
      .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
  },

  async save(node, { silent = false, markDirty = true } = {}) {
    if (markDirty) { node.dirty = true; node.updatedAt = Date.now(); }
    nodes.set(node.id, node);
    await db.putNode(node);
    if (!silent) emit('tree', node.id);
  },

  async create(type, parentId, title, { afterId = null } = {}) {
    const siblings = this.children(parentId);
    let order;
    if (afterId) {
      const i = siblings.findIndex(s => s.id === afterId);
      const a = siblings[i]?.order ?? 0;
      const b = siblings[i + 1]?.order;
      order = b === undefined ? a + 1 : (a + b) / 2;
    } else {
      order = siblings.length ? siblings[siblings.length - 1].order + 1 : 1;
    }
    const node = {
      id: uid(), parentId, type, title: title || (type === 'folder' ? '새 폴더' : '새 문서'),
      origin: deviceName(), createdAt: Date.now(),
      order, updatedAt: Date.now(), dirty: true, deleted: false,
      remoteId: null, remoteVersion: null, chars: 0, hasContent: type === 'doc',
    };
    nodes.set(node.id, node);
    if (type === 'doc') await db.putNodeAndContent(node, '');
    else await db.putNode(node);
    emit('tree', node.id);
    return node;
  },

  async rename(id, title) {
    const n = nodes.get(id); if (!n) return;
    n.title = title.trim() || n.title;
    await this.save(n);
  },

  async move(id, newParentId, index) {
    const n = nodes.get(id); if (!n) return;
    // 자기 자신이나 자손 밑으로는 못 옮김
    for (let p = newParentId; p; p = nodes.get(p)?.parentId) if (p === id) return;
    const sibs = this.children(newParentId).filter(s => s.id !== id);
    index = Math.max(0, Math.min(index ?? sibs.length, sibs.length));
    const before = sibs[index - 1]?.order, after = sibs[index]?.order;
    n.order = before === undefined && after === undefined ? 1
      : before === undefined ? after - 1
      : after === undefined ? before + 1
      : (before + after) / 2;
    n.parentId = newParentId;
    await this.save(n);
  },

  // 폴더 모양: 폴더 또는 책(색 하나). 책은 같은 아이콘에 색만 다름
  async setLook(id, { icon = '', color = '' } = {}) {
    const n = nodes.get(id); if (!n || n.type !== 'folder') return;
    n.icon = icon; n.color = icon === 'book' ? color : '';
    await this.save(n);
  },

  async shift(id, dir) {
    const n = nodes.get(id); if (!n) return;
    const sibs = this.children(n.parentId);
    const i = sibs.findIndex(s => s.id === id);
    const j = i + dir;
    if (j < 0 || j >= sibs.length) return;
    const other = sibs[j];
    [n.order, other.order] = [other.order, n.order];
    if (n.order === other.order) n.order += dir * 0.5;
    await this.save(other, { silent: true });
    await this.save(n);
  },

  async remove(id) {
    const now = Date.now();
    const mark = async n => {
      n.deleted = true; n.deletedAt = now;
      await this.save(n, { silent: true });
      for (const c of this.children(n.id, { notes: true })) await mark(c);
      for (const c of nodes.values()) if (c.chatOf === n.id && !c.deleted) await mark(c); // 인물의 대화 기록
    };
    const n = nodes.get(id); if (!n) return;
    await mark(n);
    emit('tree', id);
  },

  async restore(id) {
    const un = async n => {
      n.deleted = false; n.deletedAt = null;
      await this.save(n, { silent: true });
      for (const c of this.children(n.id, { includeDeleted: true, notes: true })) await un(c);
      for (const c of nodes.values()) if (c.chatOf === n.id && c.deleted) await un(c);
    };
    const n = nodes.get(id); if (!n) return;
    // 부모가 없어졌으면 최상위로
    if (n.parentId && (!nodes.get(n.parentId) || nodes.get(n.parentId).deleted)) n.parentId = null;
    await un(n);
    emit('tree', id);
  },

  async purge(id) {
    for (const c of this.children(id, { includeDeleted: true })) await this.purge(c.id);
    nodes.delete(id);
    await db.deleteNode(id);
    await db.deleteContent(id);
  },

  async getText(id) {
    const n = nodes.get(id);
    let text = await db.getContent(id);
    if (text === null && n && n.remoteId && remoteFetcher) {
      text = await remoteFetcher(n);
      if (text !== null) {
        n.hasContent = true;
        n.chars = countChars(text).withSpaces;
        await db.putNodeAndContent(n, text);
      }
    }
    return text ?? '';
  },

  async setText(id, text) {
    const n = nodes.get(id); if (!n) return;
    n.dirty = true; n.updatedAt = Date.now(); n.hasContent = true;
    n.chars = countChars(text).withSpaces;
    await db.putNodeAndContent(n, text);
    emit('content', id);
  },

  // 동기화 엔진 전용: dirty 표시 없이 원격 상태 반영
  async applyRemote(node, text) {
    nodes.set(node.id, node);
    if (text !== undefined) await db.putNodeAndContent(node, text);
    else await db.putNode(node);
  },
  async dropLocalContent(id) { await db.deleteContent(id); },
  notify(kind = 'tree', id = null) { emit(kind, id); },

  folderChars(id) {
    let sum = 0;
    for (const d of this.descendantsDocs(id)) sum += d.chars || 0;
    return sum;
  },

  dirtyCount() { let c = 0; for (const n of nodes.values()) if (n.dirty) c++; return c; },

  // 백업: 앱이 없어도 읽을 수 있는 JSON
  async exportBackup() {
    const contents = new Map((await db.allContent()).map(c => [c.id, c.text]));
    return {
      app: 'writer', version: 1, exportedAt: new Date().toISOString(),
      nodes: this.all().filter(n => !n.deleted).map(n => ({
        id: n.id, parentId: n.parentId, type: n.type, title: n.title, order: n.order,
        icon: n.icon || undefined, color: n.color || undefined, note: n.note || undefined,
        talk: n.talk || undefined, char: n.char || undefined, chatOf: n.chatOf || undefined, gender: n.gender || undefined, seed: n.seed || undefined, rfrom: n.rfrom || undefined, rto: n.rto || undefined, len: n.len || undefined, tk: n.tk || undefined,
        text: n.type === 'doc' ? (contents.get(n.id) ?? null) : undefined,
      })),
    };
  },

  async importBackup(data, { parentTitle } = {}) {
    if (!data || data.app !== 'writer' || !Array.isArray(data.nodes)) throw new Error('백업 파일 형식이 아닙니다');
    // 기존 원고를 건드리지 않도록 새 폴더 아래에 새 id로 가져온다
    const top = await this.create('folder', null, parentTitle || `가져온 백업 ${new Date().toLocaleString('ko-KR')}`);
    const idMap = new Map();
    const pending = [...data.nodes];
    let guard = 0;
    while (pending.length && guard++ < 100000) {
      const n = pending.shift();
      const parent = n.parentId == null ? top.id : idMap.get(n.parentId);
      if (n.parentId != null && !parent) { pending.push(n); continue; }
      const created = n.note ? await this.createNote(parent) : await this.create(n.type, parent, n.title);
      created.order = n.order; if (n.icon) { created.icon = n.icon; created.color = n.color || ''; }
      await this.save(created, { silent: true });
      if (n.type === 'doc' && n.text) await this.setText(created.id, n.text);
      idMap.set(n.id, created.id);
      if (n.talk || n.char || n.chatOf || n.tk) { Object.assign(created, { talk: n.talk, char: n.char, tk: n.tk, gender: n.gender, seed: n.seed, len: n.len, _chatOf: n.chatOf, _rfrom: n.rfrom, _rto: n.rto }); }
    }
    // Talk 인물·대화가 가리키는 id를 새 id로 (모두 만든 뒤에)
    for (const c of nodes.values()) {
      if (!('_chatOf' in c)) continue;
      c.chatOf = c._chatOf ? idMap.get(c._chatOf) || null : undefined; c.rfrom = c._rfrom ? idMap.get(c._rfrom) || null : null; c.rto = c._rto ? idMap.get(c._rto) || null : null;
      delete c._chatOf; delete c._rfrom; delete c._rto; await this.save(c, { silent: true });
    }
    emit('tree', top.id);
    return top;
  },

  async exportPlainText(rootId) {
    const parts = [];
    const walk = async (pid, depth) => {
      for (const c of this.children(pid)) {
        if (c.type === 'folder') { parts.push(`${'#'.repeat(Math.min(depth + 1, 6))} ${c.title}\n`); await walk(c.id, depth + 1); }
        else { parts.push(`${'#'.repeat(Math.min(depth + 1, 6))} ${c.title}\n\n${await this.getText(c.id)}\n`); }
      }
    };
    const root = rootId ? nodes.get(rootId) : null;
    if (root && root.type === 'doc') return `# ${root.title}\n\n${await this.getText(root.id)}\n`;
    await walk(rootId ?? null, 0);
    return parts.join('\n');
  },
};
