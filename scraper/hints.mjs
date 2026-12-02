// 一覧に載らないプレバン限定品に気づくための「手がかり」集め。
//
// 公式おもちゃサイトのトップ（バナー）・トピックス一覧・トピックス記事には、商品一覧に出てこない
// プレミアムバンダイ商品へのリンク（p-bandai.jp/item/item-1000xxxxxx/）が載ることがある。
// その商品番号のうち、toys.json にも extra.json の add にもないものを data/hints.json に残し、
// Actions のログに警告を出す。アプリはお知らせタブにリンクとして出す。
//
// 取るのは toy.bandai.co.jp のページだけ（p-bandai.jp には取りに行かない）。

import * as cheerio from 'cheerio';

export const HINT_PAGES = ['/ja/series/rider/', '/ja/series/rider/topics/'];
export const MAX_TOPICS_PER_RUN = 5; // まだ見ていない記事を 1 回に読む上限
const KEEP_DAYS = 60; // 見えなくなった手がかりを残す日数
const PB_RE = /p-bandai\.jp\/item\/item-(\d{10})/;
const TOPIC_RE = /\/ja\/series\/rider\/topics\/(\d+_\d+)\/?$/;

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

// 名前らしさ: 日本語を含み、「CSM_カブトゼクター」「gochipod」のようなファイル名っぽくないもの
const JA = /[぀-ヿ一-鿿]/;
const labelScore = (s) => (!s ? 0 : JA.test(s) && !/_/.test(s) ? 3 : JA.test(s) ? 2 : 1);
export const betterLabel = (a, b) => (labelScore(b) > labelScore(a) ? b : a || b || '');
// alt が名前らしくなければ、記事タイトルの「」の中（商品名のことが多い）を使う
export function pickLabel(alt, text) {
  if (labelScore(alt) === 3) return alt;
  const quoted = [...(text || '').matchAll(/「([^」]{2,40})」/g)].map((m) => m[1]);
  const q = quoted.find((s) => !/^仮面ライダー\S*$/.test(s) && !/フォーム$/.test(s)) || quoted[0];
  return q || alt || (text || '').slice(0, 60);
}

// 1 ページから、プレバン商品へのリンクとトピックス記事へのリンクを拾う
export function parseHints(html, pageUrl) {
  const $ = cheerio.load(html);
  const pbs = new Map();
  const topics = new Set();
  $('a[href]').each((_, a) => {
    let href;
    try {
      href = new URL($(a).attr('href'), pageUrl).href;
    } catch {
      return;
    }
    const pb = PB_RE.exec(href)?.[1];
    if (pb) {
      const img = $(a).find('img').first();
      // バナーの alt は「レイジングソード1」のように番号付きなので外す
      const alt = clean(img.attr('alt')).replace(/\s*[0-9０-９]+$/, '');
      const text = clean($(a).find('.ttl').first().text()) || clean($(a).text());
      const prev = pbs.get(pb) || {};
      pbs.set(pb, {
        pb,
        label: betterLabel(prev.label, pickLabel(alt, text)),
        text: prev.text || (text && text !== alt ? text.slice(0, 160) : ''),
        image: prev.image || img.attr('src') || $(a).find('source').attr('srcset') || '',
      });
      return;
    }
    if (TOPIC_RE.test(new URL(href).pathname) && href.startsWith('https://toy.bandai.co.jp/')) topics.add(href.replace(/\/?$/, '/'));
  });
  // 記事ページなら、ページのタイトルを手がかりの説明に使う
  const title = clean($('title').text()).split('|')[0].trim();
  for (const p of pbs.values()) if (!p.label) p.label = title;
  return { pbs: [...pbs.values()], topics: [...topics] };
}

export const topicId = (url) => TOPIC_RE.exec(new URL(url).pathname)?.[1] ?? null;

// 前回の hints.json と今回見つけたものを合わせる。
//   known: 一覧・手動追加にあるプレバン商品番号, ignore: extra.json の ignorePb（確認して関係なかった番号）
export function mergeHints(prev, found, { known, ignore = [], today }) {
  const ignoreSet = new Set(ignore.map(String));
  const limit = new Date(Date.parse(today) - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  const byPb = new Map((prev?.unknown || []).map((u) => [u.pb, u]));
  const seenNow = new Set();
  for (const f of found) {
    seenNow.add(f.pb);
    const old = byPb.get(f.pb);
    byPb.set(f.pb, {
      pb: f.pb,
      label: betterLabel(old?.label, f.label),
      text: f.text || old?.text || '',
      image: f.image || old?.image || '',
      from: f.from || old?.from || '',
      firstSeen: old?.firstSeen || today,
    });
  }
  const unknown = [...byPb.values()]
    .filter((u) => !known.has(u.pb) && !ignoreSet.has(u.pb))
    .filter((u) => seenNow.has(u.pb) || u.firstSeen >= limit)
    .sort((a, b) => b.firstSeen.localeCompare(a.firstSeen) || b.pb.localeCompare(a.pb));
  return { unknown };
}

// 読み終えたトピックス記事の ID（新しいものから 300 件だけ覚える）
export function mergeChecked(prev, ids) {
  return [...new Set([...ids, ...(prev || [])])].slice(0, 300);
}
