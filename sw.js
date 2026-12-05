// 앱 화면 파일을 기기에 저장해서 오프라인에서도 열리게 한다. (원고는 IndexedDB에 따로 저장됨)
const CACHE = 'writer-v1136';
const FILES = ['./', 'index.html', 'style.css', 'js/app.js', 'js/store.js', 'js/db.js', 'js/sync.js', 'js/drive.js', 'js/chat.js', 'js/scriv.js', 'js/images.js', 'js/writing.js', 'js/talk.js', 'js/talkdata.js', 'js/talkbook.js', 'js/vendor-avatar.js', 'js/vendor-zip.js', 'js/vendor-cm.js',
  'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

// 깃허브 페이지는 중간 서버(CDN)에 파일을 최대 10분 보관함 → 주소에 매번 다른 꼬리표를 붙여 원본에서 바로 받음
const tag = () => Date.now().toString(36);
const fresh = req => {
  const u = new URL(req.url); u.searchParams.set('_', tag());
  return new Request(u, { credentials: 'same-origin', redirect: 'follow' });
};

self.addEventListener('install', e => {
  // 꼬리표를 붙여 원본에서 받고, 저장은 꼬리표 없는 이름으로 (오프라인에서 꺼내 쓰기 쉽게)
  const v = tag();
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(async f => {
    const r = await fetch(f + '?_=' + v, { cache: 'no-store' });
    if (r.ok) await c.put(f, r);
  }))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// 앱 파일: 네트워크 먼저 (업데이트 반영), 안 되면 저장본. 구글 API 요청은 건드리지 않음.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(fresh(e.request), { cache: 'no-store' }).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
