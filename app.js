'use strict';

const CATEGORIES = [
  ['belt', '変身ベルト'],
  ['narikiri', 'なりきり'],
  ['linkitem', 'キーアイテム'],
  ['figure', 'フィギュア'],
  ['sofvi', 'ソフビ'],
  ['csm', 'CSM'],
  ['superbest', 'SUPER BEST'],
  ['henshinsoundcard', 'HENSHIN SOUND CARD'],
  ['other', 'その他'],
];
const CAT_LABEL = Object.fromEntries(CATEGORIES);
const ERAS = [
  ['showa', '昭和'],
  ['heisei', '平成'],
  ['reiwa', '令和'],
  ['spinoff', 'スピンオフ'],
];
const OTHER_RIDER = '_other';
const NEW_DAYS = 7;
const SEEN_KEY = 'riderToy.seenIds';
const WISH_KEY = 'riderToy.wish';
const OWN_KEY = 'riderToy.own';
const VIEWS = ['list', 'news', 'calendar', 'wish'];
const CHANGES_SEEN_KEY = 'riderToy.changesSeen'; // お知らせをどこまで見たか（日付）
const BADGE_DAYS = 14; // カードに「再販」「延期」などのバッジを出す日数
// 変化の種類（scraper/changes.mjs と同じ）。[ラベル, CSS クラス]
const CHANGE = {
  start: ['予約開始', 'c-start'],
  resale: ['再販', 'c-resale'],
  price: ['価格変更', 'c-price'],
  date: ['発売日決定', 'c-date'],
  delay: ['延期', 'c-delay'],
  early: ['発売日変更', 'c-date'],
};
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

const PLACEHOLDER =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#e9e6e1"/><text x="100" y="108" font-size="16" text-anchor="middle" fill="#8a847b" font-family="sans-serif">画像なし</text></svg>'
  );

const $ = (sel) => document.querySelector(sel);
const els = {
  updated: $('#updated'),
  notice: $('#notice'),
  noticeText: $('#noticeText'),
  list: $('#list'),
  count: $('#count'),
  q: $('#q'),
  priceMin: $('#priceMin'),
  priceMax: $('#priceMax'),
  newOnly: $('#newOnly'),
  sort: $('#sort'),
  orderBtn: $('#orderBtn'),
  riderChips: $('#riderChips'),
  catChips: $('#catChips'),
  eraButtons: $('#eraButtons'),
  detail: $('#detail'),
  detailBody: $('#detailBody'),
  filters: $('#filters'),
  filterToggle: $('#filterToggle'),
  tabs: $('#tabs'),
  wishCount: $('#wishCount'),
  deadline: $('#deadline'),
  soon: $('#soon'),
  monthNav: $('#monthNav'),
  sortBox: $('#sortBox'),
};

let toys = [];
let riders = [];
let riderIndex = new Map(); // code -> 放送順の番号
let riderInfo = new Map(); // code -> riders.json の要素
let freshIds = new Set(); // 前回から増えた商品
let showFreshOnly = false;
let wish = new Set(); // ほしいものリスト（商品 ID）
let own = new Set(); // 持ってる商品（商品 ID）
const details = new Map(); // 作品キー -> Promise<{ id: 説明文・全画像など }>（詳細を開いたときに読む）
let searchText = null; // id -> 説明文・セット内容（小文字）。検索欄に文字が入ったときだけ読む
let searchLoading = null;
let changes = []; // data/changes.json（新しい順）
let latestChange = new Map(); // id -> 直近 BADGE_DAYS 日の最新の変化（カードのバッジ用）
let hints = []; // data/hints.json の unknown（公式サイトで見つけた、一覧にないプレバン商品）

const state = {
  q: '',
  riders: new Set(),
  cats: new Set(),
  min: '',
  max: '',
  rel: '',
  shop: '',
  newOnly: false,
  own: '', // '' すべて / 'no' 持ってない物だけ / 'yes' 持ってる物だけ
  sort: 'rider',
  order: 'desc', // desc: 新しい作品が上
  view: 'list',
  month: '', // カレンダーの月 YYYY-MM（空なら今月）
};

// ---------- ユーティリティ ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function todayJST() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}
const TODAY = todayJST();
const NEW_SINCE = new Date(Date.parse(TODAY) - NEW_DAYS * 86400000).toISOString().slice(0, 10);

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${y}年${Number(m)}月${Number(d)}日`;
}
function fmtPrice(p) {
  return p == null ? '価格未定' : `${p.toLocaleString('ja-JP')}円`;
}
// 画像 URL に日本語や空白が入っていることがあるのでエンコードする
function imgSrc(u) {
  if (!u) return PLACEHOLDER;
  return /%[0-9A-Fa-f]{2}/.test(u) ? u : encodeURI(u);
}
// 一覧用の小さい画像（200×200・約13KB）。公式の画像は 1 枚 50〜700KB あるので、カードではこちらを使う。
// プレバンの画像サーバーは /model/xl|b|m|s/ でサイズ違いを持っている。公式サイト側の画像の商品も、
// プレバン商品番号があれば同じサーバーの m を使う（読めなければ data-full の元画像に切り替える）
const PB_IMG = 'https://bandai-a.akamaihd.net/bc/img/model/';
function thumbSrc(t) {
  const u = t.images?.[0];
  if (!u) return PLACEHOLDER;
  const m = /^https:\/\/bandai-a\.akamaihd\.net\/bc\/img\/model\/(?:xl|b|m)\/(.+)$/.exec(u);
  if (m) return `${PB_IMG}m/${m[1]}`;
  const no = /^\d{10}$/.test(t.pbItem || '') ? t.pbItem : (/\/(\d{10})_\d+\.jpg$/.exec(u) || [])[1];
  return no ? `${PB_IMG}m/${no}_1.jpg` : imgSrc(u);
}
function thumbImg(t, size, attrs = 'loading="lazy"') {
  const src = thumbSrc(t);
  const full = imgSrc(t.images?.[0]);
  return `<img src="${esc(src)}"${src !== full ? ` data-full="${esc(full)}"` : ''} alt="" width="${size}" height="${size}" ${attrs} decoding="async">`;
}
function isNew(t) {
  return !!t.firstSeen && t.firstSeen > NEW_SINCE;
}
function fmtMonth(ym) {
  const [y, m] = ym.split('-');
  return `${y}年${Number(m)}月`;
}
function isReleased(t) {
  if (t.releaseDate) return t.releaseDate <= TODAY;
  // 手動追加の商品は「○月発送予定」しか分からないことがある。その月が過ぎたら発売済み扱い
  if (t.releaseMonth) return t.releaseMonth < TODAY.slice(0, 7);
  if (t.status === '予約受付中') return false;
  if (hasDeadline(t)) return t.preorderEnd < TODAY;
  return false;
}
function riderKey(t) {
  return t.rider && riderInfo.has(t.rider) ? t.rider : OTHER_RIDER;
}
function riderLabel(code, fallback) {
  if (code === OTHER_RIDER) return 'その他・シリーズ共通';
  return riderInfo.get(code)?.name ?? fallback ?? code;
}

function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* プライベートモードなどでは保存しない */
  }
}

// ---------- URL クエリ ⇔ 状態 ----------
function readQuery() {
  const p = new URLSearchParams(location.search);
  state.q = p.get('q') ?? '';
  state.riders = new Set((p.get('r') || '').split(',').filter(Boolean));
  state.cats = new Set((p.get('c') || '').split(',').filter(Boolean));
  state.min = p.get('min') ?? '';
  state.max = p.get('max') ?? '';
  state.rel = ['pre', 'out'].includes(p.get('rel')) ? p.get('rel') : '';
  state.shop = ['general', 'pb'].includes(p.get('shop')) ? p.get('shop') : '';
  state.newOnly = p.get('new') === '1';
  state.own = ['no', 'yes'].includes(p.get('own')) ? p.get('own') : '';
  state.sort = [...els.sort.options].some((o) => o.value === p.get('sort')) ? p.get('sort') : 'rider';
  state.order = p.get('order') === 'asc' ? 'asc' : 'desc';
  state.view = VIEWS.includes(p.get('view')) ? p.get('view') : 'list';
  state.month = /^\d{4}-\d{2}$/.test(p.get('m') || '') ? p.get('m') : '';
}
function writeQuery() {
  const p = new URLSearchParams();
  if (state.q) p.set('q', state.q);
  if (state.riders.size) p.set('r', [...state.riders].join(','));
  if (state.cats.size) p.set('c', [...state.cats].join(','));
  if (state.min !== '') p.set('min', state.min);
  if (state.max !== '') p.set('max', state.max);
  if (state.rel) p.set('rel', state.rel);
  if (state.shop) p.set('shop', state.shop);
  if (state.newOnly) p.set('new', '1');
  if (state.own) p.set('own', state.own);
  if (state.sort !== 'rider') p.set('sort', state.sort);
  if (state.order !== 'desc') p.set('order', state.order);
  if (state.view !== 'list') p.set('view', state.view);
  if (state.view === 'calendar' && state.month) p.set('m', state.month);
  const qs = p.toString();
  history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
}

// ---------- 絞り込み・並び替え ----------
// list.json は [rider] / [category] と同じときは riders / categories を省いている
const ridersOf = (t) => (t.riders?.length ? t.riders : t.rider ? [t.rider] : []);
const catsOf = (t) => t.categories || [t.category];
// 作品で絞り込むときのキー（複数の作品に入る商品もある。どれにも当てはまらなければ「その他」）
function riderKeysOf(t) {
  const codes = ridersOf(t).filter((c) => riderInfo.has(c));
  return codes.length ? codes : [OTHER_RIDER];
}

// 説明文の検索用データ（gzip で約 150KB）は、検索欄に文字が入ったときに初めて読む
function loadSearch() {
  searchLoading ??= fetch('data/search.json')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((obj) => {
      if (!obj) {
        searchLoading = null; // 読めなかったら次の検索でもう一度
        return;
      }
      searchText = obj;
      if (state.q.trim()) render();
    });
  return searchLoading;
}

// 検索用に文字をそろえる: 全角半角（ｶﾞｯﾁｬ→ガッチャ）・大文字小文字・カタカナ→ひらがな、
// 空白・長音・中黒・記号の違いは無視。「がっちゃど」でも「ガッチャード」が見つかる
function normSearch(s) {
  return String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s　ー〜~・･\-‐－―−_.,、。!！?？&＆'’"”()（）「」『』\[\]【】/／]/g, '');
}
const hayCache = new Map(); // id -> そろえた商品名＋説明文
function hayOf(t) {
  let h = hayCache.get(t.id);
  if (h === undefined) {
    // 作品名も入れる（「がっちゃーど」で、名前にガッチャードと付かないガッチャードの商品も出る）
    h = normSearch(`${t.name} ${riderKeysOf(t).map((k) => riderLabel(k)).join(' ')} ${searchText?.[t.id] || ''}`);
    if (searchText) hayCache.set(t.id, h); // 説明文が届く前の分は覚えない
  }
  return h;
}

function filtered() {
  const words = state.q.trim().split(/[\s　]+/).map(normSearch).filter(Boolean);
  if (words.length && !searchText) loadSearch(); // 届くまでは商品名だけで探す
  const min = state.min === '' ? null : Number(state.min);
  const max = state.max === '' ? null : Number(state.max);
  return toys.filter((t) => {
    if (showFreshOnly && !freshIds.has(t.id)) return false;
    if (state.riders.size && !riderKeysOf(t).some((c) => state.riders.has(c))) return false;
    if (state.cats.size && !catsOf(t).some((c) => state.cats.has(c))) return false;
    if (min != null && (t.price == null || t.price < min)) return false;
    if (max != null && (t.price == null || t.price > max)) return false;
    if (state.rel === 'pre' && isReleased(t)) return false;
    if (state.rel === 'out' && !isReleased(t)) return false;
    if (state.shop === 'pb' && !t.isPremiumBandai) return false;
    if (state.shop === 'general' && t.isPremiumBandai) return false;
    if (state.newOnly && !isNew(t)) return false;
    if (state.own === 'no' && hasIt(t.id)) return false;
    if (state.own === 'yes' && !own.has(t.id)) return false;
    if (words.length) {
      const hay = hayOf(t);
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

// 発売日がない商品（プレバン）は予約開始日で代用
const sortDate = (t) => t.releaseDate || (t.releaseMonth ? `${t.releaseMonth}-01` : '') || t.preorderStart || '';
const idNum = (t) => Number(String(t.id).replace(/\D/g, '')) || 0;

function compare(sort) {
  switch (sort) {
    case 'dateDesc':
      return (a, b) => sortDate(b).localeCompare(sortDate(a)) || idNum(b) - idNum(a);
    case 'dateAsc':
      return (a, b) => (sortDate(a) || '9999').localeCompare(sortDate(b) || '9999') || idNum(a) - idNum(b);
    case 'priceAsc':
      return (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity);
    case 'priceDesc':
      return (a, b) => (b.price ?? -1) - (a.price ?? -1);
    case 'new':
      return (a, b) => (b.firstSeen || '').localeCompare(a.firstSeen || '') || idNum(b) - idNum(a);
    default:
      // 作品内は発売日順（新しい作品が上のときは発売日も新しい順）
      return state.order === 'desc' ? compare('dateDesc') : compare('dateAsc');
  }
}

function orderedRiderKeys(keys) {
  const sign = state.order === 'desc' ? -1 : 1;
  return [...keys].sort((a, b) => {
    if (a === OTHER_RIDER) return 1;
    if (b === OTHER_RIDER) return -1;
    const ea = riderInfo.get(a).era === 'spinoff';
    const eb = riderInfo.get(b).era === 'spinoff';
    if (ea !== eb) return ea ? 1 : -1; // スピンオフはいつも本編の後ろ
    return sign * (riderIndex.get(a) - riderIndex.get(b));
  });
}

// ---------- ほしいものリスト ----------
function loadWish() {
  try {
    const arr = JSON.parse(storageGet(WISH_KEY) || '[]');
    wish = new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    wish = new Set();
  }
}
function toggleWish(id) {
  wish.has(id) ? wish.delete(id) : wish.add(id);
  storageSet(WISH_KEY, JSON.stringify([...wish]));
}
function loadOwn() {
  try {
    const arr = JSON.parse(storageGet(OWN_KEY) || '[]');
    own = new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    own = new Set();
  }
}
// ✓ を付ける。via はセットで買ったときのセットの ID（中身の買った記録は 0 円にして、お金を二重に数えない）
function addOwn(id, via = null) {
  own.add(id);
  if (via) {
    buys.set(id, { price: 0, date: buys.get(via)?.date || TODAY });
    ownVia.set(id, via);
  } else {
    // 買った記録: とりあえず定価と今日の日付で作る（詳細画面で直せる）
    if (!buys.has(id)) buys.set(id, { price: toys.find((t) => t.id === id)?.price ?? null, date: TODAY });
    ownVia.delete(id);
  }
}
function saveOwnAll() {
  storageSet(OWN_KEY, JSON.stringify([...own]));
  saveBuys();
  saveOwnVia();
}
// ✓ を外す。セットを外したときは、そのセットで付けた中身の ✓ も外す。外した ID を返す
function removeOwn(id) {
  const out = [id];
  own.delete(id);
  buys.delete(id);
  ownVia.delete(id);
  for (const [p, s] of [...ownVia]) {
    if (s !== id) continue;
    own.delete(p);
    buys.delete(p);
    ownVia.delete(p);
    out.push(p);
  }
  saveOwnAll();
  return out;
}
// ✓ ボタンを押したとき。セット商品や、セットにも入っている・別の売り方がある商品は「どれで買った？」を出す
function tapOwn(id) {
  const t = toys.find((x) => x.id === id);
  if (!t) return;
  if (own.has(id)) {
    const off = removeOwn(id);
    off.forEach(syncOwn);
    if (off.length > 1) toast(`セットの中身 ${off.length - 1} 点の ✓ も外しました`);
    return;
  }
  if (t.parts?.length) return openBuyHow(t, t);
  const { singles, sets } = buyChoices(t);
  if (singles.length > 1 || sets.length) return openBuyHow(t);
  addOwn(id);
  saveOwnAll();
  syncOwn(id);
}

// ---------- セット商品・同じ商品の別の売り方 ----------
// list.json の parts（セットに入っている単品）・alts（同じおもちゃの別の売り方）は scraper/build.mjs の buildSets が作る。
// セットで買った中身は、どのセットで買ったかを ownVia に覚えておく（セットの ✓ を外したら中身も外すため）
const OWN_VIA_KEY = 'riderToy.ownVia';
let ownVia = new Map(); // 中身の ID -> セットの ID
let inSets = new Map(); // 単品の ID -> その単品が入っているセットの ID
function loadOwnVia() {
  try {
    const o = JSON.parse(storageGet(OWN_VIA_KEY) || '{}');
    ownVia = new Map(Object.entries(o && typeof o === 'object' ? o : {}).map(([a, b]) => [String(a), String(b)]).filter(([a]) => own.has(a)));
  } catch {
    ownVia = new Map();
  }
}
function saveOwnVia() {
  storageSet(OWN_VIA_KEY, JSON.stringify(Object.fromEntries(ownVia)));
}
function buildSetIndex() {
  inSets = new Map();
  for (const t of toys) {
    for (const p of t.parts || []) {
      if (!inSets.has(p)) inSets.set(p, []);
      inSets.get(p).push(t.id);
    }
  }
}
// 集め具合で「持ってる」に数えるか: ✓ を付けた物・同じおもちゃの別の売り方（alts）に ✓・それが入っているセットに ✓。
// セットそのものは、中身を単品で全部持っていても数えない（セットに ✓ のときだけ）
const toyIndex = { list: null, map: null };
function hasIt(id, have = own) {
  if (have.has(id)) return true;
  if (toyIndex.list !== toys) Object.assign(toyIndex, { list: toys, map: new Map(toys.map((x) => [x.id, x])) });
  const t = toyIndex.map.get(id);
  if (!t) return false;
  const same = [id, ...(t.alts || [])];
  return same.some((x) => have.has(x) || (inSets.get(x) || []).some((s) => have.has(s)));
}
const byIds = (ids) => (Array.isArray(ids) ? ids.map((id) => toys.find((x) => x.id === id)).filter(Boolean) : []);
// 「どれで買った？」の候補: 同じおもちゃの売り方（自分を含む）と、それらが入っているセット
function buyChoices(t) {
  const singles = [t, ...byIds(t.alts)];
  const sets = byIds([...new Set(singles.flatMap((x) => inSets.get(x.id) || []))]).sort(compare('dateDesc'));
  return { singles, sets };
}

// どれで買ったかを選ぶ画面。set を渡すと、そのセットの中身を選ぶ画面から始める
function openBuyHow(t, set = null) {
  const dlg = $('#buyHow');
  const body = $('#buyHowBody');
  const meta = (x) =>
    [fmtPrice(x.price), x.releaseDate ? fmtDate(x.releaseDate) : x.releaseMonth ? fmtMonth(x.releaseMonth) : '', x.isPremiumBandai ? 'プレバン' : '']
      .filter(Boolean)
      .join(' ・ ');
  const head = (label) => `
    <div class="detail-head"><p class="detail-rider">${esc(label)}</p>
      <button type="button" class="icon-btn detail-close" data-bh-close aria-label="閉じる">×</button></div>`;
  const draw = () => {
    if (set) {
      const parts = byIds(set.parts);
      body.innerHTML = `${head('このセットに入っている物')}
        <h2 class="detail-name">${esc(set.name)}</h2>
        <p class="help-note">${esc(meta(set))}</p>
        <div class="bh-list">${parts
          .map(
            (p) => `<label class="bh-item bh-check">
              <input type="checkbox" data-bh-part="${esc(p.id)}" ${own.has(p.id) ? 'checked disabled' : 'checked'}>
              ${thumbImg(p, 56)}
              <span class="bh-text"><span class="bh-name">${esc(p.name)}</span><span class="bh-meta">${own.has(p.id) ? 'もう持ってる' : esc(meta(p))}</span></span>
            </label>`
          )
          .join('')}</div>
        <p class="help-note">チェックした物にも ✓ が付きます。使ったお金はセットの値段だけを数えます（中身は 0 円で記録）。</p>
        <div class="detail-buttons">
          <button type="button" class="sub-btn bh-main" data-bh-ok>このセットで買った ✓</button>
          ${set !== t ? '<button type="button" class="sub-btn" data-bh-back>← 戻る</button>' : ''}
        </div>`;
      return;
    }
    const { singles, sets } = buyChoices(t);
    const item = (x, attr, sub) => `
      <button type="button" class="bh-item" ${attr}="${esc(x.id)}" ${own.has(x.id) ? 'disabled' : ''}>
        ${thumbImg(x, 56)}
        <span class="bh-text"><span class="bh-name">${esc(x.name)}</span><span class="bh-meta">${own.has(x.id) ? 'もう持ってる' : esc(sub)}</span></span>
        <span class="bh-go" aria-hidden="true">›</span>
      </button>`;
    body.innerHTML = `${head('どれで買いましたか？')}
      <h2 class="detail-name">${esc(t.name)}</h2>
      <h3 class="sub">単品で買った</h3>
      <div class="bh-list">${singles.map((x) => item(x, 'data-bh-single', meta(x))).join('')}</div>
      ${
        sets.length
          ? `<h3 class="sub">セットで買った</h3>
            <div class="bh-list">${sets.map((s) => item(s, 'data-bh-set', `${meta(s)} ／ 中身：${byIds(s.parts).map((p) => p.name).join('、')}`)).join('')}</div>
            <p class="help-note">セットを選ぶと、セットに入っている物にもまとめて ✓ が付きます。</p>`
          : ''
      }`;
  };
  draw();
  body.onclick = (e) => {
    if (e.target.closest('[data-bh-close]')) return dlg.close();
    const single = e.target.closest('[data-bh-single]');
    if (single) {
      const id = single.dataset.bhSingle;
      addOwn(id);
      saveOwnAll();
      syncOwn(id);
      dlg.close();
      if (id !== t.id) toast(`「${toys.find((x) => x.id === id)?.name}」に ✓ を付けました`);
      return;
    }
    const s = e.target.closest('[data-bh-set]');
    if (s) {
      set = toys.find((x) => x.id === s.dataset.bhSet);
      draw();
      return;
    }
    if (e.target.closest('[data-bh-back]')) {
      set = null;
      draw();
      return;
    }
    if (e.target.closest('[data-bh-ok]')) {
      const picked = [...body.querySelectorAll('[data-bh-part]:checked:not(:disabled)')].map((c) => c.dataset.bhPart);
      if (!own.has(set.id)) addOwn(set.id);
      picked.forEach((p) => addOwn(p, set.id));
      saveOwnAll();
      [set.id, ...picked].forEach(syncOwn);
      dlg.close();
      toast(picked.length ? `セットと中身 ${picked.length} 点に ✓ を付けました` : 'セットに ✓ を付けました');
    }
  };
  dlg.onclick = (e) => {
    if (e.target === dlg) dlg.close(); // 外側（暗いところ）を押したら閉じる
  };
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
}

let toastTimer;
function toast(msg) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = msg;
  el.hidden = false;
  // 詳細などのダイアログが開いていると下に隠れるので、開いているダイアログの中に出す
  const top = [...document.querySelectorAll('dialog[open]')].pop();
  (top || document.body).append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2500);
}

// ---------- 買った値段と日付 ----------
// id -> { price: 円 | null, date: 'YYYY-MM-DD' | '' }。持ってる（✓）の商品だけ持つ
const BUY_KEY = 'riderToy.buys';
let buys = new Map();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function cleanBuy(v) {
  const price = Number.isFinite(Number(v?.price)) && v?.price !== '' && v?.price != null ? Math.max(0, Math.round(Number(v.price))) : null;
  const date = DATE_RE.test(v?.date || '') ? v.date : '';
  return { price, date };
}
function loadBuys() {
  try {
    const obj = JSON.parse(storageGet(BUY_KEY) || '{}');
    buys = new Map(Object.entries(obj && typeof obj === 'object' ? obj : {}).map(([id, v]) => [String(id), cleanBuy(v)]));
  } catch {
    buys = new Map();
  }
}
function saveBuys() {
  storageSet(BUY_KEY, JSON.stringify(Object.fromEntries(buys)));
}

function buyBoxHtml(t) {
  if (!own.has(t.id)) return '<div id="buyBox"></div>';
  const b = buys.get(t.id) || { price: null, date: '' };
  const via = ownVia.has(t.id) ? toys.find((x) => x.id === ownVia.get(t.id)) : null;
  return `
    <div id="buyBox" class="buy-box">
      <h3 class="sub">買った記録</h3>
      ${via ? `<p class="help-note via-note">「<button type="button" class="link-btn" data-rel="${esc(via.id)}">${esc(via.name)}</button>」で買った物です（お金はセットの方で数えるので 0 円）。</p>` : ''}
      <div class="buy-fields">
        <label><span>値段</span><input type="number" inputmode="numeric" min="0" step="1" data-buy-price="${esc(t.id)}" value="${b.price ?? ''}" placeholder="${t.price ?? ''}">円</label>
        <label><span>買った日</span><input type="date" data-buy-date="${esc(t.id)}" value="${esc(b.date)}" max="${TODAY}"></label>
      </div>
      <p class="help-note">✓ を付けた日と定価が入っています。実際の値段・日付に直すと「使ったお金」に反映されます。</p>
    </div>`;
}

// 使ったお金: 買った記録（値段と日付があるもの）を月・年ごとに
function spendStats() {
  const rows = [...buys].filter(([id, b]) => own.has(id) && b.price != null && b.date);
  const byMonth = new Map();
  const byYear = new Map();
  for (const [, b] of rows) {
    byMonth.set(b.date.slice(0, 7), (byMonth.get(b.date.slice(0, 7)) || 0) + b.price);
    byYear.set(b.date.slice(0, 4), (byYear.get(b.date.slice(0, 4)) || 0) + b.price);
  }
  const missing = [...own].filter((id) => {
    const b = buys.get(id);
    return !b || b.price == null || !b.date;
  }).length;
  return { rows, byMonth, byYear, missing, total: rows.reduce((n, [, b]) => n + b.price, 0) };
}

function renderSpend() {
  if (!own.size) return '';
  const { rows, byMonth, byYear, missing, total } = spendStats();
  const ym = TODAY.slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(ym, i - 11));
  const max = Math.max(1, ...months.map((m) => byMonth.get(m) || 0));
  const yen = (n) => `${n.toLocaleString('ja-JP')}円`;
  return `
    <section class="spend">
      <h2 class="news-title">使ったお金 <small>持ってる ✓ の買った記録から</small></h2>
      <div class="wish-sum spend-sum">
        <p><span class="sum-label">今月</span><strong>${yen(byMonth.get(ym) || 0)}</strong></p>
        <p><span class="sum-label">今年</span><strong>${yen(byYear.get(TODAY.slice(0, 4)) || 0)}</strong></p>
        <p><span class="sum-label">ぜんぶ</span><strong>${yen(total)}</strong><small>${rows.length}件</small></p>
      </div>
      <div class="spend-chart" role="img" aria-label="この 12 か月の月ごとの金額">${months
        .map((m) => {
          const v = byMonth.get(m) || 0;
          return `<div class="spend-col${m === ym ? ' now' : ''}" title="${fmtMonth(m)} ${yen(v)}"><span class="spend-val">${v ? (v >= 10000 ? `${Math.round(v / 1000) / 10}万` : v.toLocaleString('ja-JP')) : ''}</span><span class="spend-bar" style="height:${Math.round((v / max) * 100)}%"></span><span class="spend-m">${Number(m.slice(5))}月</span></div>`;
        })
        .join('')}</div>
      ${byYear.size > 1 ? `<p class="spend-years">${[...byYear].sort((a, b) => b[0].localeCompare(a[0])).map(([y, v]) => `${y}年 ${yen(v)}`).join(' ・ ')}</p>` : ''}
      ${missing ? `<p class="help-note">値段か日付がない持ってる物 ${missing}件は入っていません（詳細画面の「買った記録」で入れられます）。</p>` : ''}
    </section>`;
}
function ownBtn(t, extraClass = '') {
  const on = own.has(t.id);
  const label = on ? '持ってるを外す' : '持ってる';
  return `<button type="button" class="own ${extraClass}" data-own="${esc(t.id)}" aria-pressed="${on}" aria-label="${label}" title="${label}">✓</button>`;
}
function favBtn(t, extraClass = '') {
  const on = wish.has(t.id);
  const label = on ? 'ほしいものから外す' : 'ほしいものに追加';
  return `<button type="button" class="fav ${extraClass}" data-fav="${esc(t.id)}" aria-pressed="${on}" aria-label="${label}" title="${label}">${on ? '♥' : '♡'}</button>`;
}

// ---------- 日付まわり ----------
function daysUntil(iso) {
  return Math.round((Date.parse(iso) - Date.parse(TODAY)) / 86400000);
}
function weekday(iso) {
  return WEEK[new Date(`${iso}T00:00:00Z`).getUTCDay()];
}
function currentMonth() {
  return state.month || TODAY.slice(0, 7);
}
function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}
// 公式は締切のない常時受付の商品に「2999年1月1日」を入れているので、締切なしとして扱う
function hasDeadline(t) {
  return !!t.preorderEnd && t.preorderEnd < '2100';
}
// 予約受付中で、締切がまだ来ていないもの（締切なしは含まない）
function isOpenPreorder(t) {
  return t.status === '予約受付中' && hasDeadline(t) && t.preorderEnd >= TODAY;
}

// ---------- 描画 ----------
// 一覧は全件を一度に作らず、BATCH 件ずつ足していく（スマホで固まらないように）
const BATCH = 40;
const DEADLINE_MAX = 15;
const EAGER_IMAGES = 4; // 最初に見えている数枚だけはすぐ読む
let cardIndex = 0; // 今回の描画で何枚目のカードか（最初の数枚だけ eager にするため）
let feed = null; // { groups: [{ key, items, shown, el }], gi }
let feedObserver = null;
const collapsed = new Set(); // 折りたたんだ作品
let deadlineAll = false;

function cardHtml(t) {
  const cat = CAT_LABEL[t.category] || 'その他';
  const date = t.releaseDate
    ? `発売日 ${fmtDate(t.releaseDate)}`
    : t.releaseMonth
      ? `${fmtMonth(t.releaseMonth)}発送${isReleased(t) ? '' : '予定'}`
    : t.preorderStart
      ? `予約開始 ${fmtDate(t.preorderStart)}`
      : '発売日未定';
  return `
    <article class="card" data-id="${esc(t.id)}" tabindex="0" role="button" aria-label="${esc(t.name)}の詳細">
      <div class="thumb">
        ${thumbImg(t, 200, cardIndex++ < EAGER_IMAGES ? 'fetchpriority="high"' : 'loading="lazy"')}
        <div class="badges">
          ${isNew(t) ? '<span class="badge badge-new">NEW</span>' : ''}
          ${t.isPremiumBandai ? '<span class="badge badge-pb">プレバン</span>' : ''}
          ${changeBadge(t)}
        </div>
        ${favBtn(t, 'fav-card')}
        ${ownBtn(t, 'own-card')}
      </div>
      <div class="card-body">
        <p class="card-name">${esc(t.name)}</p>
        <p class="card-rider">${esc(riderLabel(riderKey(t), t.riderName))}</p>
        <p class="card-price">${esc(fmtPrice(t.price))}</p>
        <p class="card-date">${esc(date)}${t.status ? ` <span class="status">${esc(t.status)}</span>` : ''}</p>
        ${isOpenPreorder(t) ? `<p class="card-deadline">予約締切 ${esc(fmtDate(t.preorderEnd))}</p>` : ''}
        <span class="tag tag-${esc(t.category)}">${esc(cat)}</span>
      </div>
    </article>`;
}

function changeBadge(t) {
  const c = latestChange.get(t.id);
  return c ? `<span class="badge badge-change ${CHANGE[c.kind][1]}">${CHANGE[c.kind][0]}</span>` : '';
}

// 変化の説明文（例「発売日が 2027年1月24日 → 2027年2月28日 に延期」）
function changeText(c) {
  const d = (v) => (v ? fmtDate(v) : '');
  switch (c.kind) {
    case 'start':
      return c.to ? `${d(c.to)}から予約受付中` : '予約受付中になりました';
    case 'resale':
      return c.to ? `${d(c.to)}から再び予約受付中` : '再び予約受付中になりました';
    case 'price':
      return c.from == null ? `価格が ${fmtPrice(c.to)} に決定` : `${fmtPrice(c.from)} → ${fmtPrice(c.to)}`;
    case 'date':
      return `発売日が ${d(c.to)} に決定`;
    case 'delay':
      return `発売日が ${d(c.from)} → ${d(c.to)} に延期`;
    case 'early':
      return `発売日が ${d(c.from)} → ${d(c.to)} に変更`;
    default:
      return '';
  }
}

function newsRow(c) {
  const t = toys.find((x) => x.id === c.id);
  const [label, cls] = CHANGE[c.kind];
  const body = `
      <span class="ev-kind ${cls}">${label}</span>
      <span class="ev-name">${esc(t?.name ?? c.name)}<small>${esc(changeText(c))}${t ? ` ・ ${esc(riderLabel(riderKey(t), t.riderName))}` : ''}</small></span>`;
  if (!t) return `<li class="ev ev-gone"><img src="${PLACEHOLDER}" alt="" width="44" height="44">${body}</li>`;
  return `
    <li class="ev${wish.has(t.id) ? ' ev-wish' : ''}" data-id="${esc(t.id)}" tabindex="0" role="button" aria-label="${esc(t.name)}の詳細">
      ${thumbImg(t, 44)}${body}
      ${favBtn(t, 'fav-mini')}
    </li>`;
}

// 公式サイトのバナー・トピックスにだけ出ていて、商品一覧にないプレバン商品（data/hints.json）
function hintsBox() {
  if (!hints.length) return '';
  return `
    <section class="hints-box">
      <h2 class="news-title">🔎 一覧にないプレバン商品 <small>${hints.length}件</small></h2>
      <p class="help-note">公式おもちゃサイトのバナーやトピックスに出ているのに、商品一覧にはまだ載っていないプレミアムバンダイの商品です。予約は早めに締め切られることがあるので、プレバンのページで確かめてください。</p>
      <ul class="hint-list">${hints
        .map(
          (u) => `
        <li class="hint">
          <a href="https://p-bandai.jp/item/item-${esc(u.pb)}/" target="_blank" rel="noopener">
            ${/^https:\/\//.test(u.image || '') ? `<img src="${esc(u.image)}" alt="" width="120" height="68" loading="lazy" decoding="async">` : ''}
            <span class="hint-body">
              <span class="hint-name">${esc(u.label || `プレバン商品 ${u.pb}`)}</span>
              ${u.text ? `<span class="hint-text">${esc(u.text)}</span>` : ''}
              <span class="hint-meta">${u.firstSeen ? `${esc(fmtDate(u.firstSeen))}に見つけた ・ ` : ''}プレミアムバンダイで見る ↗</span>
            </span>
          </a>
        </li>`
        )
        .join('')}</ul>
    </section>`;
}

// RSS: お知らせを RSS アプリで受け取る（data/feed.xml はスクレイパーが作る）
const FEED_URL = new URL('data/feed.xml', location.href).href;
function rssBox() {
  return `
    <section class="rss-box">
      <h2 class="news-title">📡 RSS で受け取る</h2>
      <p class="help-note">RSS アプリ（Feedly・Inoreader など）にこの URL を登録すると、アプリを開かなくても予約開始・再販・延期などのお知らせが届きます（毎朝 7 時ごろ更新）。</p>
      <div class="rss-row">
        <input class="io-text rss-url" type="text" value="${esc(FEED_URL)}" readonly aria-label="RSS の URL" onclick="this.select()">
        <button type="button" class="sub-btn" data-rss>URL をコピー</button>
      </div>
    </section>`;
}

// お知らせ: 予約開始・再販・価格変更・発売日決定・延期を日付ごとに（ほしいものの分は上にまとめる）
function renderNews() {
  const list = changes.filter((c) => CHANGE[c.kind]);
  els.count.textContent = list.length ? `直近60日 ・ ${list.length}件` : '';
  if (!list.length) {
    return '<p class="empty">まだお知らせはありません。<br>予約開始・再販・価格変更・発売日の決定や延期があると、ここに出ます。</p>';
  }
  const mine = list.filter((c) => wish.has(c.id)).slice(0, 20);
  const byDate = new Map();
  for (const c of list) {
    if (!byDate.has(c.date)) byDate.set(c.date, []);
    byDate.get(c.date).push(c);
  }
  const dayTitle = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}（${weekday(d)}）${d === TODAY ? '<span class="day-today">今日</span>' : ''}`;
  return `
    ${mine.length ? `<section class="news-wish"><h2 class="news-title">♥ ほしいものの変化</h2><ul class="day-list">${mine.map(newsRow).join('')}</ul></section>` : ''}
    <div class="agenda">${[...byDate]
      .map(([d, cs]) => `<section class="news-day"><h2 class="news-title">${dayTitle(d)}</h2><ul class="day-list">${cs.map(newsRow).join('')}</ul></section>`)
      .join('')}</div>`;
}

// 今週・来週の発売（月曜はじまり。絞り込みは反映する。ほしいものを先に）
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);
function soonWeeks() {
  const dow = new Date(`${TODAY}T00:00:00Z`).getUTCDay();
  const mon = addDays(TODAY, -((dow + 6) % 7));
  return { mon, sun: addDays(mon, 6), nextMon: addDays(mon, 7), nextSun: addDays(mon, 13) };
}
function renderSoon(items) {
  const w = soonWeeks();
  const list = items.filter((t) => t.releaseDate && t.releaseDate >= w.mon && t.releaseDate <= w.nextSun);
  if (state.view !== 'list' || showFreshOnly || !list.length) {
    els.soon.hidden = true;
    return;
  }
  const byWish = (a, b) => Number(wish.has(b.id)) - Number(wish.has(a.id)) || a.releaseDate.localeCompare(b.releaseDate);
  const thisWeek = list.filter((t) => t.releaseDate <= w.sun).sort(byWish);
  const nextWeek = list.filter((t) => t.releaseDate > w.sun).sort(byWish);
  const md = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8))}`;
  const item = (t) => {
    const n = daysUntil(t.releaseDate);
    const left = n < 0 ? '発売済み' : n === 0 ? '今日発売' : n === 1 ? 'あした発売' : `あと${n}日`;
    return `
      <article class="dl-item${wish.has(t.id) ? ' is-wish' : ''}${n === 0 ? ' urgent' : ''}" data-id="${esc(t.id)}" tabindex="0" role="button" aria-label="${esc(t.name)}の詳細">
        ${thumbImg(t, 64)}
        <div class="dl-body">
          <p class="dl-left">${md(t.releaseDate)}(${weekday(t.releaseDate)}) ${left}</p>
          <p class="dl-name">${esc(t.name)}</p>
          <p class="dl-meta">${esc(fmtPrice(t.price))}${own.has(t.id) ? ' ・ ✓持ってる' : ''}</p>
        </div>
        ${favBtn(t, 'fav-mini')}
      </article>`;
  };
  const label = (text, n, range) => `<p class="soon-label"><strong>${text}</strong>${n}件<small>${range}</small></p>`;
  const mine = list.filter((t) => wish.has(t.id)).length;
  els.soon.hidden = false;
  els.soon.innerHTML = `
    <h2 class="deadline-title">今週・来週の発売 <small>${list.length}件${mine ? ` ・ ほしいもの ${mine}件` : ''}</small></h2>
    <div class="deadline-row">
      ${thisWeek.length ? label('今週', thisWeek.length, `${md(w.mon)}〜${md(w.sun)}`) + thisWeek.map(item).join('') : ''}
      ${nextWeek.length ? label('来週', nextWeek.length, `${md(w.nextMon)}〜${md(w.nextSun)}`) + nextWeek.map(item).join('') : ''}
    </div>`;
}

// 2) 予約締切が近いプレバン商品（絞り込みは反映する）
function renderDeadline(items) {
  const open = items.filter(isOpenPreorder).sort((a, b) => a.preorderEnd.localeCompare(b.preorderEnd));
  if (state.view !== 'list' || showFreshOnly || !open.length) {
    els.deadline.hidden = true;
    return;
  }
  els.deadline.hidden = false;
  const shown = deadlineAll ? open : open.slice(0, DEADLINE_MAX);
  const rest = open.length - shown.length;
  els.deadline.innerHTML = `
    <h2 class="deadline-title">予約締切が近いプレバン商品 <small>${open.length}件 受付中</small></h2>
    <div class="deadline-row">
      ${shown
        .map((t) => {
          const n = daysUntil(t.preorderEnd);
          const left = n <= 0 ? '今日まで' : `あと${n}日`;
          return `
          <article class="dl-item ${n <= 3 ? 'urgent' : ''}" data-id="${esc(t.id)}" tabindex="0" role="button" aria-label="${esc(t.name)}の詳細">
            ${thumbImg(t, 64)}
            <div class="dl-body">
              <p class="dl-left">${left}</p>
              <p class="dl-name">${esc(t.name)}</p>
              <p class="dl-meta">${esc(fmtDate(t.preorderEnd))}(${weekday(t.preorderEnd)})締切 ・ ${esc(fmtPrice(t.price))}</p>
            </div>
            ${favBtn(t, 'fav-mini')}
          </article>`;
        })
        .join('')}
      ${rest > 0 ? `<button type="button" class="dl-more" data-deadline-all>もっと見る<small>残り${rest}件</small></button>` : ''}
    </div>`;
}

// ---------- 一覧の段階表示 ----------
// ライダー順は作品ごとのグループ、それ以外は見出しなしの 1 グループとして、先頭から BATCH 件ずつ足す。
// 末尾の目印（.feed-more）が見えたら次を足す。折りたたんだ作品は見出しだけ出して飛ばす。
function startFeed(items) {
  feedObserver?.disconnect();
  let groups;
  if (state.sort === 'rider') {
    const map = new Map();
    for (const t of items) {
      const k = riderKey(t);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(t);
    }
    groups = orderedRiderKeys(map.keys()).map((key) => ({ key, items: map.get(key), shown: 0, el: null }));
  } else {
    groups = [{ key: null, items, shown: 0, el: null }];
  }
  feed = { groups, gi: 0 };
  els.list.innerHTML = '<div class="feed-more" aria-hidden="true"></div>';
  const sentinel = els.list.lastElementChild;
  feedObserver = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && appendBatch(), {
    rootMargin: '0px 0px 800px 0px',
  });
  feedObserver.observe(sentinel);
  appendBatch();
}

function groupSection(g, index) {
  const sec = document.createElement('section');
  if (g.key == null) {
    sec.className = 'flat';
    sec.innerHTML = '<div class="grid"></div>';
  } else {
    const info = riderInfo.get(g.key);
    const isClosed = collapsed.has(g.key);
    sec.className = `group${isClosed ? ' collapsed' : ''}`;
    sec.innerHTML = `
      <h2 class="group-title">
        <button type="button" class="group-toggle" data-group="${index}" aria-expanded="${!isClosed}">
          <span class="group-arrow" aria-hidden="true"></span>
          <span class="group-name">${esc(riderLabel(g.key))}</span>
          ${info ? `<span class="group-year">${info.year}年〜</span>` : ''}
          <span class="group-count">${g.items.length}件</span>
        </button>
      </h2>
      <div class="grid"></div>
      <button type="button" class="group-more" data-group-more="${index}" hidden></button>`;
  }
  return sec;
}

// g の続きを最大 n 件描画して、描画した件数を返す
function fillGroup(g, n) {
  const next = g.items.slice(g.shown, g.shown + n);
  if (next.length) g.el.querySelector('.grid').insertAdjacentHTML('beforeend', next.map(cardHtml).join(''));
  g.shown += next.length;
  return next.length;
}

// 先頭から順に描画していく本流から外れた作品（折りたたんでから開いた作品）は「残りを表示」ボタンで足す
function syncGroupMore(g, index) {
  const btn = g.el?.querySelector('.group-more');
  if (!btn) return;
  const rest = g.items.length - g.shown;
  btn.hidden = !(index < feed.gi && rest > 0 && !collapsed.has(g.key));
  btn.textContent = `残り${rest}件を表示`;
}

function appendBatch() {
  if (!feed) return;
  const sentinel = els.list.querySelector('.feed-more');
  let budget = BATCH;
  while (budget > 0 && feed.gi < feed.groups.length) {
    const g = feed.groups[feed.gi];
    if (!g.el) {
      g.el = groupSection(g, feed.gi);
      els.list.insertBefore(g.el, sentinel);
    }
    if (g.key != null && collapsed.has(g.key)) {
      feed.gi++;
      budget--; // 見出しだけでも少しは数える（折りたたみだらけのときに見出しを一度に作りすぎない）
      continue;
    }
    budget -= fillGroup(g, budget);
    if (g.shown >= g.items.length) feed.gi++;
  }
  if (feed.gi >= feed.groups.length) {
    feedObserver?.disconnect();
    sentinel.remove();
    return;
  }
  // 足したあとも目印がまだ画面内なら（大きい画面など）続けて足す
  requestAnimationFrame(() => {
    if (sentinel.isConnected && sentinel.getBoundingClientRect().top < innerHeight + 800) appendBatch();
  });
}

function toggleGroup(index) {
  const g = feed?.groups[index];
  if (!g?.el) return;
  const closing = !collapsed.has(g.key);
  closing ? collapsed.add(g.key) : collapsed.delete(g.key);
  g.el.classList.toggle('collapsed', closing);
  g.el.querySelector('.group-toggle').setAttribute('aria-expanded', String(!closing));
  if (closing && index === feed.gi) {
    // 描画途中の作品を閉じたら、本流は次の作品へ進める
    feed.gi++;
    appendBatch();
  } else if (!closing && index < feed.gi && g.shown === 0) {
    fillGroup(g, BATCH);
  }
  syncGroupMore(g, index);
}

function moreInGroup(index) {
  const g = feed?.groups[index];
  if (!g?.el) return;
  fillGroup(g, BATCH);
  syncGroupMore(g, index);
}

// 集め具合: 持ってる（✓）を付けた商品がある「作品×カテゴリ」ごとに、持ってる数／全部の数。
// 数え方はしぼりこみ（作品・カテゴリ）と同じなので、「足りない物」ボタンで同じ件数の一覧が出る
function collectionStats() {
  const groups = new Map(); // "作品|カテゴリ" -> { rider, cat, total, owned }
  const has = new Map(toys.map((t) => [t.id, hasIt(t.id)]));
  for (const t of toys) {
    if (!has.get(t.id)) continue;
    const key = `${riderKey(t)}|${t.category}`;
    if (!groups.has(key)) groups.set(key, { rider: riderKey(t), cat: t.category, total: 0, owned: 0 });
  }
  for (const g of groups.values()) {
    for (const t of toys) {
      if (!riderKeysOf(t).includes(g.rider) || !catsOf(t).includes(g.cat)) continue;
      g.total++;
      if (has.get(t.id)) g.owned++;
    }
  }
  const order = orderedRiderKeys(new Set([...groups.values()].map((g) => g.rider)));
  const catOrder = CATEGORIES.map(([c]) => c);
  return [...groups.values()].sort(
    (a, b) => order.indexOf(a.rider) - order.indexOf(b.rider) || catOrder.indexOf(a.cat) - catOrder.indexOf(b.cat)
  );
}

function renderCollection() {
  const stats = collectionStats();
  if (!stats.length) return '';
  return `
    <section class="collection">
      <h2 class="news-title">集め具合 <small>持ってる ✓ を付けた作品・カテゴリ（同じ商品の別の売り方・✓ を付けたセットの中身も持ってるに数えます）</small></h2>
      <ul class="col-list">${stats
        .map((g) => {
          const pct = Math.round((g.owned / g.total) * 100);
          const rest = g.total - g.owned;
          const label = `${riderLabel(g.rider).replace(/^仮面ライダー(?!（)/, '')} の ${CAT_LABEL[g.cat] || 'その他'}`;
          return `
          <li class="col-row${rest ? '' : ' col-done'}">
            <div class="col-head">
              <span class="col-name">${esc(label)}</span>
              <span class="col-num"><strong>${g.owned}</strong>/${g.total}（${pct}%）</span>
            </div>
            <div class="col-bar" role="progressbar" aria-label="${esc(label)}の集め具合" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
            <div class="col-actions">${rest ? `<button type="button" class="link-btn col-missing" data-missing="${esc(g.rider)}|${esc(g.cat)}">足りない物 ${rest}件を見る ›</button>` : '<span class="col-complete">コンプリート！</span>'}<button type="button" class="link-btn" data-colcard="${esc(g.rider)}|${esc(g.cat)}">🖼 カードにする</button></div>
          </li>`;
        })
        .join('')}</ul>
    </section>`;
}

// コレクションカード: 作品×カテゴリの全商品を並べ、持ってる物はカラー・ない物はうすく。
// 公式の画像は別のサイトからは画像ファイルに書き出せない（CORS がない）ので、画面をスクショしてもらう形。
// 共有 URL（?col=作品.カテゴリ&have=id,…）で、相手の端末でも同じカードを開ける
let colCardState = null; // { rider, cat, have:Set, shared }
function colItems(rider, cat) {
  return toys
    .filter((t) => riderKeysOf(t).includes(rider) && catsOf(t).includes(cat))
    .sort((a, b) => (sortDate(a) || '9999').localeCompare(sortDate(b) || '9999') || idNum(a) - idNum(b));
}
function openColCard(rider, cat, have = own, shared = false) {
  const list = colItems(rider, cat);
  if (!list.length) return;
  const ids = new Set(list.map((t) => t.id));
  const mine = new Set([...ids].filter((id) => hasIt(id, have)));
  colCardState = { rider, cat, have: mine, shared };
  const pct = Math.round((mine.size / list.length) * 100);
  const title = `${riderLabel(rider)} の ${CAT_LABEL[cat] || 'その他'}`;
  $('#colCardBody').innerHTML = `
    <p class="colcard-kicker">${shared ? '共有されたコレクション' : 'わたしのコレクション'}</p>
    <h2 class="colcard-title">${esc(title)}</h2>
    <p class="colcard-num"><strong>${mine.size}</strong> / ${list.length}<span>${pct}%</span>${mine.size === list.length ? '<em>コンプリート！</em>' : ''}</p>
    <div class="col-bar"><span style="width:${pct}%"></span></div>
    <ul class="colcard-grid">${list
      .map((t) => {
        const on = mine.has(t.id);
        return `<li class="${on ? 'on' : 'off'}" data-id="${esc(t.id)}" title="${esc(t.name)}">${thumbImg(t, 72)}${on ? '<span class="colcard-check">✓</span>' : ''}</li>`;
      })
      .join('')}</ul>
    <p class="colcard-foot">ライダーおもちゃ図鑑 ・ ${esc(fmtDate(TODAY))}</p>`;
  $('#colCardNote').textContent = shared
    ? 'カラーの物が、共有した人の持ってる物です。商品をタップすると詳細が見られます。'
    : 'スクリーンショットを撮ると、画像として保存・SNS に投稿できます。「この画面を共有」で、相手の端末でもこのカードを開ける URL を送れます。';
  $('#colCardShare').hidden = shared;
  const dlg = $('#colCard');
  if (!dlg.open) {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }
  dlg.scrollTop = 0;
}
function colCardUrl() {
  const s = colCardState;
  return `${SITE_URL}?col=${encodeURIComponent(`${s.rider}.${s.cat}`)}&have=${[...s.have].map(encodeURIComponent).join(',')}`;
}
function setupColCard() {
  const dlg = $('#colCard');
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-close-colcard]')) return dlg.close();
    const item = e.target.closest('[data-id]');
    if (item) {
      dlg.close();
      openDetail(item.dataset.id);
    }
  });
  $('#colCardShare').addEventListener('click', async (e) => {
    const url = colCardUrl();
    const text = `${riderLabel(colCardState.rider)} の ${CAT_LABEL[colCardState.cat] || 'その他'} ${colCardState.have.size}/${colItems(colCardState.rider, colCardState.cat).length}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'ライダーおもちゃ図鑑', text, url });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    copyText(url, e.currentTarget);
  });
}
// ?col=作品.カテゴリ&have=id,… で開いたとき
function checkSharedCol(p) {
  const col = p.get('col');
  if (!col) return;
  const [rider, cat] = col.split('.');
  const have = new Set(cleanIds((p.get('have') || '').split(',')));
  if (rider && cat) openColCard(rider, cat, have, true);
}

// 1) ほしいもの: これから発売・予約受付中のものを日付が近い順 → 発売済みは後ろに新しい順
function renderWish(items) {
  return renderPlan() + renderCollection() + renderSpend() + renderWishList(items);
}

// これから払うお金: まだ持ってないほしいものを、発売月（プレバンは発送月）ごとに。月の予算を超える月は赤
const BUDGET_KEY = 'riderToy.budget';
const PLAN_MONTHS = 12;
function loadBudget() {
  const n = Number(storageGet(BUDGET_KEY));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}
function planStats() {
  const ym = TODAY.slice(0, 7);
  const toBuy = toys.filter((t) => wish.has(t.id) && !own.has(t.id));
  const byMonth = new Map();
  const undated = [];
  let past = 0;
  for (const t of toBuy) {
    const m = (t.releaseDate || t.releaseMonth || '').slice(0, 7);
    if (!m) undated.push(t);
    else if (m < ym) past++;
    else {
      if (!byMonth.has(m)) byMonth.set(m, []);
      byMonth.get(m).push(t);
    }
  }
  const sum = (list) => list.reduce((n, t) => n + (t.price || 0), 0);
  const last = [...byMonth.keys()].sort().pop() || ym;
  const months = [];
  for (let m = ym; m <= last && months.length < PLAN_MONTHS; m = shiftMonth(m, 1)) {
    const list = (byMonth.get(m) || []).sort((a, b) => sortDate(a).localeCompare(sortDate(b)));
    months.push({ m, list, total: sum(list) });
  }
  const later = [...byMonth].filter(([m]) => !months.some((x) => x.m === m)).flatMap(([, l]) => l);
  return { months, undated, later, past, sum };
}
function planMonth(m) {
  if (m === TODAY.slice(0, 7)) return '今月';
  return m.slice(0, 4) === TODAY.slice(0, 4) ? `${Number(m.slice(5))}月` : `${m.slice(2, 4)}年${Number(m.slice(5))}月`;
}
function renderPlan() {
  const { months, undated, later, past, sum } = planStats();
  const count = months.reduce((n, x) => n + x.list.length, 0);
  if (!count && !undated.length) return '';
  const budget = loadBudget();
  const yen = (n) => `${n.toLocaleString('ja-JP')}円`;
  const max = Math.max(1, budget || 0, ...months.map((x) => x.total));
  const over = budget ? months.filter((x) => x.total > budget).length : 0;
  const itemLine = (t) =>
    `<li data-id="${esc(t.id)}" tabindex="0" role="button"><span>${esc(t.releaseDate ? `${Number(t.releaseDate.slice(8))}日` : '日未定')}</span>${esc(t.name)}<b>${t.price == null ? '価格未定' : yen(t.price)}</b></li>`;
  return `
    <section class="plan">
      <h2 class="news-title">これから払うお金 <small>まだ持ってないほしいもの ・ 発売月（プレバンは発送月）ごと</small></h2>
      <label class="plan-budget">月の予算
        <input type="number" inputmode="numeric" min="0" step="1000" data-budget value="${budget ?? ''}" placeholder="例 10000">円
        ${over ? `<span class="plan-over">予算オーバー ${over}か月</span>` : ''}
      </label>
      <ul class="plan-list">${months
        .map((x) => {
          const isOver = budget && x.total > budget;
          return `
        <li class="plan-row${isOver ? ' over' : ''}${x.list.length ? '' : ' none'}">
          ${
            x.list.length
              ? `<details><summary>
            <span class="plan-m">${planMonth(x.m)}</span>
            <span class="plan-bar"><span style="width:${Math.round((x.total / max) * 100)}%"></span>${budget ? `<i style="left:${Math.round((budget / max) * 100)}%"></i>` : ''}</span>
            <span class="plan-v">${yen(x.total)}<small>${x.list.length}件</small></span>
          </summary><ul class="plan-items">${x.list.map(itemLine).join('')}</ul></details>`
              : `<div class="plan-empty"><span class="plan-m">${planMonth(x.m)}</span><span class="plan-v">—</span></div>`
          }
        </li>`;
        })
        .join('')}</ul>
      ${later.length ? `<p class="help-note">それより先: ${later.length}件 ${yen(sum(later))}</p>` : ''}
      ${undated.length ? `<details class="plan-undated"><summary>発売時期がまだ決まっていない ${undated.length}件 ${yen(sum(undated))}</summary><ul class="plan-items">${undated.map(itemLine).join('')}</ul></details>` : ''}
      ${past ? `<p class="help-note">発売済みでまだ ✓ がない ${past}件は入れていません。買ったら ✓ を付けてください。</p>` : ''}
    </section>`;
}
function renderWishList(items) {
  if (!wish.size) {
    return `<p class="empty">ほしいものはまだ何も入っていません。<br>カードの ♡ を押すと、ここに集まります。</p>`;
  }
  const mine = items.filter((t) => wish.has(t.id));
  if (!mine.length) return `<p class="empty">しぼりこみ条件に合うほしいものがありません。</p>`;
  const keyDate = (t) => (isOpenPreorder(t) ? t.preorderEnd : sortDate(t));
  const upcoming = mine
    .filter((t) => !isReleased(t) || isOpenPreorder(t) || t.status === '予約受付中')
    .sort((a, b) => (keyDate(a) || '9999').localeCompare(keyDate(b) || '9999'));
  const done = mine.filter((t) => !upcoming.includes(t)).sort(compare('dateDesc'));
  // 予算の目安: 持ってる物（もう買った物）は除く
  const toBuy = mine.filter((t) => !own.has(t.id));
  const total = toBuy.reduce((s, t) => s + (t.price || 0), 0);
  const ym = TODAY.slice(0, 7);
  const thisMonth = toBuy.filter((t) => (t.releaseDate || t.releaseMonth || '').slice(0, 7) === ym);
  const monthTotal = thisMonth.reduce((s, t) => s + (t.price || 0), 0);
  const unknown = toBuy.filter((t) => t.price == null).length;
  const section = (title, list) =>
    list.length
      ? `<section class="group static-group"><h2 class="group-title">${title}<span class="group-count">${list.length}件</span></h2><div class="grid">${list.map(cardHtml).join('')}</div></section>`
      : '';
  const icsCount = mine.reduce((n, t) => n + icsEvents(t).length, 0);
  return `
    <div class="wish-sum">
      <p><span class="sum-label">合計</span><strong>${total.toLocaleString('ja-JP')}円</strong><small>${toBuy.length}件${unknown ? `（うち価格未定 ${unknown}件）` : ''}</small></p>
      <p><span class="sum-label">今月発売分</span><strong>${monthTotal.toLocaleString('ja-JP')}円</strong><small>${thisMonth.length}件</small></p>
      ${mine.length > toBuy.length ? `<p class="sum-note">持ってる ${mine.length - toBuy.length}件は合計に入れていません（税込）</p>` : '<p class="sum-note">税込</p>'}
    </div>
    <div class="wish-tools">
      ${icsCount ? `<button type="button" class="sub-btn" data-ics-wish>📅 発売日・締切をまとめてカレンダーに追加（${icsCount}件）</button>` : ''}
    </div>
    ${section('これから発売・予約受付中', upcoming)}
    ${section('発売済み', done)}`;
}

// 3) カレンダー: その月の発売日・予約開始・予約締切を日付ごとに
const KIND = { release: ['発売', 'k-release'], start: ['予約開始', 'k-start'], end: ['予約締切', 'k-end'] };
const KIND_ORDER = Object.keys(KIND);

function calendarEvents(items, ym) {
  const days = new Map();
  const add = (date, kind, t) => {
    if (!date || date.slice(0, 7) !== ym) return;
    if (!days.has(date)) days.set(date, []);
    days.get(date).push({ kind, t });
  };
  for (const t of items) {
    add(t.releaseDate, 'release', t);
    add(t.preorderStart, 'start', t);
    if (hasDeadline(t)) add(t.preorderEnd, 'end', t);
  }
  return days;
}

function renderCalendar(items) {
  const ym = currentMonth();
  const [y, m] = ym.split('-').map(Number);
  const days = calendarEvents(items, ym);
  const dates = [...days.keys()].sort();
  const count = dates.reduce((s, d) => s + days.get(d).length, 0);
  els.count.textContent = `${y}年${m}月 ・ ${count}件`;
  if (!dates.length) return `<p class="empty">${y}年${m}月の発売・予約の予定はありません。</p>`;
  return `<div class="agenda">${dates
    .map((d) => {
      const evs = days.get(d).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
      const wd = weekday(d);
      const wdClass = wd === '日' ? 'wd-sun' : wd === '土' ? 'wd-sat' : '';
      return `
      <section class="day ${d === TODAY ? 'today' : ''} ${d < TODAY ? 'past' : ''}">
        <h2 class="day-title"><span class="day-num">${Number(d.slice(8))}</span><span class="day-wd ${wdClass}">${wd}</span>${d === TODAY ? '<span class="day-today">今日</span>' : ''}</h2>
        <ul class="day-list">${evs
          .map(
            ({ kind, t }) => `
          <li class="ev" data-id="${esc(t.id)}" tabindex="0" role="button" aria-label="${esc(t.name)}の詳細">
            ${thumbImg(t, 44)}
            <span class="ev-kind ${KIND[kind][1]}">${KIND[kind][0]}</span>
            <span class="ev-name">${esc(t.name)}<small>${esc(riderLabel(riderKey(t), t.riderName))} ・ ${esc(fmtPrice(t.price))}</small></span>
            ${favBtn(t, 'fav-mini')}
          </li>`
          )
          .join('')}</ul>
      </section>`;
    })
    .join('')}</div>`;
}

function render() {
  const items = filtered();
  cardIndex = 0;
  feedObserver?.disconnect();
  feed = null;
  els.wishCount.textContent = wish.size ? String(wish.size) : '';
  renderSoon(items);
  renderDeadline(items);

  if (state.view === 'calendar') {
    els.list.innerHTML = renderCalendar(items);
    return;
  }
  if (state.view === 'wish') {
    els.count.textContent = '';
    els.list.innerHTML = renderWish(items);
    return;
  }
  if (state.view === 'news') {
    els.list.innerHTML = renderNews() + hintsBox() + rssBox();
    return;
  }

  items.sort(compare(state.sort));
  els.count.textContent = `${items.length.toLocaleString()} 件${showFreshOnly ? '（前回からの新着）' : ''}`;
  if (!items.length) {
    els.list.innerHTML = `<p class="empty">条件に合う商品がありません。しぼりこみをゆるめてみてください。</p>`;
    return;
  }
  startFeed(items);
}

function renderControls() {
  els.q.value = state.q;
  els.priceMin.value = state.min;
  els.priceMax.value = state.max;
  els.newOnly.checked = state.newOnly;
  els.sort.value = state.sort;
  els.orderBtn.textContent = state.order === 'desc' ? '新しい作品が上' : '古い作品が上';
  els.orderBtn.hidden = state.sort !== 'rider';
  els.sortBox.hidden = state.view !== 'list';
  els.monthNav.hidden = state.view !== 'calendar';
  els.tabs
    .querySelectorAll('[data-view]')
    .forEach((b) => b.setAttribute('aria-current', String(b.dataset.view === state.view)));
  document.querySelectorAll('.seg[data-key]').forEach((seg) => {
    const v = state[seg.dataset.key];
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  });
  els.riderChips.querySelectorAll('[data-rider]').forEach((b) =>
    b.setAttribute('aria-pressed', String(state.riders.has(b.dataset.rider)))
  );
  els.catChips.querySelectorAll('[data-cat]').forEach((b) =>
    b.setAttribute('aria-pressed', String(state.cats.has(b.dataset.cat)))
  );
  els.eraButtons.querySelectorAll('[data-era]').forEach((b) => {
    const codes = riders.filter((r) => r.era === b.dataset.era).map((r) => r.code);
    b.setAttribute('aria-pressed', String(codes.length > 0 && codes.every((c) => state.riders.has(c))));
  });
}


function buildChips() {
  const counts = new Map();
  for (const t of toys) counts.set(riderKey(t), (counts.get(riderKey(t)) || 0) + 1);
  const keys = orderedRiderKeys([...riderInfo.keys(), ...(counts.has(OTHER_RIDER) ? [OTHER_RIDER] : [])]);
  els.riderChips.innerHTML = keys
    .map((k) => {
      const n = counts.get(k) || 0;
      const label = k === OTHER_RIDER ? 'その他' : riderLabel(k).replace(/^仮面ライダー(?!（)/, '');
      return `<button type="button" class="chip" data-rider="${esc(k)}" ${n ? '' : 'disabled'}>${esc(label)}<small>${n}</small></button>`;
    })
    .join('');

  const catCounts = new Map();
  for (const t of toys) for (const c of catsOf(t)) catCounts.set(c, (catCounts.get(c) || 0) + 1);
  els.catChips.innerHTML = CATEGORIES.map(
    ([c, label]) =>
      `<button type="button" class="chip" data-cat="${c}" ${catCounts.get(c) ? '' : 'disabled'}>${esc(label)}<small>${catCounts.get(c) || 0}</small></button>`
  ).join('');

  els.eraButtons.innerHTML = ERAS.map(([e, label]) => `<button type="button" class="era" data-era="${e}">${label}</button>`).join('');
}

// ---------- 詳細 ----------
// 詳細ファイルの分け方（scraper/build.mjs の detailKey と同じ）
const detailKey = (t) => (t.rider && /^[\w-]+$/.test(t.rider) ? t.rider : '_other');
function loadDetail(key) {
  if (!details.has(key)) {
    const p = fetch(`data/detail/${key}.json`)
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => {
        details.delete(key); // オフラインなどで読めなかったら、次に開いたときにもう一度
        return null;
      });
    details.set(key, p);
  }
  return details.get(key);
}

let openId = null;
function openDetail(id) {
  const base = toys.find((x) => x.id === id);
  if (!base) return;
  openId = id;
  const p = loadDetail(detailKey(base));
  showDetail(base, null);
  p.then((obj) => {
    if (openId === id && els.detail.open) showDetail(base, obj ? obj[id] || {} : undefined);
  });
}

// 関連商品: 同じ作品の同じカテゴリを最大 10 件。変身ベルトなら同じ作品のキーアイテム
// （カプセム・ライドウォッチなど）を先に並べる
const RELATED_MAX = 10;
function relatedItems(t, skip = new Set()) {
  const key = riderKey(t);
  const same = toys.filter((x) => x.id !== t.id && !skip.has(x.id) && riderKey(x) === key).sort(compare('dateDesc'));
  const keyItems = t.category === 'belt' ? same.filter((x) => catsOf(x).includes('linkitem')) : [];
  const sameCat = same.filter((x) => catsOf(x).includes(t.category));
  return [...new Set([...keyItems, ...sameCat])].slice(0, RELATED_MAX);
}
function relRow(list) {
  return `<div class="rel-row">${list
    .map(
      (x) => `
      <button type="button" class="rel-item" data-rel="${esc(x.id)}">
        ${thumbImg(x, 96)}
        ${own.has(x.id) ? '<span class="rel-own" title="持ってる">✓</span>' : ''}
        <span class="rel-name">${esc(x.name)}</span>
        <span class="rel-price">${esc(fmtPrice(x.price))}</span>
      </button>`
    )
    .join('')}</div>`;
}
function relatedHtml(t) {
  const list = relatedItems(t, new Set([...(t.uses || []), ...(t.usedBy || []), ...(t.parts || []), ...(t.alts || []), ...(inSets.get(t.id) || [])]));
  if (!list.length) return '';
  const title = t.category === 'belt' ? '同じ作品のキーアイテム・変身ベルト' : `同じ作品の${CAT_LABEL[t.category] || 'その他'}`;
  return `<h3 class="sub">${esc(title)}</h3>${relRow(list)}`;
}

// 連動: 説明文にベルトの名前が出てくる商品どうし（scraper/build.mjs の buildLinks が作る uses / usedBy）
function linksHtml(t) {
  const pick = (ids) => (Array.isArray(ids) ? ids.map((id) => toys.find((x) => x.id === id)).filter(Boolean) : []);
  const usedBy = pick(t.usedBy).sort(compare('dateDesc'));
  const uses = pick(t.uses);
  if (!usedBy.length && !uses.length) return '';
  const owned = usedBy.filter((x) => own.has(x.id)).length;
  return `
    ${uses.length ? `<h3 class="sub">🔗 対応する変身ベルト</h3>${relRow(uses)}` : ''}
    ${
      usedBy.length
        ? `<h3 class="sub">🔗 このベルトで使えるアイテム <small class="sub-count">${usedBy.length}件${owned ? ` ・ 持ってる ${owned}` : ''}</small></h3>${relRow(usedBy)}`
        : ''
    }
    <p class="help-note links-note">公式の商品説明にベルトの名前が出てくる商品を結んでいます（ほかのベルトでも遊べる物や、載っていない物もあります）。</p>`;
}

// セットの中身・この商品が入っているセット・同じ商品の別の売り方（scraper/build.mjs の buildSets が作る）
function setsHtml(t) {
  const parts = byIds(t.parts);
  const { sets } = buyChoices(t);
  const alts = byIds(t.alts);
  if (!parts.length && !sets.length && !alts.length) return '';
  const owned = parts.filter((x) => own.has(x.id)).length;
  return `
    ${parts.length ? `<h3 class="sub">📦 このセットに入っている物 <small class="sub-count">${parts.length}点${owned ? ` ・ 持ってる ${owned}` : ''}</small></h3>${relRow(parts)}` : ''}
    ${sets.length ? `<h3 class="sub">📦 これが入っているセット</h3>${relRow(sets)}` : ''}
    ${alts.length ? `<h3 class="sub">🔁 同じ商品の別の売り方</h3>${relRow(alts)}` : ''}
    <p class="help-note links-note">商品名とセット内容から自動で結んでいます。✓ を押すと、単品で買ったかどのセットで買ったかを選べます。</p>`;
}

// これまでの動き: スクレイパーが積んだ history（予約開始・再販・価格・発売日）に、
// 今のデータから分かる「図鑑に載った日」「予約開始日」「発売日」を足して、新しい順に
function historyHtml(t) {
  const rows = (Array.isArray(t.history) ? t.history : [])
    .filter((h) => CHANGE[h?.kind] && DATE_RE.test(h.date || ''))
    .map((h) => ({ date: h.date, label: CHANGE[h.kind][0], cls: CHANGE[h.kind][1], text: changeText(h) }));
  const has = (kind, date) => rows.some((r) => r.label === CHANGE[kind][0] && (!date || r.date === date || r.text.includes(fmtDate(date))));
  if (t.preorderStart && t.preorderStart <= TODAY && !has('start', t.preorderStart) && !has('resale', t.preorderStart)) {
    rows.push({ date: t.preorderStart, label: '予約開始', cls: 'c-start', text: '予約受付が始まった日' });
  }
  if (t.releaseDate && t.releaseDate <= TODAY) rows.push({ date: t.releaseDate, label: '発売', cls: 'c-release', text: '発売日' });
  if (t.firstSeen) rows.push({ date: t.firstSeen, label: '登場', cls: 'c-seen', text: 'この図鑑に載った日' });
  if (rows.length < 2 && !t.history?.length) return ''; // 1 行だけなら上の表と同じなので出さない
  rows.sort((a, b) => b.date.localeCompare(a.date));
  const resales = rows.filter((r) => r.cls === 'c-resale').length;
  return `
    <h3 class="sub">📜 これまでの動き${resales ? ` <small class="sub-count">再販 ${resales}回</small>` : ''}</h3>
    <ol class="history">${rows
      .map((r) => `<li><time datetime="${esc(r.date)}">${esc(r.date.replace(/-0?/g, "/"))}</time><span class="ev-kind ${r.cls}">${esc(r.label)}</span><span class="history-text">${esc(r.text)}</span></li>`)
      .join('')}</ol>
    <p class="help-note links-note">再販・価格・発売日の変化は、2026年12月から毎朝の取得で記録しています。</p>`;
}

// more: 詳細ファイルの中身。null は読み込み中、undefined は読めなかった
function showDetail(base, more) {
  const t = { ...base, ...(more || {}) };
  const imgs = t.images?.length ? t.images : [null];
  const rows = [
    ['価格', `${fmtPrice(t.price)}（税込）`],
    ['発売日', t.releaseDate ? fmtDate(t.releaseDate) : t.releaseMonth ? `${fmtMonth(t.releaseMonth)}発送${isReleased(t) ? '' : '予定'}` : '—'],
    ['予約開始', t.preorderStart ? fmtDate(t.preorderStart) : null],
    ['予約締切', t.preorderEnd ? (hasDeadline(t) ? fmtDate(t.preorderEnd) : 'なし（常時受付）') : null],
    ['状態', t.status],
    ['対象年齢', t.age],
    ['販売', t.isPremiumBandai ? 'プレミアムバンダイ' : '一般販売'],
    ['カテゴリ', catsOf(t).map((c) => CAT_LABEL[c] || c).join('・')],
  ].filter(([, v]) => v);

  els.detailBody.innerHTML = `
    <div class="detail-head">
      <p class="detail-rider">${esc(riderLabel(riderKey(t), t.riderName))}</p>
      <div class="detail-actions">
        ${favBtn(t, 'fav-detail')}
        ${ownBtn(t, 'own-detail')}
        <button type="button" class="icon-btn detail-close" data-close aria-label="閉じる">×</button>
      </div>
    </div>
    <h2 class="detail-name">${esc(t.name)}
      ${isNew(t) ? '<span class="badge badge-new">NEW</span>' : ''}
    </h2>
    <div class="gallery">
      <img class="gallery-main" id="galleryMain" src="${esc(imgSrc(imgs[0]))}" alt="${esc(t.name)}">
      ${
        imgs.length > 1
          ? `<div class="gallery-thumbs">${imgs
              .map(
                (u, i) =>
                  `<button type="button" class="gthumb" data-src="${esc(imgSrc(u))}" aria-label="画像${i + 1}" aria-pressed="${i === 0}"><img src="${esc(imgSrc(u).replace(/(akamaihd\.net\/bc\/img\/model\/)(?:xl|b)\//, '$1m/'))}" alt="" width="64" height="64" loading="lazy"></button>`
              )
              .join('')}</div>`
          : ''
      }
    </div>
    <dl class="spec">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${more === null ? '<p class="loading">説明を読み込み中…</p>' : ''}
    ${more === undefined ? '<p class="note">説明を読み込めませんでした（電波のよいところでもう一度開いてください）。</p>' : ''}
    ${t.description ? `<div class="desc">${esc(t.description).replace(/\n/g, '<br>')}</div>` : ''}
    ${
      t.contents?.length
        ? `<h3 class="sub">セット内容</h3><ul class="contents">${t.contents.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
        : ''
    }
    ${t.note ? `<p class="note">${esc(t.note)}</p>` : ''}
    ${more === null ? '' : historyHtml(t)}
    ${t.source === 'manual' ? '<p class="note manual">公式おもちゃサイトには載っていない商品です。ニュース記事などをもとに手で追加しました。</p>' : ''}
    ${buyBoxHtml(t)}
    <div class="detail-buttons">
      <button type="button" class="sub-btn" data-share="${esc(t.id)}">↗ 共有</button>
      ${icsEvents(t).length ? `<button type="button" class="sub-btn" data-ics="${esc(t.id)}">📅 カレンダーに追加</button>` : ''}
    </div>
    ${linksHtml(t)}
    ${setsHtml(t)}
    ${relatedHtml(t)}
    <a class="official" href="${esc(t.url)}" target="_blank" rel="noopener">${t.url.includes('p-bandai.jp') ? 'プレミアムバンダイで見る ↗' : '公式ページで見る ↗'}</a>
  `;
  if (els.detail.open) return; // 説明が届いて描き直したときは、開き直さない・スクロールも戻さない
  if (typeof els.detail.showModal === 'function') els.detail.showModal();
  else els.detail.setAttribute('open', '');
  els.detail.scrollTop = 0;
}
function closeDetail() {
  openId = null;
  if (typeof els.detail.close === 'function') els.detail.close();
  else els.detail.removeAttribute('open');
}

// ---------- カレンダーアプリに登録（.ics） ----------
// サーバーなしで通知を受け取るため、発売日・予約締切を .ics にしてスマホのカレンダーに入れてもらう。
// 予約締切には前日 9:00 に通知（終日の予定の 0:00 から 15 時間前）
const SITE_URL = new URL('./', location.href).href;

function icsText(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
// 1 行 75 バイトまで（それより長い行は折り返して、続きの行の頭に空白を入れる）
function icsFold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (enc.encode(cur + ch).length > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
    }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const icsDate = (iso) => iso.replace(/-/g, '');
const nextDay = (iso) => new Date(Date.parse(iso) + 86400000).toISOString().slice(0, 10);

// これから先（今日を含む）の発売日・予約締切の予定
function icsEvents(t) {
  const url = `${SITE_URL}?item=${encodeURIComponent(t.id)}`;
  const desc = `${fmtPrice(t.price)}（税込）\n${riderLabel(riderKey(t), t.riderName)}\n${url}`;
  const evs = [];
  if (t.releaseDate && t.releaseDate >= TODAY) {
    evs.push({ uid: `${t.id}-release`, date: t.releaseDate, summary: `発売：${t.name}`, desc });
  }
  if (hasDeadline(t) && t.preorderEnd >= TODAY) {
    evs.push({ uid: `${t.id}-deadline`, date: t.preorderEnd, summary: `予約締切：${t.name}`, desc, alarm: true });
  }
  return evs;
}

function buildIcs(items) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//rider-toy//ライダーおもちゃ図鑑//JA', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const t of items) {
    for (const e of icsEvents(t)) {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${e.uid}@rider-toy`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${icsDate(e.date)}`,
        `DTEND;VALUE=DATE:${icsDate(nextDay(e.date))}`,
        `SUMMARY:${icsText(e.summary)}`,
        `DESCRIPTION:${icsText(e.desc)}`,
        `URL:${t.url}`,
        'TRANSP:TRANSPARENT'
      );
      if (e.alarm) {
        lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15H', `DESCRIPTION:${icsText(`明日が予約締切：${t.name}`)}`, 'END:VALARM');
      }
      lines.push('END:VEVENT');
    }
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

function downloadIcs(items, filename) {
  const text = buildIcs(items);
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) {
    // iPhone の Safari は .ics を開くと「カレンダーに追加」の画面になる（ダウンロードだとファイルに保存されるだけ）
    location.href = `data:text/calendar;charset=utf-8,${encodeURIComponent(text)}`;
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- 画像の拡大（全画面ビューア） ----------
// ピンチ・ダブルタップ・ホイールで拡大、拡大中はドラッグで移動、等倍のときは左右スワイプで前後の画像。
// 指の動きは Pointer Events で自前で追う（ページ全体のピンチズームにならないよう touch-action: none）
const viewer = { list: [], index: 0, scale: 1, x: 0, y: 0, pointers: new Map(), gesture: null, lastTap: 0 };
const MAX_ZOOM = 5;

function openViewer(list, index, alt) {
  const dlg = $('#viewer');
  Object.assign(viewer, { list, index });
  $('#viewerImg').alt = alt || '';
  showViewerImage();
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}
function showViewerImage() {
  const many = viewer.list.length > 1;
  // プレバンの画像は拡大用にいちばん大きいサイズ（xl）を使う。読めなければ元のサイズ（エラー時に data-full へ）
  const src = viewer.list[viewer.index];
  const big = src.replace(/(akamaihd\.net\/bc\/img\/model\/)b\//, '$1xl/');
  const img = $('#viewerImg');
  if (big !== src) img.dataset.full = src;
  else delete img.dataset.full;
  img.src = big;
  $('#viewerCount').textContent = many ? `${viewer.index + 1} / ${viewer.list.length}` : '';
  $('#viewerPrev').hidden = $('#viewerNext').hidden = !many;
  setZoom(1, 0, 0);
}
function stepViewer(d) {
  if (viewer.list.length < 2) return;
  viewer.index = (viewer.index + d + viewer.list.length) % viewer.list.length;
  showViewerImage();
}
// 拡大しすぎ・画面の外へ行きすぎないようにしてから反映
function setZoom(scale, x, y) {
  const s = Math.min(MAX_ZOOM, Math.max(1, scale));
  const stage = $('#viewerStage').getBoundingClientRect();
  const limX = ((s - 1) * stage.width) / 2;
  const limY = ((s - 1) * stage.height) / 2;
  viewer.scale = s;
  viewer.x = s === 1 ? 0 : Math.min(limX, Math.max(-limX, x));
  viewer.y = s === 1 ? 0 : Math.min(limY, Math.max(-limY, y));
  $('#viewerImg').style.transform = `translate(${viewer.x}px, ${viewer.y}px) scale(${viewer.scale})`;
  $('#viewer').classList.toggle('zoomed', s > 1);
}
// 画面上の点 (cx, cy) を中心に倍率を変える（その点の下にある絵が動かないように）
function zoomAt(scale, cx, cy) {
  const r = $('#viewerStage').getBoundingClientRect();
  const px = cx - (r.left + r.width / 2);
  const py = cy - (r.top + r.height / 2);
  const k = Math.min(MAX_ZOOM, Math.max(1, scale)) / viewer.scale;
  setZoom(viewer.scale * k, px - (px - viewer.x) * k, py - (py - viewer.y) * k);
}

function setupViewer() {
  const dlg = $('#viewer');
  const stage = $('#viewerStage');
  const pts = viewer.pointers;
  const mid = () => {
    const [a, b] = [...pts.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture?.(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const m = mid();
      viewer.gesture = { type: 'pinch', d: m.d, scale: viewer.scale, mx: m.x, my: m.y, x: viewer.x, y: viewer.y };
    } else if (pts.size === 1) {
      viewer.gesture = { type: 'drag', sx: e.clientX, sy: e.clientY, x: viewer.x, y: viewer.y, moved: false };
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = viewer.gesture;
    if (g?.type === 'pinch' && pts.size === 2) {
      const m = mid();
      // 指の間の距離で倍率、2 本指の中心の移動で位置
      const r = stage.getBoundingClientRect();
      const px = g.mx - (r.left + r.width / 2);
      const py = g.my - (r.top + r.height / 2);
      const s = Math.min(MAX_ZOOM, Math.max(1, (g.scale * m.d) / g.d));
      const k = s / g.scale;
      setZoom(s, px - (px - g.x) * k + (m.x - g.mx), py - (py - g.y) * k + (m.y - g.my));
    } else if (g?.type === 'drag') {
      const dx = e.clientX - g.sx;
      const dy = e.clientY - g.sy;
      if (Math.abs(dx) + Math.abs(dy) > 6) g.moved = true;
      if (viewer.scale > 1) setZoom(viewer.scale, g.x + dx, g.y + dy);
      else $('#viewerImg').style.transform = `translateX(${dx}px)`; // スワイプ中は少しついてくる
    }
  });
  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    const g = viewer.gesture;
    if (g?.type === 'drag' && pts.size === 0) {
      const dx = e.clientX - g.sx;
      if (viewer.scale === 1 && g.moved && Math.abs(dx) > 60) stepViewer(dx < 0 ? 1 : -1);
      else if (viewer.scale === 1) setZoom(1, 0, 0);
      if (!g.moved) {
        // ダブルタップ: 等倍 ↔ 2.5 倍
        const now = Date.now();
        if (now - viewer.lastTap < 300) {
          viewer.scale > 1 ? setZoom(1, 0, 0) : zoomAt(2.5, e.clientX, e.clientY);
          viewer.lastTap = 0;
        } else viewer.lastTap = now;
      }
    }
    // ピンチの途中で 1 本離したら、残った指でドラッグを続ける
    if (pts.size === 1) {
      const [p] = [...pts.values()];
      viewer.gesture = { type: 'drag', sx: p.x, sy: p.y, x: viewer.x, y: viewer.y, moved: true };
    } else if (pts.size === 0) viewer.gesture = null;
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomAt(viewer.scale * (e.deltaY < 0 ? 1.25 : 0.8), e.clientX, e.clientY);
    },
    { passive: false }
  );
  $('#viewerPrev').addEventListener('click', () => stepViewer(-1));
  $('#viewerNext').addEventListener('click', () => stepViewer(1));
  $('#viewerClose').addEventListener('click', () => dlg.close());
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') stepViewer(1);
    if (e.key === 'ArrowLeft') stepViewer(-1);
  });
}

// ---------- 共有 ----------
// スマホの共有メニュー（Web Share API）。使えないブラウザでは URL をコピー。?item=ID を開くとその商品の詳細が開く
async function shareItem(id, btn) {
  const t = toys.find((x) => x.id === id);
  if (!t) return;
  const url = `${SITE_URL}?item=${encodeURIComponent(t.id)}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: t.name, text: `${t.name}（${fmtPrice(t.price)}）`, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // 共有メニューを閉じただけ
    }
  }
  copyText(url, btn);
}

// ---------- イベント ----------
// 絞り込み・並び替え・タブを変えたとき: 先頭に戻って描画し直す
function update() {
  writeQuery();
  renderControls();
  deadlineAll = false;
  render();
  const top = els.tabs.getBoundingClientRect().top;
  if (top < 0) window.scrollBy(0, top - 8);
}

function syncOwn(id) {
  const on = own.has(id);
  const label = on ? '持ってるを外す' : '持ってる';
  document.querySelectorAll(`[data-own="${CSS.escape(id)}"]`).forEach((b) => {
    b.setAttribute('aria-pressed', String(on));
    b.title = label;
    b.setAttribute('aria-label', label);
  });
  if (state.view === 'wish') render();
  checkDeadlineSoon();
  // 詳細を開いていたら「買った記録」欄を出す・消す
  const box = els.detail.open && openId === id ? $('#buyBox') : null;
  if (box) {
    const t = toys.find((x) => x.id === id);
    if (t) box.outerHTML = buyBoxHtml(t);
  }
}

// ♡ を押したとき: 一覧を作り直さず（スクロール位置や読み込んだ分を保ったまま）ボタンだけ切り替える
function syncFav(id) {
  const on = wish.has(id);
  const label = on ? 'ほしいものから外す' : 'ほしいものに追加';
  document.querySelectorAll(`[data-fav="${CSS.escape(id)}"]`).forEach((b) => {
    b.setAttribute('aria-pressed', String(on));
    b.textContent = on ? '♥' : '♡';
    b.title = label;
    b.setAttribute('aria-label', label);
  });
  els.wishCount.textContent = wish.size ? String(wish.size) : '';
  els.soon.querySelectorAll(`[data-id="${CSS.escape(id)}"]`).forEach((e) => e.classList.toggle('is-wish', on));
  if (state.view === 'wish') render();
  if (toys.length) checkDeadlineSoon();
}

function toggleSet(set, v) {
  set.has(v) ? set.delete(v) : set.add(v);
}

function bindEvents() {
  let qTimer;
  els.q.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      state.q = els.q.value;
      update();
    }, 200);
  });
  const onPrice = () => {
    state.min = els.priceMin.value;
    state.max = els.priceMax.value;
    update();
  };
  els.priceMin.addEventListener('change', onPrice);
  els.priceMax.addEventListener('change', onPrice);
  els.newOnly.addEventListener('change', () => {
    state.newOnly = els.newOnly.checked;
    update();
  });
  els.sort.addEventListener('change', () => {
    state.sort = els.sort.value;
    update();
  });
  els.orderBtn.addEventListener('click', () => {
    state.order = state.order === 'desc' ? 'asc' : 'desc';
    update();
  });
  document.querySelectorAll('.seg[data-key]').forEach((seg) =>
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      state[seg.dataset.key] = b.dataset.v;
      update();
    })
  );
  els.riderChips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rider]');
    if (!b) return;
    toggleSet(state.riders, b.dataset.rider);
    update();
  });
  els.catChips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    toggleSet(state.cats, b.dataset.cat);
    update();
  });
  els.eraButtons.addEventListener('click', (e) => {
    const b = e.target.closest('[data-era]');
    if (!b) return;
    const codes = riders.filter((r) => r.era === b.dataset.era).map((r) => r.code);
    const allOn = codes.every((c) => state.riders.has(c));
    codes.forEach((c) => (allOn ? state.riders.delete(c) : state.riders.add(c)));
    update();
  });
  $('#resetBtn').addEventListener('click', () => {
    Object.assign(state, { q: '', riders: new Set(), cats: new Set(), min: '', max: '', rel: '', shop: '', newOnly: false, own: '' });
    showFreshOnly = false;
    update();
  });

  els.filterToggle.addEventListener('click', () => {
    const open = els.filters.classList.toggle('open');
    els.filterToggle.setAttribute('aria-expanded', String(open));
  });

  // カード・締切リスト・カレンダーの行: ♡ ならほしいもの切り替え、それ以外は詳細を開く
  const onItemClick = (e) => {
    const ownB = e.target.closest('[data-own]');
    if (ownB) {
      e.stopPropagation();
      tapOwn(ownB.dataset.own);
      return;
    }
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      e.stopPropagation();
      toggleWish(fav.dataset.fav);
      syncFav(fav.dataset.fav);
      return;
    }
    const tg = e.target.closest('[data-group]');
    if (tg) return toggleGroup(Number(tg.dataset.group));
    const more = e.target.closest('[data-group-more]');
    if (more) return moreInGroup(Number(more.dataset.groupMore));
    const rss = e.target.closest('[data-rss]');
    if (rss) return copyText(FEED_URL, rss);
    const cc = e.target.closest('[data-colcard]');
    if (cc) {
      const [rider, cat] = cc.dataset.colcard.split('|');
      openColCard(rider, cat);
      return;
    }
    const missing = e.target.closest('[data-missing]');
    if (missing) {
      const [rider, cat] = missing.dataset.missing.split('|');
      Object.assign(state, { q: '', riders: new Set([rider]), cats: new Set([cat]), min: '', max: '', rel: '', shop: '', newOnly: false, own: 'no', sort: 'dateDesc', view: 'list' });
      showFreshOnly = false;
      update();
      return;
    }
    if (e.target.closest('[data-ics-wish]')) {
      downloadIcs(filtered().filter((t) => wish.has(t.id)), 'rider-toy-wish.ics');
      return;
    }
    if (e.target.closest('[data-deadline-all]')) {
      deadlineAll = true;
      renderDeadline(filtered());
      return;
    }
    const item = e.target.closest('[data-id]');
    if (item) openDetail(item.dataset.id);
  };
  const onItemKey = (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-id]')) {
      e.preventDefault();
      openDetail(e.target.dataset.id);
    }
  };
  for (const box of [els.list, els.soon, els.deadline]) {
    box.addEventListener('click', onItemClick);
    box.addEventListener('keydown', onItemKey);
  }
  // 月の予算（これから払うお金）
  els.list.addEventListener('change', (e) => {
    if (!e.target.matches('[data-budget]')) return;
    const n = Math.round(Number(e.target.value));
    storageSet(BUDGET_KEY, Number.isFinite(n) && n > 0 ? String(n) : '');
    render();
  });

  els.tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (!b) return;
    state.view = b.dataset.view;
    showFreshOnly = false;
    update();
  });
  els.monthNav.addEventListener('click', (e) => {
    const b = e.target.closest('[data-month]');
    if (!b) return;
    const d = Number(b.dataset.month);
    state.month = d === 0 ? '' : shiftMonth(currentMonth(), d);
    if (state.month === TODAY.slice(0, 7)) state.month = '';
    update();
  });
  // 画像が読めないときはプレースホルダー（error はバブリングしないのでキャプチャで拾う）
  document.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement)) return;
      // 小さい画像がなければ元の画像、それもだめならプレースホルダー
      if (img.dataset.full) {
        img.src = img.dataset.full;
        delete img.dataset.full;
      } else if (img.src !== PLACEHOLDER) img.src = PLACEHOLDER;
    },
    true
  );

  // 買った記録の入力（変えたらすぐ保存）
  els.detail.addEventListener('change', (e) => {
    const el = e.target;
    const id = el.dataset.buyPrice || el.dataset.buyDate;
    if (!id || !own.has(id)) return;
    const cur = buys.get(id) || { price: null, date: '' };
    buys.set(id, cleanBuy(el.dataset.buyPrice ? { ...cur, price: el.value } : { ...cur, date: el.value }));
    saveBuys();
    if (state.view === 'wish') render();
  });
  els.detail.addEventListener('click', (e) => {
    if (e.target === els.detail || e.target.closest('[data-close]')) closeDetail();
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      toggleWish(fav.dataset.fav);
      syncFav(fav.dataset.fav);
    }
    const ownB = e.target.closest('[data-own]');
    if (ownB) tapOwn(ownB.dataset.own);
    const rel = e.target.closest('[data-rel]');
    if (rel) {
      openDetail(rel.dataset.rel);
      els.detail.scrollTop = 0;
      return;
    }
    const share = e.target.closest('[data-share]');
    if (share) shareItem(share.dataset.share, share);
    const ics = e.target.closest('[data-ics]');
    if (ics) {
      const t = toys.find((x) => x.id === ics.dataset.ics);
      if (t) downloadIcs([t], `rider-toy-${t.id}.ics`);
    }
    const th = e.target.closest('.gthumb');
    if (th) {
      $('#galleryMain').src = th.dataset.src;
      els.detail.querySelectorAll('.gthumb').forEach((b) => b.setAttribute('aria-pressed', String(b === th)));
    }
    // 大きい画像をタップしたら全画面で見る
    if (e.target.id === 'galleryMain') {
      const srcs = [...els.detail.querySelectorAll('.gthumb')].map((b) => b.dataset.src);
      const list = srcs.length ? srcs : [e.target.getAttribute('src')];
      openViewer(list, Math.max(0, list.indexOf(e.target.getAttribute('src'))), e.target.alt);
    }
  });

  $('#noticeClose').addEventListener('click', () => (els.notice.hidden = true));
  $('#backupNoticeClose').addEventListener('click', () => ($('#backupNotice').hidden = true));
  $('#backupNoticeShow').addEventListener('click', () => {
    $('#backupNotice').hidden = true;
    openSettings();
  });
  $('#wishNoticeClose').addEventListener('click', () => ($('#wishNotice').hidden = true));
  $('#wishNoticeShow').addEventListener('click', () => {
    $('#wishNotice').hidden = true;
    state.view = 'news';
    showFreshOnly = false;
    update();
  });
  $('#noticeShow').addEventListener('click', () => {
    showFreshOnly = true;
    state.view = 'list';
    els.notice.hidden = true;
    update();
    els.list.scrollIntoView({ behavior: 'smooth' });
  });
}

// ---------- 前回から増えた商品 ----------
function checkFresh() {
  const raw = storageGet(SEEN_KEY);
  const ids = toys.map((t) => t.id);
  if (raw) {
    let seen;
    try {
      seen = new Set(JSON.parse(raw));
    } catch {
      seen = null;
    }
    if (seen) {
      freshIds = new Set(ids.filter((id) => !seen.has(id)));
      if (freshIds.size) {
        els.noticeText.textContent = `前回から新しく増えた商品 ${freshIds.size}件`;
        els.notice.hidden = false;
      }
    }
  }
  storageSet(SEEN_KEY, JSON.stringify(ids));
}

// ---------- 引き継ぎ（書き出し・読み込み・共有 URL） ----------
// ほしいもの・持ってるは端末のブラウザ内（localStorage）にしかないので、機種変更などのときは
// 設定画面の文字列をコピーして新しい端末で読み込む。共有 URL（?wish=id,id,…）でも渡せる
const ID_RE = /^[\w-]{1,32}$/;
const cleanIds = (arr) => [...new Set((arr || []).map(String).filter((id) => ID_RE.test(id)))];

function exportText() {
  const budget = loadBudget();
  return JSON.stringify({ app: 'rider-toy', v: 3, wish: [...wish], own: [...own], buys: Object.fromEntries(buys), ...(ownVia.size ? { ownVia: Object.fromEntries(ownVia) } : {}), ...(budget ? { budget } : {}) });
}
function wishShareUrl() {
  return `${SITE_URL}?wish=${[...wish].map(encodeURIComponent).join(',')}`;
}
// 書き出した文字列・共有 URL・カンマ区切りの ID のどれでも読める
function parseImport(text) {
  const t = text.trim();
  if (!t) return null;
  try {
    const o = JSON.parse(t);
    if (o && typeof o === 'object' && (Array.isArray(o.wish) || Array.isArray(o.own))) {
      const b = o.buys && typeof o.buys === 'object' ? o.buys : {};
      const ownIds = cleanIds(o.own);
      const budget = Number.isFinite(Number(o.budget)) && Number(o.budget) > 0 ? Math.round(Number(o.budget)) : null;
      const via = o.ownVia && typeof o.ownVia === 'object' ? o.ownVia : {};
      return {
        wish: cleanIds(o.wish), own: ownIds, budget,
        buys: Object.fromEntries(ownIds.filter((id) => b[id]).map((id) => [id, cleanBuy(b[id])])),
        ownVia: Object.fromEntries(ownIds.filter((id) => ID_RE.test(String(via[id] || ''))).map((id) => [id, String(via[id])])),
      };
    }
  } catch {}
  const m = /[?&]wish=([^&#\s]*)/.exec(t);
  const list = (m ? decodeURIComponent(m[1]) : t).split(/[\s,]+/);
  const known = new Set(toys.map((x) => x.id));
  const ids = cleanIds(list).filter((id) => known.has(id)); // ただの文字を ID と取り違えないように
  return ids.length ? { wish: ids, own: [] } : null;
}
// 今ある分に足す（消さない）。足した件数を返す
function mergeLists(data) {
  const before = wish.size + own.size;
  data.wish.forEach((id) => wish.add(id));
  data.own.forEach((id) => own.add(id));
  // 買った記録は、こちらにまだない分だけ足す（今ある記録は上書きしない）
  for (const [id, b] of Object.entries(data.buys || {})) if (!buys.has(id)) buys.set(id, b);
  for (const [id, s] of Object.entries(data.ownVia || {})) if (!ownVia.has(id)) ownVia.set(id, s);
  saveOwnVia();
  if (data.budget && !loadBudget()) storageSet(BUDGET_KEY, String(data.budget));
  storageSet(WISH_KEY, JSON.stringify([...wish]));
  storageSet(OWN_KEY, JSON.stringify([...own]));
  saveBuys();
  return wish.size + own.size - before;
}

async function copyText(text, btn) {
  const done = (msg) => {
    const old = btn.textContent;
    btn.textContent = msg;
    setTimeout(() => (btn.textContent = old), 1800);
  };
  try {
    await navigator.clipboard.writeText(text);
    done('コピーしました');
  } catch {
    done('コピーできませんでした（長押しで選んでコピーしてください）');
  }
}

// ---------- 画面の色（自動・明るい・暗い） ----------
// 自動は data-theme なし（CSS の prefers-color-scheme に任せる）。index.html の head でも同じものを先に当てている
const THEME_KEY = 'riderToy.theme';
function currentTheme() {
  const v = storageGet(THEME_KEY);
  return v === 'light' || v === 'dark' ? v : 'auto';
}
function applyTheme(v) {
  if (v === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = v;
  const dark = v === 'dark' || (v === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b0a09' : '#1d1b19');
  document.querySelectorAll('[data-theme-v]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeV === v)));
}
function setupTheme() {
  applyTheme(currentTheme());
  $('#themeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme-v]');
    if (!b) return;
    storageSet(THEME_KEY, b.dataset.themeV === 'auto' ? '' : b.dataset.themeV);
    applyTheme(b.dataset.themeV);
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme(currentTheme()));
}

// ---------- 書き出しの思い出させ ----------
// 最後に書き出してから BACKUP_DAYS 日たったら、開いたときに 1 回だけお知らせ（出したら次も BACKUP_DAYS 日あける）
const BACKUP_KEY = 'riderToy.lastBackup';
const BACKUP_NAG_KEY = 'riderToy.backupNag';
const BACKUP_DAYS = 30;
const BACKUP_MIN = 5; // ほしいもの＋持ってるがこれより少ないうちは出さない
function markBackup() {
  storageSet(BACKUP_KEY, TODAY);
  showLastBackup();
  $('#backupNotice').hidden = true;
}
function showLastBackup() {
  const d = storageGet(BACKUP_KEY);
  $('#lastBackup').textContent = DATE_RE.test(d || '') ? `最後に書き出した日: ${fmtDate(d)}` : 'まだ書き出していません。';
}
function checkBackup() {
  if (wish.size + own.size < BACKUP_MIN) return;
  const last = storageGet(BACKUP_KEY);
  const nag = storageGet(BACKUP_NAG_KEY);
  const old = (d) => !DATE_RE.test(d || '') || -daysUntil(d) >= BACKUP_DAYS;
  if (!old(last) || !old(nag)) return;
  storageSet(BACKUP_NAG_KEY, TODAY);
  $('#backupNoticeText').textContent = DATE_RE.test(last || '')
    ? `最後の書き出しから ${-daysUntil(last)}日たちました。ほしいもの・持ってるを書き出しておきませんか？`
    : `ほしいもの・持ってる（${wish.size + own.size}件）は、この端末だけに保存されています。書き出しておくと安心です。`;
  $('#backupNotice').hidden = false;
}

function openSettings() {
  const dlg = $('#settings');
  $('#exportText').value = exportText();
  $('#exportCount').textContent = `ほしいもの ${wish.size}件・持ってる ${own.size}件`;
  $('#importText').value = '';
  $('#importMsg').textContent = '';
  $('#shareWishBtn').disabled = !wish.size;
  showLastBackup();
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}

function setupSettings() {
  const dlg = $('#settings');
  $('#settingsBtn').addEventListener('click', openSettings);
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-close-settings]')) dlg.close();
  });
  $('#copyExport').addEventListener('click', (e) => {
    copyText($('#exportText').value, e.currentTarget);
    markBackup();
  });
  $('#saveExport').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(JSON.parse(exportText()), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `rider-toy-backup-${TODAY.replace(/-/g, '')}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    markBackup();
  });
  $('#importFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2_000_000) {
      $('#importMsg').textContent = 'ファイルが大きすぎます。書き出したファイルを選んでください。';
      return;
    }
    $('#importText').value = await file.text();
    $('#importBtn').click();
  });
  $('#shareWishBtn').addEventListener('click', (e) => copyText(wishShareUrl(), e.currentTarget));
  $('#importBtn').addEventListener('click', () => {
    const data = parseImport($('#importText').value);
    const msg = $('#importMsg');
    if (!data) {
      msg.textContent = '読み込めませんでした。書き出した文字列をそのまま貼り付けてください。';
      return;
    }
    const added = mergeLists(data);
    msg.textContent = `読み込みました（新しく ${added}件。もとからあった分はそのまま）`;
    $('#exportText').value = exportText();
    $('#exportCount').textContent = `ほしいもの ${wish.size}件・持ってる ${own.size}件`;
    render();
  });
}

// 共有 URL（?wish=…）で開いたとき: いきなり足さず、上部で確かめてから足す
function checkSharedWish(param) {
  if (!param) return;
  const known = new Set(toys.map((t) => t.id));
  const ids = cleanIds(param.split(',')).filter((id) => known.has(id));
  const fresh = ids.filter((id) => !wish.has(id));
  if (!ids.length) return;
  const bar = $('#shareNotice');
  $('#shareNoticeText').textContent = fresh.length
    ? `共有されたほしいもの ${ids.length}件（うち新しく ${fresh.length}件）を、あなたのほしいものに追加しますか？`
    : `共有されたほしいもの ${ids.length}件は、すべてあなたのほしいものに入っています。`;
  $('#shareNoticeAdd').hidden = !fresh.length;
  bar.hidden = false;
  $('#shareNoticeAdd').onclick = () => {
    mergeLists({ wish: fresh, own: [] });
    bar.hidden = true;
    state.view = 'wish';
    update();
  };
  $('#shareNoticeClose').onclick = () => (bar.hidden = true);
}

// ---------- ほしいものの変化 ----------
// 前に開いたとき以降の変化のうち、ほしいものの分があれば上部に出す（いちばん上・ほかのお知らせより優先）
// ほしいもの（まだ持ってない物）の予約締切が DEADLINE_SOON 日以内なら、いちばん上に出す。
// × で閉じたらその日はもう出さない
const DEADLINE_SOON = 3;
const DEADLINE_DISMISS_KEY = 'riderToy.deadlineDismissed';
function soonDeadlines() {
  return toys
    .filter((t) => wish.has(t.id) && !own.has(t.id) && isOpenPreorder(t) && daysUntil(t.preorderEnd) <= DEADLINE_SOON)
    .sort((a, b) => a.preorderEnd.localeCompare(b.preorderEnd));
}
function checkDeadlineSoon() {
  const bar = $('#deadlineNotice');
  const list = soonDeadlines();
  if (!list.length || storageGet(DEADLINE_DISMISS_KEY) === TODAY) {
    bar.hidden = true;
    return;
  }
  const t = list[0];
  const n = daysUntil(t.preorderEnd);
  $('#deadlineNoticeText').textContent = `予約締切が近いほしいもの：${t.name}（${n <= 0 ? '今日まで' : `あと${n}日`}）${list.length > 1 ? ` ほか${list.length - 1}件` : ''}`;
  bar.hidden = false;
  $('#deadlineNoticeShow').onclick = () => {
    bar.hidden = true;
    if (list.length === 1) return openDetail(t.id);
    state.view = 'wish';
    showFreshOnly = false;
    update();
  };
  $('#deadlineNoticeClose').onclick = () => {
    bar.hidden = true;
    storageSet(DEADLINE_DISMISS_KEY, TODAY);
  };
}

function checkWishChanges() {
  const seen = storageGet(CHANGES_SEEN_KEY);
  const latest = changes[0]?.date;
  if (!latest) return;
  if (seen) {
    const mine = changes.filter((c) => c.date > seen && wish.has(c.id) && CHANGE[c.kind]);
    if (mine.length) {
      const c = mine[0];
      const t = toys.find((x) => x.id === c.id);
      $('#wishNoticeText').textContent = `ほしいものに変化：${t?.name ?? c.name} ${CHANGE[c.kind][0]}${mine.length > 1 ? ` ほか${mine.length - 1}件` : ''}`;
      $('#wishNotice').hidden = false;
    }
  }
  storageSet(CHANGES_SEEN_KEY, latest);
}

// ---------- アプリ化（PWA） ----------
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}
function setupApp() {
  setupTheme();
  const btn = $('#installBtn');
  const help = $('#installHelp');
  const badge = $('#offlineBadge');

  // オフライン表示
  const syncOnline = () => (badge.hidden = navigator.onLine);
  window.addEventListener('online', syncOnline);
  window.addEventListener('offline', syncOnline);
  syncOnline();

  // オフラインでも見られるようにする（file:// や非対応ブラウザでは何もしない）
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // 裏で取った最新データが前回と違ったら知らせが来る。データの読み込みより先に届くこともあるので最初に登録する
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data?.type === 'data-updated') $('#updateBar').hidden = false;
    });
    navigator.serviceWorker.startMessages?.();
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('サービスワーカー登録失敗', err));
  }

  if (isStandalone()) return; // すでにアプリとして開いている

  // Android・PC の Chrome / Edge: ブラウザの「インストール」をボタンから出す
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    btn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    btn.hidden = true;
    deferred = null;
  });

  // iPhone・iPad の Safari にはインストールの仕組みがないので、手順を案内する
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) btn.hidden = false;

  btn.addEventListener('click', async () => {
    if (deferred) {
      deferred.prompt();
      await deferred.userChoice.catch(() => null);
      deferred = null;
      btn.hidden = true;
    } else if (typeof help.showModal === 'function') {
      help.showModal();
    }
  });
  help.addEventListener('click', (e) => {
    if (e.target === help || e.target.closest('[data-close-help]')) help.close();
  });
}

// ---------- データの読み込み ----------
// サービスワーカーがキャッシュをすぐ返すので、2 回目以降はすぐ表示される。
// fresh: 「新しい情報があります」バーを押したとき。キャッシュではなくネットの最新を取る
async function loadData(fresh = false) {
  const q = fresh ? '?fresh=1' : '';
  const [toysRes, metaRes, changesRes, hintsRes] = await Promise.all([
    fetch(`data/list.json${q}`),
    fetch(`data/meta.json${q}`).catch(() => null),
    fetch(`data/changes.json${q}`).catch(() => null),
    fetch(`data/hints.json${q}`).catch(() => null),
  ]);
  try {
    changes = changesRes && changesRes.ok ? await changesRes.json() : [];
  } catch {
    changes = [];
  }
  try {
    const h = hintsRes && hintsRes.ok ? await hintsRes.json() : null;
    hints = Array.isArray(h?.unknown) ? h.unknown.filter((u) => /^\d{10}$/.test(u?.pb || '')) : [];
  } catch {
    hints = [];
  }
  const since = new Date(Date.parse(TODAY) - BADGE_DAYS * 86400000).toISOString().slice(0, 10);
  latestChange = new Map();
  for (const c of changes) if (c.date > since && CHANGE[c.kind] && !latestChange.has(c.id)) latestChange.set(c.id, c);
  if (!toysRes.ok) throw new Error('データを読み込めませんでした');
  toys = await toysRes.json();
  buildSetIndex();
  const meta = metaRes && metaRes.ok ? await metaRes.json() : null;
  if (meta?.lastUpdated) {
    const d = new Date(meta.lastUpdated);
    els.updated.textContent = `最終更新 ${d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} ・ 全${toys.length.toLocaleString()}件`;
  } else {
    els.updated.textContent = `全${toys.length.toLocaleString()}件`;
  }
  // 説明文などは次に開いたときに読み直す
  details.clear();
  hayCache.clear();
  searchText = null;
  searchLoading = null;
}

// サービスワーカーが裏で取った最新データが前回と違ったら、バーを出す。押したら差し替える
function setupUpdateBar() {
  const bar = $('#updateBar');
  $('#updateBtn').addEventListener('click', async () => {
    bar.hidden = true;
    try {
      await loadData(true);
      buildChips();
      checkFresh();
      checkWishChanges();
      checkDeadlineSoon();
      renderControls();
      render();
    } catch (err) {
      console.error(err);
      bar.hidden = false;
    }
  });
}

// ---------- 起動 ----------
async function main() {
  try {
    const [ridersRes] = await Promise.all([fetch('riders.json'), loadData()]);
    if (!ridersRes.ok) throw new Error('データを読み込めませんでした');
    riders = await ridersRes.json();
    riders.forEach((r, i) => {
      riderIndex.set(r.code, i);
      riderInfo.set(r.code, r);
    });

    setupUpdateBar();
    setupSettings();
    setupViewer();
    setupColCard();
    const sharedWish = new URLSearchParams(location.search).get('wish');
    const sharedItem = new URLSearchParams(location.search).get('item');
    const startParams = new URLSearchParams(location.search); // ?col= は update() で URL から消えるので先に取っておく
    els.list.closest('.results').classList.remove('is-loading');
    readQuery();
    loadWish();
    loadOwn();
    loadBuys();
    loadOwnVia();
    buildChips();
    bindEvents();
    checkFresh();
    checkWishChanges();
    checkDeadlineSoon();
    checkBackup();
    update(); // ?wish= は URL から消える（状態として持たない）
    checkSharedWish(sharedWish);
    checkSharedCol(startParams);
    if (sharedItem) openDetail(sharedItem); // 共有 URL（?item=ID）で開いたら、その商品の詳細を開く
  } catch (err) {
    console.error(err);
    els.updated.textContent = '';
    els.list.closest('.results').classList.remove('is-loading');
    els.list.innerHTML = `<p class="empty">データを読み込めませんでした。時間をおいて再読み込みしてください。</p>`;
  }
}

setupApp();
main();
