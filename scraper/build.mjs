// toys.json（スクレイパーの元データ）から、アプリが読む軽いファイルを作る。
//
//   data/list.json            一覧・絞り込みに要る項目だけ（画像は 1 枚目だけ・説明文なし・空白なし）
//   data/detail/{作品}.json   説明文・セット内容・全画像など、詳細を開いたときだけ要るもの（作品ごと）
//   data/search.json          キーワード検索で説明文・セット内容も探すための文字列（検索したときだけ読む）
//
// 連動（このベルトで使えるアイテム）: 説明文に別の変身ベルトの名前が出てくる商品を、そのベルトと結ぶ。
// 詳細ファイルに uses（使えるベルトの ID）・usedBy（そのベルトで使える商品の ID）として入れる。
// 間違いは data/extra.json の unlinks、足りない分は links で直す（どちらも { 商品ID: [ベルトID, …] }）。
//
// scrape.mjs の最後に呼ばれる。手で作り直すとき: node build.mjs

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');

// 一覧に載せる項目（これ以外は詳細ファイルへ。updatedAt・detailFetchedAt などアプリで使わないものは捨てる）
const LIST_KEYS = [
  'id', 'name', 'rider', 'riders', 'category', 'categories', 'price',
  'releaseDate', 'releaseMonth', 'preorderStart', 'preorderEnd', 'status',
  'isPremiumBandai', 'pbItem', 'url', 'source', 'firstSeen',
];
const DETAIL_KEYS = ['age', 'description', 'contents', 'note', 'history'];

const isEmpty = (v) => v == null || v === '' || v === false || (Array.isArray(v) && v.length === 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 詳細ファイルの分け方。アプリ側（app.js の detailKey）と同じにすること
export const detailKey = (t) => (t.rider && /^[\w-]+$/.test(t.rider) ? t.rider : '_other');

export function listItem(t) {
  const o = {};
  for (const k of LIST_KEYS) if (!isEmpty(t[k])) o[k] = t[k];
  // [rider] / [category] と同じなら省く（アプリ側で補う）
  if (o.riders && same(o.riders, o.rider ? [o.rider] : [])) delete o.riders;
  if (o.categories && same(o.categories, [o.category])) delete o.categories;
  if (t.images?.length) o.images = [t.images[0]];
  return o;
}

export function detailItem(t) {
  const o = {};
  for (const k of DETAIL_KEYS) if (!isEmpty(t[k])) o[k] = t[k];
  if (t.images?.length > 1) o.images = t.images;
  return o;
}

// 名前の比べ方: 全角半角・空白・中黒の違いをなくす
const norm = (s) => (s || '').normalize('NFKC').replace(/[\s・･]/g, '').replace(/[‐－―−]/g, '-');
// 相手（変身ベルト）の名前から比べる部分を作る。「変身ベルト DXゼッツドライバー」→「DXゼッツドライバー」
export function beltKey(name) {
  return norm(name)
    .replace(/^(SUPERBEST|PREMIUMDX|DX|CSM)?変身ベルト/i, '$1')
    .replace(/(ver\.?[\d.]+\S*|\(.*\)|（.*）)$/i, '');
}
const isBelt = (t) => t.category === 'belt' || /ドライバー|ベルト|バックル/.test(t.name || '');

export function buildLinks(toys, { links = {}, unlinks = {} } = {}) {
  const belts = toys
    .filter(isBelt)
    .map((t) => ({ id: t.id, key: beltKey(t.name) }))
    // 短すぎる名前・セット商品は、別の商品の説明に偶然出てくるので相手にしない
    .filter((b) => b.key.length >= 6 && !/セット$/.test(b.key));
  const ids = new Set(toys.map((t) => t.id));
  const uses = new Map();
  for (const t of toys) {
    const d = norm(t.description);
    if (!d) continue;
    const own = norm(t.name);
    const hits = belts.filter((b) => b.id !== t.id && d.includes(b.key) && !own.includes(b.key));
    // 「DXガヴ」と「DXガヴver.」のように長い名前に含まれる短い名前は外す
    const keep = hits.filter((h) => !hits.some((o) => o.key.length > h.key.length && o.key.includes(h.key)));
    if (keep.length) uses.set(t.id, new Set(keep.map((h) => h.id)));
  }
  for (const [id, list] of Object.entries(links)) {
    if (!ids.has(id)) continue;
    if (!uses.has(id)) uses.set(id, new Set());
    for (const b of list) if (ids.has(b) && b !== id) uses.get(id).add(b);
  }
  for (const [id, list] of Object.entries(unlinks)) for (const b of list) uses.get(id)?.delete(b);
  const usedBy = new Map();
  for (const [id, set] of uses) {
    for (const b of set) {
      if (!usedBy.has(b)) usedBy.set(b, []);
      usedBy.get(b).push(id);
    }
  }
  // ID の数字順（新しい商品が先）
  const order = (arr) => [...arr].sort((a, b) => String(b).localeCompare(String(a), 'en', { numeric: true }));
  const out = new Map();
  for (const [id, set] of uses) if (set.size) out.set(id, { uses: order(set) });
  for (const [id, arr] of usedBy) out.set(id, { ...out.get(id), usedBy: order(arr) });
  return out;
}

export function buildAppData(toys, extra = {}) {
  const list = toys.map(listItem);
  const details = {};
  const search = {};
  const links = buildLinks(toys, extra);
  for (const t of toys) {
    const d = { ...detailItem(t), ...links.get(t.id) };
    if (Object.keys(d).length) (details[detailKey(t)] ??= {})[t.id] = d;
    const text = [t.description, ...(t.contents || [])].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (text) search[t.id] = text.toLowerCase();
  }
  return { list, details, search };
}

async function writeIfChanged(file, text) {
  try {
    if ((await fs.readFile(file, 'utf8')) === text) return false;
  } catch {}
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file);
  return true;
}

export async function writeAppData(toys, dataDir = DATA_DIR) {
  let extra = {};
  try {
    extra = JSON.parse(await fs.readFile(path.join(dataDir, 'extra.json'), 'utf8'));
  } catch {}
  const { list, details, search } = buildAppData(toys, extra);
  const detailDir = path.join(dataDir, 'detail');
  await fs.mkdir(detailDir, { recursive: true });
  let changed = 0;
  changed += await writeIfChanged(path.join(dataDir, 'list.json'), JSON.stringify(list));
  changed += await writeIfChanged(path.join(dataDir, 'search.json'), JSON.stringify(search));
  const keep = new Set();
  for (const [key, obj] of Object.entries(details)) {
    keep.add(`${key}.json`);
    changed += await writeIfChanged(path.join(detailDir, `${key}.json`), JSON.stringify(obj));
  }
  // 商品がなくなった作品のファイルは消す
  for (const f of await fs.readdir(detailDir)) {
    if (f.endsWith('.json') && !keep.has(f)) {
      await fs.unlink(path.join(detailDir, f));
      changed++;
    }
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const toys = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'toys.json'), 'utf8'));
  const n = await writeAppData(toys);
  console.log(`アプリ用データを作りました（書き換え ${n} ファイル）`);
}
