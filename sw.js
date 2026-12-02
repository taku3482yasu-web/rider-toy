// オフラインでも前回のデータで見られるようにするサービスワーカー
//
// - 商品データ（data/ 以下）: キャッシュがあればすぐそれを返し、裏でネットから最新を取ってキャッシュを更新する
//   （stale-while-revalidate）。list.json / meta.json の中身が変わっていたら、開いている画面に
//   「data-updated」を知らせる → 画面に「新しい情報があります」バーが出る
//   ?fresh=1 付きのときは、ネットから取る（バーを押して差し替えるとき）
// - 画面の部品（HTML・JS・CSS など）: まずネットから取る（サイトの更新がすぐ反映される）。
//   つながらない・3 秒以上かかるときは、前回キャッシュしたものを返す
// - 商品画像（公式サーバー）: ここでは扱わない。ブラウザ標準のキャッシュに任せる
//
// キャッシュの形を変えたときは VERSION を上げる（古いキャッシュが消える）

const VERSION = 'v2';
const SHELL = `shell-${VERSION}`;
const DATA = `data-${VERSION}`;
const NOTIFY = ['/data/list.json', '/data/meta.json']; // 変わったら画面に知らせるファイル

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
      // 一覧のデータも最初に入れておく（初回からオフラインで見られるように）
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

// ?view=calendar や ?fresh=1 などのクエリ違いでも同じキャッシュを使う
function stripQuery(request) {
  const url = new URL(typeof request === 'string' ? request : request.url);
  url.search = '';
  return url.href;
}

function fetchWithTimeout(request, ms, init) {
  return Promise.race([
    fetch(request, init),
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
}

// 画面の部品: まずネット、だめならキャッシュ
async function networkFirst(request, cacheName, timeout, init) {
  const cache = await caches.open(cacheName);
  const key = stripQuery(request);
  try {
    const res = await fetchWithTimeout(request, timeout, init);
    if (res.ok) await cache.put(key, res.clone());
    return res;
  } catch (err) {
    const hit = (await cache.match(key)) || (request.mode === 'navigate' ? await cache.match(new URL('./', self.location).href) : null);
    if (hit) return hit;
    throw err;
  }
}

// 商品データ: キャッシュをすぐ返し、裏で更新。中身が変わったら画面に知らせる
async function staleWhileRevalidate(event) {
  const { request } = event;
  const cache = await caches.open(DATA);
  const key = stripQuery(request);
  const cached = await cache.match(key);
  // 比べる用の写しは先に取っておく（cached そのものは画面に渡すので、あとからは読めない）
  const copy = cached?.clone();
  const refresh = (async () => {
    const res = await fetch(key, { cache: 'no-cache' });
    if (!res.ok) return res;
    const path = new URL(key).pathname;
    const watch = copy && NOTIFY.some((p) => path.endsWith(p));
    const before = watch ? await copy.text() : null;
    await cache.put(key, res.clone());
    if (watch && before !== (await res.clone().text())) {
      for (const client of await self.clients.matchAll({ type: 'window' })) {
        client.postMessage({ type: 'data-updated', path });
      }
    }
    return res;
  })();
  if (cached) {
    event.waitUntil(refresh.catch(() => {})); // オフラインなら何もしない
    return cached;
  }
  return refresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.includes('/data/')) {
    if (url.searchParams.has('fresh')) event.respondWith(networkFirst(stripQuery(request), DATA, 10000, { cache: 'no-cache' }));
    else event.respondWith(staleWhileRevalidate(event));
  } else {
    event.respondWith(networkFirst(request, SHELL, 3000));
  }
});
