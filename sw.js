// 앱 화면 파일을 기기에 저장해서 오프라인에서도 열리게 한다. (원고는 IndexedDB에 따로 저장됨)
const CACHE = 'writer-v1110';
const FILES = ['./', 'index.html', 'style.css', 'js/app.js', 'js/store.js', 'js/db.js', 'js/sync.js', 'js/drive.js', 'js/chat.js', 'js/scriv.js', 'js/vendor-zip.js', 'js/vendor-cm.js',
  'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'no-store' })))).then(() => self.skipWaiting()));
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
    // 깃허브 페이지의 10분 캐시를 건너뛰고 항상 최신 파일을 받는다
    fetch(e.request, { cache: 'no-store' }).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
