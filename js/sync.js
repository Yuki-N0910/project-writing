// 기기 저장소 <-> 원격(드라이브) 동기화.
// 원칙: 어떤 경우에도 한쪽 내용을 조용히 버리지 않는다. 충돌하면 양쪽을 다 남긴다.
import { store, uid, countChars } from './store.js';
import { db } from './db.js';
import { drive, AuthError } from './drive.js';

let running = null;
let again = false;
let timer = null;
let status = { state: 'local', detail: '' };
const statusListeners = new Set();

function setStatus(state, detail = '') {
  status = { state, detail };
  statusListeners.forEach(fn => fn(status));
}

const fileName = n => (n.type === 'doc' ? `${n.title}.txt` : n.title);
const stamp = () => new Date().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function conflictCopy(local, remoteText) {
  // 다른 기기에서 바뀐 내용을 형제 문서로 보존 (내 쪽은 그대로 둔다)
  const copy = await store.create('doc', local.parentId, `${local.title} (다른 기기 버전 ${stamp()})`, { afterId: local.id });
  await store.setText(copy.id, remoteText);
  return copy;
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
        title: p.type === 'folder' ? f.name : f.name.replace(/\.txt$/, ''),
        order: Number(p.order) || 0, updatedAt: Date.parse(f.modifiedTime) || Date.now(),
        origin: p.origin || '', createdAt: Number(p.created) || Date.parse(f.createdTime) || 0,
        dirty: false, deleted: false, remoteId: f.id, remoteVersion: f.version,
        chars: Number(p.chars) || 0, hasContent: false,
      };
      touched.push([local, f]);
      byRemote.set(f.id, local);
      continue;
    }
    local.remoteId = f.id;
    if (!local.origin && p.origin) { local.origin = p.origin; await store.applyRemote(local); }
    if (!local.createdAt) { local.createdAt = Number(p.created) || Date.parse(f.createdTime) || 0; if (local.createdAt) await store.applyRemote(local); }
    if (f.version === local.remoteVersion) continue;
    if (!local.dirty) {
      local.title = local.type === 'folder' ? f.name : f.name.replace(/\.txt$/, '');
      local.order = Number(p.order) || local.order;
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
        if (remoteText !== mine) await conflictCopy(local, remoteText);
      }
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
const SHARED = ['writer.ghToken'];
async function syncSettings(rootId) {
  const remote = await drive.findRole('settings');
  if (localStorage.getItem('writer.settingsPending')) {
    const data = Object.fromEntries(SHARED.map(k => [k, localStorage.getItem(k) || '']));
    const json = JSON.stringify(data, null, 2);
    const dataUrl = 'data:application/json;base64,' + btoa(unescape(encodeURIComponent(json)));
    const r = await drive.uploadImage({ id: remote?.id, name: '앱 설정.json', parent: rootId, props: { writerRole: 'settings' }, dataUrl });
    localStorage.setItem('writer.settingsRemoteVersion', r.version);
    localStorage.removeItem('writer.settingsPending');
    return;
  }
  if (!remote || remote.version === localStorage.getItem('writer.settingsRemoteVersion')) return;
  try {
    const data = JSON.parse(await drive.download(remote.id));
    for (const k of SHARED) { if (data[k]) localStorage.setItem(k, data[k]); else localStorage.removeItem(k); }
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
    const props = { lid: n.id, type: n.type, order: String(n.order), chars: String(n.chars || 0), origin: n.origin || '', created: String(n.createdAt || '') };
    const text = n.type === 'doc' && n.hasContent ? (await db.getContent(n.id)) ?? '' : undefined;
    let r;
    if (!n.remoteId) {
      r = await drive.create({ name: fileName(n), parent: parentRemote, isFolder: n.type === 'folder', props, text });
      n.remoteId = r.id;
    } else {
      const meta = await drive.getMeta(n.remoteId);
      if (meta.version !== n.remoteVersion && n.type === 'doc' && !meta.trashed) {
        const remoteText = await drive.download(n.remoteId);
        if (remoteText !== text) await conflictCopy(n, remoteText);
      }
      r = await drive.update(n.remoteId, {
        name: fileName(n), props, trashed: false, text,
        addParent: parentRemote, removeParent: meta.parents?.[0],
      });
    }
    n.remoteVersion = r.version;
    if (n.updatedAt === startedAt) n.dirty = false; // 올리는 중에 또 고쳤으면 다음에 다시 올림
    await store.applyRemote(n);
  }
}

// 본문이 없는 문서를 뒤에서 미리 받아둔다 (오프라인에서도 읽을 수 있게)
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

export const sync = {
  status: () => status,
  onStatus(fn) { statusListeners.add(fn); fn(status); return () => statusListeners.delete(fn); },

  init() {
    store.setRemoteFetcher(async n => {
      if (!drive.hasValidToken()) return null;
      return drive.download(n.remoteId);
    });
    window.addEventListener('online', () => this.run());
    window.addEventListener('offline', () => setStatus('offline'));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.run(); });
    setInterval(() => this.run(), 60_000);
    if (!drive.hasValidToken()) setStatus(localStorage.getItem('writer.clientId') ? 'auth' : 'local');
  },

  // 편집 후 몇 초 뒤에 몰아서 동기화
  soon(ms = 4000) { clearTimeout(timer); timer = setTimeout(() => this.run(), ms); },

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

export { countChars };
