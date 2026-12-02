// toys.json（スクレイパーの元データ）から、アプリが読む軽いファイルを作る。
//
//   data/list.json            一覧・絞り込みに要る項目だけ（画像は 1 枚目だけ・説明文なし・空白なし）
//   data/detail/{作品}.json   説明文・セット内容・全画像など、詳細を開いたときだけ要るもの（作品ごと）
//   data/search.json          キーワード検索で説明文・セット内容も探すための文字列（検索したときだけ読む）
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
const DETAIL_KEYS = ['age', 'description', 'contents', 'note'];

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

export function buildAppData(toys) {
  const list = toys.map(listItem);
  const details = {};
  const search = {};
  for (const t of toys) {
    const d = detailItem(t);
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
  const { list, details, search } = buildAppData(toys);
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
