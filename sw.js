// オフラインでも前回のデータで見られるようにするサービスワーカー
//
// - 画面の部品・商品データとも、まずネットから取る（更新がすぐ反映される）。
//   つながらない・5 秒以上かかるときは、前回キャッシュしたものを返す
// - 商品画像（公式サーバー）: ここでは扱わない。CORS がなく 1 枚 700KB ほどあるため、
//   キャッシュするとスマホの容量を大きく使う。ブラウザ標準のキャッシュに任せる
//
// キャッシュの形を変えたときは VERSION を上げる（古いキャッシュが消える）

const VERSION = 'v1';
const SHELL = `shell-${VERSION}`;
const DATA = `data-${VERSION}`;

const SHELL_FILES = [
  './',
  './index.html',
  './app.js',
  './style.css',
  './riders.json',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.addAll(SHELL_FILES);
      // 商品データも最初に入れておく（初回からオフラインで見られるように）
      const data = await caches.open(DATA);
      await data.addAll(['./data/list.json', './data/meta.json']).catch(() => {});
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL, DATA]);
      for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
      await self.clients.claim();
    })()
  );
});

// まずネットから取り、取れたらキャッシュを更新。つながらない（または遅すぎる）ときはキャッシュ
async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const key = stripQuery(request);
  try {
    const res = await fetchWithTimeout(request, 5000);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch (err) {
    const hit = (await cache.match(key)) || (request.mode === 'navigate' ? await cache.match(new URL('./', self.location).href) : null);
    if (hit) return hit;
    throw err;
  }
}
function fetchWithTimeout(request, ms) {
  return Promise.race([
    fetch(request),
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
}

// ?view=calendar などのクエリ違いでも同じキャッシュを使う
function stripQuery(request) {
  const url = new URL(request.url);
  url.search = '';
  return url.href;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(request, url.pathname.includes('/data/') ? DATA : SHELL));
  }
});
