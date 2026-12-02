// 仮面ライダーおもちゃウェブ（バンダイ公式）から商品情報を取得して data/toys.json を更新する。
//
// 使い方:
//   node scrape.mjs                       … 通常実行（一覧を全ページ見て、新商品だけ詳細を取得）
//   node scrape.mjs --max-pages 1 --limit 12 --max-details 5   … 試運転用
//
// 方針（事前調査の結果）:
//   - robots.txt は存在しない（404）ので禁止パスはない。起動時に毎回確認し、禁止されていたら取得しない。
//   - 一覧の limit は 500 まで効く。limit=100 なら全 1,500 件強が約 16 リクエストで取れるので、
//     一覧は毎回全ページ見る（深いページの商品の価格・状態の変化も拾えるため）。
//   - カードの tag_xxx クラスに作品コード・カテゴリコードが入っており、作品別・カテゴリ別一覧の結果と
//     一致することを確認済み。なので作品・カテゴリはタグから紐づける（作品別に一覧を回すより大幅に少ない
//     リクエストで済む）。
//   - 詳細ページは「まだ詳細を取っていない商品」だけ取る。
//   - 1 回でも取得に失敗したら（リトライ後）何も書き込まずに終了する。

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import { writeAppData } from './build.mjs';
import { diffChanges, mergeChangeLog, addHistory } from './changes.mjs';
import { checkToys } from './checks.mjs';
import { buildFeed } from './feed.mjs';
import { HINT_PAGES, MAX_TOPICS_PER_RUN, parseHints, topicId, mergeHints, mergeChecked } from './hints.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const TOYS_PATH = path.join(DATA_DIR, 'toys.json');
const META_PATH = path.join(DATA_DIR, 'meta.json');
const RIDERS_PATH = path.join(ROOT, 'riders.json');
const EXTRA_PATH = path.join(DATA_DIR, 'extra.json');
const CHANGES_PATH = path.join(DATA_DIR, 'changes.json');
const FEED_PATH = path.join(DATA_DIR, 'feed.xml');
const HINTS_PATH = path.join(DATA_DIR, 'hints.json');

const ORIGIN = 'https://toy.bandai.co.jp';
const LIST_PATH = '/ja/series/rider/item/';
const USER_AGENT =
  'RiderToyInfoBot/1.0 (+https://github.com/; fan-made toy catalog, 1 request/sec, once a day)';
const INTERVAL_MS = 1200;
const RETRIES = 3;

const CATEGORY_CODES = ['belt', 'narikiri', 'linkitem', 'figure', 'sofvi', 'csm', 'superbest', 'henshinsoundcard', 'other'];
// 1 商品に複数のカテゴリタグが付くので、代表カテゴリはこの優先順で決める
const CATEGORY_PRIORITY = ['belt', 'csm', 'superbest', 'henshinsoundcard', 'figure', 'sofvi', 'linkitem', 'narikiri', 'other'];

// ---------- 引数 ----------
function parseArgs(argv) {
  const opts = { maxPages: Infinity, limit: 100, maxDetails: Infinity };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => Number(argv[++i]);
    if (a === '--max-pages') opts.maxPages = next();
    else if (a === '--limit') opts.limit = next();
    else if (a === '--max-details') opts.maxDetails = next();
    else throw new Error(`不明な引数: ${a}`);
  }
  return opts;
}

// ---------- 日付 ----------
function todayJST() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}
// 「2027年03月13日」→「2027-03-13」
function toIsoDate(text) {
  const m = /(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(text || '');
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}
function toPrice(text) {
  const m = /([\d,]+)円/.exec(text || '');
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

// ---------- 通信（間隔・リトライ・robots） ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastRequestAt = 0;

class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status}: ${url}`);
    this.status = status;
  }
}

async function fetchText(url) {
  let lastErr;
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    const wait = lastRequestAt + INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'ja' },
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 404) throw new HttpError(404, url); // リトライしない
      if (!res.ok) throw new HttpError(res.status, url);
      return await res.text();
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) throw err;
      lastErr = err;
      console.warn(`  取得失敗 (${attempt}/${RETRIES}) ${url}: ${err.message}`);
      if (attempt < RETRIES) await sleep(INTERVAL_MS * attempt * 3);
    }
  }
  throw lastErr;
}

let disallowRules = [];
async function loadRobots() {
  try {
    const txt = await fetchText(`${ORIGIN}/robots.txt`);
    let applies = false;
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.replace(/#.*/, '').trim();
      const m = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
      if (!m) continue;
      const key = m[1].toLowerCase();
      if (key === 'user-agent') applies = m[2] === '*' || /RiderToyInfoBot/i.test(m[2]);
      else if (key === 'disallow' && applies && m[2]) disallowRules.push(m[2]);
    }
    console.log(`robots.txt: 禁止パス ${disallowRules.length} 件`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) console.log('robots.txt: なし（制限なし）');
    else throw err;
  }
}
function allowed(url) {
  const p = new URL(url).pathname;
  return !disallowRules.some((rule) => p.startsWith(rule));
}
async function politeFetch(url) {
  if (!allowed(url)) throw new Error(`robots.txt で禁止されているため取得しません: ${url}`);
  return fetchText(url);
}

// ---------- 一覧ページ ----------
function listUrl(page, limit) {
  return `${ORIGIN}${LIST_PATH}?p=${page}&brand=&c=&limit=${limit}&ofg=&ofl=&q=`;
}

function parseList(html) {
  const $ = cheerio.load(html);

  // 作品のプルダウン（公式が持っている作品コード一覧）
  const brands = {};
  $('select[name="brand"] option').each((_, el) => {
    const code = $(el).attr('value');
    if (code) brands[code] = $(el).text().trim();
  });

  const total = Number(($('.search_cnt').text().match(/全(\d+)件/) || [])[1] || 0);
  const lastPage = Math.max(
    1,
    ...$('.box_pager a')
      .map((_, el) => Number((/[?&]p=(\d+)/.exec($(el).attr('href') || '') || [])[1] || 0))
      .get()
  );

  const items = [];
  $('li.productList').each((_, li) => {
    const $li = $(li);
    const href = $li.children('a').first().attr('href') || '';
    const abs = new URL(href, `${ORIGIN}${LIST_PATH}`).href;

    let id;
    let url;
    let hasDetailPage;
    const m = /\/item\/01_(\d+)\//.exec(abs);
    const pb = /p-bandai\.jp\/item\/item-(\d+)/.exec(abs);
    if (m) {
      id = m[1];
      url = `${ORIGIN}${LIST_PATH}01_${id}/`;
      hasDetailPage = true;
    } else if (pb) {
      // 公式サイト内に個別ページがなく、プレミアムバンダイへ直接リンクしている商品
      id = `pb${pb[1]}`;
      url = abs;
      hasDetailPage = false;
    } else {
      console.warn(`  商品IDが読めないカードをスキップ: ${href}`);
      return;
    }

    const tags = $li
      .find('.color_tags .tag')
      .map((_, t) => {
        const cls = ($(t).attr('class') || '').split(/\s+/).find((c) => c.startsWith('tag_'));
        return cls ? { code: cls.slice(4), label: $(t).text().trim() } : null;
      })
      .get();
    const statusEl = $li.find('.tag_status').filter((_, t) => !$(t).hasClass('limited')).first();
    const isPremiumBandai =
      $li.find('.tag_status.limited').length > 0 || tags.some((t) => t.code === 'p-bandai') || !!pb;

    const dates = {};
    $li.find('p.date').each((_, p) => {
      const [label, value] = $(p).text().split('：');
      if (label && value) dates[label.trim()] = toIsoDate(value);
    });

    const img = $li.find('img').first().attr('src');
    items.push({
      id,
      url,
      hasDetailPage,
      name: $li.find('p.ttl').text().trim(),
      tags,
      status: statusEl.length ? statusEl.text().trim() : null,
      isPremiumBandai,
      price: toPrice($li.find('p.price').text()),
      releaseDate: dates['発売日'] ?? null,
      preorderStart: dates['予約開始'] ?? null,
      preorderEnd: dates['予約終了'] ?? null,
      image: img ? new URL(img, ORIGIN).href : null,
      // プレバンで買える商品はカードにプレバン商品番号（data-modelid）が付いている。手動追加分との重複チェックに使う
      pbItem: pb ? pb[1] : $li.find('[data-modelid]').first().attr('data-modelid') || null,
    });
  });

  return { brands, total, lastPage, items };
}

// ---------- 詳細ページ ----------
function parseDetail(html) {
  const $ = cheerio.load(html);
  const $d = $('.item_detail');
  if (!$d.length) throw new Error('詳細ページの形式が想定と違います（.item_detail がない）');

  const images = [];
  $d.find('a[data-fancybox="js-fancybox-itemImgGalleryGroup"]').each((_, a) => {
    const href = $(a).attr('href');
    if (href && !images.includes(href)) images.push(new URL(href, ORIGIN).href);
  });

  const spec = {};
  $d.find('.price p').each((_, p) => {
    const label = $(p).find('.price_label').text().trim();
    const value = $(p).text().split('：').slice(1).join('：').trim();
    if (label) spec[label] = value;
  });

  const detailHead = () => ({
    name: $d.find('.item_title').text().trim() || null,
    price: toPrice(spec['価格']),
    releaseDate: toIsoDate(spec['発売日']),
    preorderStart: toIsoDate(spec['予約開始']),
    preorderEnd: toIsoDate(spec['予約終了']),
    age: spec['対象年齢'] || null,
    images,
  });

  // 説明文: <br> を改行にしてテキスト化（HTML ソース側の改行は捨てる。残すと 1 行ごとに空行ができる）
  const descHtml = ($d.find('.description').first().html() || '')
    .replace(/\r?\n/g, '')
    .replace(/<br\s*\/?>/gi, '\n');
  const descText = cheerio
    .load(`<div>${descHtml}</div>`)('div')
    .text()
    .split('\n')
    .map((s) => s.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // 新しい書き方のページ（2026 年後半〜）は .description が空で、本文が .free_space に
  // 「■商品説明」「■セット内容」… の見出しつき段落で入っている
  if (!descText) {
    const free = parseFreeSpace($d.find('.free_space').first().html() || '');
    if (free.description || free.contents.length) return { ...detailHead(), ...free };
  }

  // ［セット内容］ の段落を取り出す（空行まで）
  const contents = [];
  let description = descText;
  const sm = /[［\[]セット内容[］\]]\n([\s\S]*?)(?:\n\n|$)/.exec(descText);
  if (sm) {
    for (const line of sm[1].split('\n')) {
      const t = line.replace(/^[・･\-]\s*/, '').trim();
      if (t) contents.push(t);
    }
    description = (descText.slice(0, sm.index) + descText.slice(sm.index + sm[0].length))
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  return { ...detailHead(), description, contents };
}

// .free_space（段落ごとの <p>）を「■見出し」で区切って、商品説明とセット内容を取り出す。
// 「■備考」（注意書き）や「プレミアムバンダイの商品ページで…」の案内は捨てる
const FREE_KEEP = ['商品説明', '商品サイズ', '電池'];
const FREE_HEADINGS = /^(商品説明|セット内容|商品サイズ|サイズ|対象年齢|使用電池|電池|備考|素材|材質|仕様|価格|発売|販売|お届け|注意)/;
function parseFreeSpace(html) {
  // 見出しは太字（<b><strong>商品説明</strong></b>）。「■」が付くページと付かないページがあるので、
  // 短い太字は「■見出し」の行にそろえる
  // （古いページは <strong> だけ・<div> 区切りのこともある）
  const marked = html
    .replace(/\r?\n/g, '')
    .replace(/<b(\s[^>]*)?>/gi, '<strong>')
    .replace(/<\/b>/gi, '</strong>')
    .replace(/(?:<strong[^>]*>\s*)+■?\s*([^<]{1,20}?)\s*(?:<\/strong>\s*)+/gi, '\n■$1\n')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<div[^>]*>/gi, '\n');
  const text = cheerio
    .load(`<div>${marked}</div>`)('div')
    .text()
    .split('\n')
    .map((l) => l.replace(/ /g, ' ').trim())
    .filter(Boolean);
  const sections = [{ title: '_lead', lines: [] }]; // 最初の見出しより前のひとこと（「…が登場！」など）
  for (const line of text) {
    const m = /^■\s*(.+?)\s*$/.exec(line);
    // 見出しとして扱うのは決まった名前だけ（本文中の強調の太字は本文のまま）
    if (m && FREE_HEADINGS.test(m[1])) sections.push({ title: m[1], lines: [] });
    else if (m && sections.length) sections.at(-1).lines.push(m[1]);
    else if (sections.length) sections.at(-1).lines.push(line);
  }
  const contents = [];
  const desc = [];
  for (const sec of sections) {
    if (/セット内容/.test(sec.title)) {
      for (const l of sec.lines) {
        const t = l.replace(/^[・･-]\s*/, '').trim();
        if (t) contents.push(t);
      }
    } else if (sec.title === '_lead' || FREE_KEEP.some((k) => sec.title.includes(k))) {
      const body = sec.lines.filter((l) => !/^▼+$/.test(l) && !/商品ページでさらに詳しい情報/.test(l)).join('\n');
      if (body) desc.push(sec.title === '商品説明' || sec.title === '_lead' ? body : `［${sec.title}］\n${body}`);
    }
  }
  return { description: desc.join('\n\n'), contents };
}

// ---------- 組み立て ----------
function pickRider(tags, brandCodes) {
  const riderTags = tags.filter((t) => brandCodes.has(t.code));
  return {
    rider: riderTags[0]?.code ?? null,
    riderName: riderTags[0]?.label ?? null,
    riders: riderTags.map((t) => t.code),
  };
}
// 公式でカテゴリタグが付いていない商品（約2割）は、商品名から推定する
const NAME_RULES = [
  [/^CSM|COMPLETE SELECTION/i, 'csm'],
  [/^SUPER BEST/i, 'superbest'],
  [/HENSHIN SOUND CARD/i, 'henshinsoundcard'],
  [/変身ベルト|ドライバー|ベルト/, 'belt'],
  [/ソフビ/, 'sofvi'],
  [/フィギュア|Figuarts|^TAF|装動|掌動|SO-DO|SHODO/i, 'figure'],
  [/^DX/, 'narikiri'],
];
function pickCategory(tags, name) {
  const cats = [...new Set(tags.map((t) => t.code).filter((c) => CATEGORY_CODES.includes(c)))];
  if (!cats.length) {
    const hit = NAME_RULES.find(([re]) => re.test(name || ''));
    return { category: hit ? hit[1] : 'other', categories: [hit ? hit[1] : 'other'], categoryGuessed: !!hit };
  }
  const primary = CATEGORY_PRIORITY.find((c) => cats.includes(c)) ?? 'other';
  return { category: primary, categories: cats, categoryGuessed: false };
}

// 詳細ページの読み方を変えたら上げる。古い読み方で説明が取れなかった商品は取り直す
const DETAIL_PARSER = 4;

const WATCHED = ['name', 'price', 'releaseDate', 'preorderStart', 'preorderEnd', 'status', 'isPremiumBandai', 'rider', 'category'];

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const today = todayJST();
  console.log(`== 取得開始 ${today} (limit=${opts.limit}) ==`);

  const riders = JSON.parse(await fs.readFile(RIDERS_PATH, 'utf8'));
  const riderCodes = new Set(riders.map((r) => r.code));
  const riderNameOf = (code) => riders.find((r) => r.code === code)?.name ?? null;

  // 手で足す商品・作品分けの上書き（data/extra.json）
  let extra = { add: [], override: {} };
  try {
    extra = { add: [], override: {}, ...JSON.parse(await fs.readFile(EXTRA_PATH, 'utf8')) };
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`data/extra.json が読めません: ${err.message}`);
  }
  const applyOverride = (item) => {
    const o = extra.override[item.id];
    if (!o) return item;
    const out = { ...item, ...o };
    if (o.rider) out.riderName = o.riderName ?? riderNameOf(o.rider) ?? item.riderName;
    return out;
  };

  let existing = [];
  try {
    existing = JSON.parse(await fs.readFile(TOYS_PATH, 'utf8'));
  } catch {
    console.log('toys.json がないので初回取得として全件を取ります');
  }
  const byId = new Map(existing.map((t) => [t.id, t]));
  // 初回（データが空）は全部が「新しい」扱いになってしまうので、firstSeen を空にして NEW にしない
  const isInitial = existing.length === 0;

  await loadRobots();

  // 1) 一覧を全ページ
  const listed = new Map();
  let brands = {};
  let lastPage = 1;
  for (let page = 1; page <= Math.min(lastPage, opts.maxPages); page++) {
    const html = await politeFetch(listUrl(page, opts.limit));
    const parsed = parseList(html);
    if (page === 1) {
      brands = parsed.brands;
      lastPage = parsed.lastPage;
      console.log(`一覧: 全${parsed.total}件 / ${lastPage}ページ`);
      if (!parsed.items.length) throw new Error('一覧から商品が 1 件も読めません（ページの形式が変わった可能性）');
    }
    for (const it of parsed.items) if (!listed.has(it.id)) listed.set(it.id, it);
    console.log(`  p${page}: ${parsed.items.length}件`);
  }

  // マスターにない作品コードを警告（新作ライダーが始まったら riders.json に追加する）
  const brandCodes = new Set(Object.keys(brands));
  const unknownRiders = [...brandCodes].filter((c) => !riderCodes.has(c)).map((c) => ({ code: c, name: brands[c] }));
  for (const u of unknownRiders) {
    console.warn(`::warning::riders.json にない作品コードがあります: ${u.code}（${u.name}）→「その他」に入ります`);
  }

  // 2) 新規・変更をマージ
  const newIds = [];
  const changes = []; // 今回見つかった変化（予約開始・再販・価格変更・発売日決定・延期）
  const result = new Map(byId);
  for (const it of listed.values()) {
    const old = byId.get(it.id);
    const base = applyOverride({
      id: it.id,
      name: it.name,
      ...pickRider(it.tags, brandCodes),
      ...pickCategory(it.tags, it.name),
      price: it.price,
      releaseDate: it.releaseDate,
      preorderStart: it.preorderStart,
      preorderEnd: it.preorderEnd,
      status: it.status,
      isPremiumBandai: it.isPremiumBandai,
      pbItem: it.pbItem,
      url: it.url,
    });
    if (!old) {
      if (!isInitial) {
        newIds.push(it.id);
        changes.push(...diffChanges(null, base, today));
      }
      result.set(it.id, {
        ...base,
        age: null,
        description: '',
        contents: [],
        images: it.image ? [it.image] : [],
        hasDetailPage: it.hasDetailPage,
        detailFetchedAt: null,
        firstSeen: isInitial ? null : today,
        updatedAt: today,
      });
    } else {
      const changed = WATCHED.filter((k) => JSON.stringify(old[k]) !== JSON.stringify(base[k]));
      const merged = { ...old, ...base };
      // 一覧に発売日が出ていなくても詳細で取れていたら残す
      if (!base.releaseDate && old.releaseDate) merged.releaseDate = old.releaseDate;
      changes.push(...diffChanges(old, merged, today));
      if (changed.length && !(changed.length === 1 && changed[0] === 'releaseDate' && !base.releaseDate)) {
        merged.updatedAt = today;
        console.log(`  更新 ${it.id} ${it.name}: ${changed.join(', ')}`);
      }
      result.set(it.id, merged);
    }
  }
  if (newIds.length) console.log(`新しい商品: ${newIds.length}件`);

  // 2.5) 手で足す商品を混ぜる。公式サイトに同じプレバン商品番号の商品が載ったら、そちらを使う
  const listedPb = new Map();
  for (const t of result.values()) if (t.pbItem && t.source !== 'manual') listedPb.set(String(t.pbItem), t);
  for (const raw of extra.add) {
    const pbNo = String(raw.id).replace(/^pb/, '');
    const official = listedPb.get(pbNo) || (result.get(raw.id)?.source !== 'manual' ? result.get(raw.id) : null);
    if (official) {
      console.log(`  手動追加の ${raw.id}（${raw.name}）は公式サイトに載ったので、公式の情報を使います（extra.json から消して OK）`);
      if (raw.rider && !extra.override[official.id]) {
        result.set(official.id, { ...official, rider: raw.rider, riders: raw.riders ?? [raw.rider], riderName: riderNameOf(raw.rider) });
      }
      if (result.get(raw.id)?.source === 'manual') result.delete(raw.id);
      continue;
    }
    const old = byId.get(raw.id);
    const { addedAt, ...fields } = raw;
    const item = {
      age: null,
      description: '',
      contents: [],
      images: [],
      ...fields,
      riderName: fields.riderName ?? riderNameOf(fields.rider),
      pbItem: pbNo,
      source: 'manual',
      hasDetailPage: false,
      detailFetchedAt: null,
      firstSeen: old?.firstSeen ?? addedAt ?? today,
      updatedAt: old?.updatedAt ?? addedAt ?? today,
    };
    if (old && WATCHED.some((k) => JSON.stringify(old[k]) !== JSON.stringify(item[k]))) item.updatedAt = today;
    if (old || !isInitial) changes.push(...diffChanges(old, item, today));
    result.set(raw.id, item);
  }
  // extra.json から消された手動追加分は取り除く
  const manualIds = new Set(extra.add.map((a) => a.id));
  for (const [id, t] of result) if (t.source === 'manual' && !manualIds.has(id)) result.delete(id);

  // 2.7) 一覧に載らないプレバン商品の手がかり（トップのバナー・トピックス）。
  //      ここで失敗しても本体の更新は止めない（警告だけ出して前回の hints.json のまま）
  let hintsJson = null;
  try {
    hintsJson = await collectHints(result, extra, today);
  } catch (err) {
    console.warn(`::warning::プレバン商品の手がかり集めに失敗しました（本体の更新は続けます）: ${err.message}`);
  }

  // 3) 詳細を取っていない商品だけ詳細ページを取得（新しい ID から）。
  //    前の読み方で説明が空だった商品（新しい書き方のページ）も一度だけ取り直す
  const needDetail = [...result.values()]
    .filter((t) => t.hasDetailPage && (!t.detailFetchedAt || (!t.description && (t.detailParser || 1) < DETAIL_PARSER)))
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, opts.maxDetails);
  console.log(`詳細ページ取得: ${needDetail.length}件`);
  let n = 0;
  for (const t of needDetail) {
    n++;
    try {
      const d = parseDetail(await politeFetch(t.url));
      Object.assign(t, {
        name: d.name || t.name,
        price: d.price ?? t.price,
        releaseDate: d.releaseDate ?? t.releaseDate,
        preorderStart: d.preorderStart ?? t.preorderStart,
        preorderEnd: d.preorderEnd ?? t.preorderEnd,
        age: d.age,
        description: d.description,
        contents: d.contents,
        images: d.images.length ? d.images : t.images,
        detailFetchedAt: today,
        detailParser: DETAIL_PARSER,
      });
      // 公式ページの画像が間違っている商品などは extra.json の上書きを優先
      if (extra.override[t.id]) Object.assign(t, extra.override[t.id]);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        console.warn(`  詳細ページなし(404) ${t.id}: 一覧の情報だけ使います`);
        t.hasDetailPage = false;
        continue;
      }
      throw err;
    }
    if (n % 50 === 0) console.log(`  …${n}/${needDetail.length}`);
  }

  // 4) 書き込み（ここまで来たら全取得に成功している）
  let prevChanges = null;
  try {
    prevChanges = JSON.parse(await fs.readFile(CHANGES_PATH, 'utf8'));
  } catch {}
  // 商品ごとの動き（history）に、直近のお知らせ（前回までの分も含めて）を積む。同じものは二重に入らない
  const added = addHistory(result, [...(prevChanges || []), ...changes]);
  if (added) console.log(`商品ごとの履歴: ${added}件 追加`);
  const toys =[...result.values()].sort((a, b) => String(b.id).localeCompare(String(a.id), 'en', { numeric: true }));

  // 公式データのおかしな所（説明が読めない・画像が別商品っぽい など）を警告する
  const issues = checkToys(toys, { override: extra.override, checked: extra.checked || {}, today });
  if (issues.length) {
    console.log(`データの確認が必要な商品: ${issues.length}件（確認して問題なければ extra.json の checked に書く）`);
    for (const i of issues.slice(0, 30)) console.warn(`::warning::要確認 ${i.id} ${i.name}: ${i.detail}`);
    if (issues.length > 30) console.warn(`  …ほか ${issues.length - 30}件（data/meta.json の issues に全部あります）`);
  }
  const toysJson = JSON.stringify(toys, null, 1) + '\n';

  if (hintsJson) await writeIfChanged(HINTS_PATH, hintsJson);

  // 何も変わっていなければ meta も触らない（毎日空コミットしないため）
  let prevToysJson = '';
  try {
    prevToysJson = await fs.readFile(TOYS_PATH, 'utf8');
  } catch {}
  if (prevToysJson === toysJson) {
    if (!prevChanges) await fs.writeFile(CHANGES_PATH, '[]\n');
    // RSS がまだなければ作る（中身が同じ日に毎回書き換えると空コミットになるので、ないときだけ）
    try {
      await fs.access(FEED_PATH);
    } catch {
      await fs.writeFile(FEED_PATH, buildFeed(prevChanges || [], new Map(toys.map((t) => [t.id, t]))));
    }
    // アプリ用ファイルがない・古い形のときだけ作り直す（中身が同じなら書き換えない）
    if (await writeAppData(toys)) console.log('アプリ用データだけ作り直しました');
    console.log('変更なし。toys.json は書き換えません');
    return;
  }

  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = TOYS_PATH + '.tmp';
  await fs.writeFile(tmp, toysJson);
  await fs.rename(tmp, TOYS_PATH);
  const meta = {
    lastUpdated: new Date().toISOString(),
    total: toys.length,
    newIds,
    initial: isInitial,
    unknownRiders,
    issues,
  };
  await fs.writeFile(META_PATH, JSON.stringify(meta, null, 1) + '\n');
  const log = mergeChangeLog(prevChanges || [], today, changes);
  // 1 件 1 行（差分が見やすいように）
  await fs.writeFile(CHANGES_PATH, `[\n${log.map((c) => JSON.stringify(c)).join(',\n')}\n]\n`);
  await fs.writeFile(FEED_PATH, buildFeed(log, new Map(toys.map((t) => [t.id, t]))));
  if (changes.length) console.log(`変化: ${changes.length}件（${[...new Set(changes.map((c) => c.kind))].join(', ')}）`);
  await writeAppData(toys);
  console.log(`== 完了: 全${toys.length}件（新着${newIds.length}件）==`);
}

// ---------- 一覧に載らないプレバン商品の手がかり ----------
async function collectHints(result, extra, today) {
  let prev = {};
  try {
    prev = JSON.parse(await fs.readFile(HINTS_PATH, 'utf8'));
  } catch {}
  const found = [];
  const topics = new Set();
  const add = (parsed, from) => {
    for (const p of parsed.pbs) found.push({ ...p, from });
    for (const u of parsed.topics) topics.add(u);
  };
  for (const p of HINT_PAGES) {
    const url = ORIGIN + p;
    add(parseHints(await politeFetch(url), url), url);
  }
  // まだ読んでいないトピックス記事（新しいものから）
  const checked = new Set(prev.checkedTopics || []);
  const fresh = [...topics].filter((u) => topicId(u) && !checked.has(topicId(u)))
    .sort((a, b) => topicId(b).localeCompare(topicId(a), 'en', { numeric: true }))
    .slice(0, MAX_TOPICS_PER_RUN);
  const readIds = [];
  for (const url of fresh) {
    try {
      add(parseHints(await politeFetch(url), url), url);
      readIds.push(topicId(url));
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) readIds.push(topicId(url));
      else throw err;
    }
  }
  const known = new Set();
  for (const t of result.values()) if (t.pbItem) known.add(String(t.pbItem));
  for (const a of extra.add) known.add(String(a.id).replace(/^pb/, ''));
  const { unknown } = mergeHints(prev, found, { known, ignore: extra.ignorePb || [], today });
  for (const u of unknown) console.warn(`::warning::一覧にないプレバン商品 ${u.pb}「${u.label}」 https://p-bandai.jp/item/item-${u.pb}/ （${u.from}）→ 仮面ライダーの商品なら extra.json の add に、関係なければ ignorePb に`);
  console.log(`手がかり: トップ・トピックス ${HINT_PAGES.length}ページ ＋ 記事 ${readIds.length}件 → 一覧にないプレバン商品 ${unknown.length}件`);
  const out = { unknown, checkedTopics: mergeChecked(prev.checkedTopics, readIds) };
  return JSON.stringify(out, null, 1) + '\n';
}

async function writeIfChanged(file, text) {
  try {
    if ((await fs.readFile(file, 'utf8')) === text) return false;
  } catch {}
  await fs.writeFile(file, text);
  return true;
}

export { parseList, parseDetail, parseFreeSpace, pickCategory, collectHints };

// テストから import されたときは取得処理を動かさない
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`::error::取得に失敗したので何も書き込まずに終了します: ${err.stack || err}`);
    process.exit(1);
  });
}
