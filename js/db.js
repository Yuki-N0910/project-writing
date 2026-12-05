// IndexedDB 래퍼: 모든 원고는 먼저 기기에 저장된다 (로컬 우선)
const DB_NAME = 'writer';
const DB_VERSION = 2; // 2: 폴더 메모 이미지
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('nodes')) db.createObjectStore('nodes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('content')) db.createObjectStore('content', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then(r => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const db = {
  // 노드(트리 메타데이터)는 가벼워서 시작할 때 전부 읽는다
  allNodes: () => tx('nodes', 'readonly', s => reqP(s.getAll())),
  putNode: node => tx('nodes', 'readwrite', s => { s.put(node); }),
  putNodes: nodes => tx('nodes', 'readwrite', s => { nodes.forEach(n => s.put(n)); }),
  deleteNode: id => tx('nodes', 'readwrite', s => { s.delete(id); }),
  // 본문은 따로 저장해서 문서를 열 때만 읽는다 (문서가 많아도 시작이 빠름)
  getContent: id => tx('content', 'readonly', s => reqP(s.get(id))).then(r => (r ? r.text : null)),
  putContent: (id, text) => tx('content', 'readwrite', s => { s.put({ id, text }); }),
  deleteContent: id => tx('content', 'readwrite', s => { s.delete(id); }),
  allContent: () => tx('content', 'readonly', s => reqP(s.getAll())),
  // 폴더 메모 이미지 (원본 대신 줄인 사본 Blob)
  getImage: id => tx('images', 'readonly', s => reqP(s.get(id))),
  putImage: img => tx('images', 'readwrite', s => { s.put(img); }),
  allImages: () => tx('images', 'readonly', s => reqP(s.getAll())),
  getMeta: key => tx('meta', 'readonly', s => reqP(s.get(key))),
  setMeta: (key, val) => tx('meta', 'readwrite', s => { s.put(val, key); }),
  // 노드와 본문을 한 트랜잭션으로 저장 (중간에 꺼져도 반쪽 저장이 안 생김)
  putNodeAndContent: (node, text) => open().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(['nodes', 'content'], 'readwrite');
    t.objectStore('nodes').put(node);
    t.objectStore('content').put({ id: node.id, text });
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  })),
  clearAll: () => open().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(['nodes', 'content', 'meta'], 'readwrite');
    ['nodes', 'content', 'meta'].forEach(n => t.objectStore(n).clear());
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  })),
};
