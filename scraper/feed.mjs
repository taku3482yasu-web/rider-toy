// お知らせ（data/changes.json）を RSS 2.0 にする → data/feed.xml
// RSS アプリ（Feedly・Inoreader など）に登録すると、アプリを開かなくても再販・予約開始などが届く。
//
// 公開 URL は環境変数 SITE_URL で変えられる（GitHub Pages の URL が既定）

export const SITE_URL = (process.env.SITE_URL || 'https://taku3482yasu-web.github.io/rider-toy/').replace(/\/?$/, '/');
const FEED_MAX = 100;

const LABEL = { start: '予約開始', resale: '再販', price: '価格変更', date: '発売日決定', delay: '延期', early: '発売日変更' };

const fmtDate = (iso) => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${y}年${Number(m)}月${Number(d)}日`;
};
const fmtPrice = (p) => (p == null ? '価格未定' : `${Number(p).toLocaleString('ja-JP')}円`);

// アプリの changeText（app.js）と同じ文面
export function changeText(c) {
  switch (c.kind) {
    case 'start':
      return c.to ? `${fmtDate(c.to)}から予約受付中` : '予約受付中になりました';
    case 'resale':
      return c.to ? `${fmtDate(c.to)}から再び予約受付中` : '再び予約受付中になりました';
    case 'price':
      return c.from == null ? `価格が ${fmtPrice(c.to)} に決定` : `${fmtPrice(c.from)} → ${fmtPrice(c.to)}`;
    case 'date':
      return `発売日が ${fmtDate(c.to)} に決定`;
    case 'delay':
      return `発売日が ${fmtDate(c.from)} → ${fmtDate(c.to)} に延期`;
    case 'early':
      return `発売日が ${fmtDate(c.from)} → ${fmtDate(c.to)} に変更`;
    default:
      return '';
  }
}

const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]);
// 取得は毎日 JST 7:00 なので、その日の 7:00 JST（= 前日 22:00 UTC）を配信時刻にする
const pubDate = (date) => new Date(Date.parse(`${date}T07:00:00+09:00`)).toUTCString();

// log: changes.json（新しい順）、toysById: id -> 商品（価格・作品名・URL を添えるため）
export function buildFeed(log, toysById = new Map(), now = new Date()) {
  const items = log
    .filter((c) => LABEL[c.kind])
    .slice(0, FEED_MAX)
    .map((c) => {
      const t = toysById.get(c.id);
      const link = `${SITE_URL}?item=${encodeURIComponent(c.id)}`;
      const name = t?.name ?? c.name;
      const desc = [changeText(c), t ? `${fmtPrice(t.price)}（税込）` : '', t?.riderName || ''].filter(Boolean).join(' ・ ');
      return [
        '  <item>',
        `   <title>${xml(`【${LABEL[c.kind]}】${name}`)}</title>`,
        `   <link>${xml(link)}</link>`,
        `   <guid isPermaLink="false">${xml(`rider-toy-${c.date}-${c.id}-${c.kind}`)}</guid>`,
        `   <pubDate>${pubDate(c.date)}</pubDate>`,
        `   <category>${xml(LABEL[c.kind])}</category>`,
        `   <description>${xml(desc)}</description>`,
        '  </item>',
      ].join('\n');
    });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    ' <channel>',
    '  <title>ライダーおもちゃ図鑑 お知らせ</title>',
    `  <link>${xml(SITE_URL)}?view=news</link>`,
    `  <atom:link href="${xml(SITE_URL)}data/feed.xml" rel="self" type="application/rss+xml"/>`,
    '  <description>仮面ライダーのおもちゃの予約開始・再販・価格変更・発売日の決定や延期（非公式ファンサイト）</description>',
    '  <language>ja</language>',
    `  <lastBuildDate>${now.toUTCString()}</lastBuildDate>`,
    ...items,
    ' </channel>',
    '</rss>',
    '',
  ].join('\n');
}
