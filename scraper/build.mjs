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

// ---------- セット商品の中身・同じ商品の別の売り方 ----------
// parts: セット商品に入っている単品の ID（✓ を「このセットで買った」にすると中身にも ✓ が付く）
// alts:  同じおもちゃの別の売り方（SUPER BEST 版・プレバン版・2次発送など）。どれで買ったかを選べるようにする
// どちらも一覧（list.json）に入れる（✓ を押したときにすぐ要るため）。
// 間違いは data/extra.json の sets（足す）/ unsets（外す）: { セットID: [単品ID, …] }、
// alts の間違いは notAlts: [商品ID, …]（その商品を別の売り方のまとまりから外す）
const SET_NAME = /セット|[&＆]|付き|同梱|パック/;
// 商品の系統。CSM（大人向け）と PREMIUM DX は DX と別物なので混ぜない
const lineOf = (name) => (/CSM|COMPLETESELECTION/i.test(norm(name)) ? 'csm' : /PREMIUMDX/i.test(norm(name)) ? 'premium' : 'dx');
// 名前から「どのおもちゃか」の部分を取り出す。「SUPER BEST 変身ベルト DXデンオウベルト」→「デンオウベルト」
export function toyKey(name) {
  return norm(name)
    .replace(/【[^】]*】/g, '')
    .replace(/ver\.?20th|ver\.?\d+周年/gi, '')
    .replace(/^(SUPERBEST|PREMIUMDX|DX|CSM|変身ベルト|COMPLETESELECTIONMODIFICATION)+/i, '')
    .replace(/^(SUPERBEST|PREMIUMDX|DX|CSM|変身ベルト)+/i, '')
    // 末尾のカッコは CSM の別名表記（「（CSMオーズドライバー）」）だけ外す。「（シルバー）」などは別の商品
    .replace(/\((CSM|コンプリート)[^()]*(\([^)]*\))?[^()]*\)$/i, '');
}
// セット名の中に単品の名前が「区切りから区切りまで」出てくるか。
// 「メモリアルバイスタンプ…」の中の「バイスタンプ…」や「ディスプレイ台座用…」の中の「ディスプレイ台座」は数えない
const BEFORE = /(^|[&・(（]|DX|変身ベルト|SUPERBEST|CSM|版)$/i;
const AFTER = /^($|[&・(（【]|セット|ver)/i;
function nameHas(name, key) {
  // 空白を消した文字列で探し、もとの空白の位置も区切りとして扱う
  const n = (name || '').normalize('NFKC').replace(/[‐－―−]/g, '-').replace(/【[^】]*】/g, '');
  let flat = ''; const gap = new Set();
  for (const ch of n) { if (/[\s・･]/.test(ch)) gap.add(flat.length); else flat += ch; }
  for (let i = flat.indexOf(key); i >= 0; i = flat.indexOf(key, i + 1)) {
    const j = i + key.length;
    if ((gap.has(i) || BEFORE.test(flat.slice(0, i))) && (gap.has(j) || AFTER.test(flat.slice(j)))) return true;
  }
  return false;
}
// セット内容の 1 行から名前の部分を取り出す。「変身ベルト DXマイスドライバー…1」→「マイスドライバー」
export function contentKey(line) {
  return toyKey(
    norm(line)
      .replace(/(…+|\.{2,}|・{2,}|x|×)\s*[\d一二三四五六七八九十]+(個|枚|本|種|点|式|セット)?(各\d+枚)?$/i, '')
      .replace(/[…\.]+$/, '')
  ).replace(/(本体|一式)$/, '');
}
const isSetName = (name) => SET_NAME.test(norm(name));
const isSB = (name) => /SUPERBEST/i.test(norm(name));

export function buildSets(toys, { sets = {}, unsets = {}, notAlts = [] } = {}) {
  const ids = new Set(toys.map((t) => t.id));
  const byId = new Map(toys.map((t) => [t.id, t]));
  const notAlt = new Set(notAlts);
  // 同じ系統で同じ名前のものを 1 つのまとまりに
  const groups = new Map();
  for (const t of toys) {
    if (isSetName(t.name)) continue;
    const k = toyKey(t.name);
    if (k.length < 4) continue;
    const g = `${lineOf(t.name)}:${k}`;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(t);
  }
  const out = new Map();
  const put = (id, key, val) => out.set(id, { ...out.get(id), [key]: val });
  for (const list of groups.values()) {
    const g = list.filter((t) => !notAlt.has(t.id));
    if (g.length < 2) continue;
    for (const t of g) put(t.id, 'alts', g.filter((x) => x !== t).map((x) => x.id));
  }
  // まとまりから 1 つ選ぶ: セットと同じく SUPER BEST かどうか → 公式サイトの商品（pb でない）→ 【2次】などが付かない物 → 新しい物
  const pickOne = (cands, set) =>
    [...cands].sort((a, b) =>
      (isSB(b.name) === isSB(set.name)) - (isSB(a.name) === isSB(set.name)) ||
      a.id.startsWith('pb') - b.id.startsWith('pb') ||
      /【/.test(a.name) - /【/.test(b.name) ||
      String(b.id).localeCompare(String(a.id), 'en', { numeric: true }))[0];

  const parts = new Map();
  for (const s of toys) {
    const line = lineOf(s.name);
    const own = toyKey(s.name);
    const keys = new Set((s.contents || []).map(contentKey).filter((k) => k.length >= 5));
    const setName = isSetName(s.name);
    const hits = new Map(); // key -> 候補の商品
    for (const [g, list] of groups) {
      const [gl, k] = [g.slice(0, g.indexOf(':')), g.slice(g.indexOf(':') + 1)];
      if (k.length < 5 || k === own) continue;
      if (gl !== line && !(line === 'premium' && gl === 'dx')) continue;
      if (keys.has(k) || (setName && nameHas(s.name, k))) hits.set(k, list.filter((t) => t.id !== s.id));
    }
    // 値段がセット以上の物は中身ではない
    for (const [k, list] of hits) {
      const ok = list.filter((p) => !(p.price && s.price && p.price >= s.price));
      if (ok.length) hits.set(k, ok); else hits.delete(k);
    }
    // 「DXガヴ」と「DXガヴver.」のように、長い名前に含まれる短い名前は外す
    const ks = [...hits.keys()];
    for (const k of ks) if (ks.some((o) => o !== k && o.includes(k))) hits.delete(k);
    // セットらしい名前でない商品は、2 つ以上見つかったときだけ（単品の付属品を中身と取り違えないように）
    if (!setName && hits.size < 2) continue;
    if (hits.size) parts.set(s.id, new Set([...hits.values()].map((list) => pickOne(list, s).id)));
  }
  for (const [id, list] of Object.entries(sets)) {
    if (!ids.has(id)) continue;
    if (!parts.has(id)) parts.set(id, new Set());
    for (const p of list) if (ids.has(p) && p !== id) parts.get(id).add(p);
  }
  for (const [id, list] of Object.entries(unsets)) for (const p of list) parts.get(id)?.delete(p);
  for (const [id, set] of parts) if (set.size) put(id, 'parts', [...set].filter((p) => byId.has(p)));
  return out;
}

export function buildAppData(toys, extra = {}) {
  const setInfo = buildSets(toys, extra);
  const list = toys.map((t) => ({ ...listItem(t), ...setInfo.get(t.id) }));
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
