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
};

let toys = [];
let riders = [];
let riderIndex = new Map(); // code -> 放送順の番号
let riderInfo = new Map(); // code -> riders.json の要素
let freshIds = new Set(); // 前回から増えた商品
let showFreshOnly = false;

const state = {
  q: '',
  riders: new Set(),
  cats: new Set(),
  min: '',
  max: '',
  rel: '',
  shop: '',
  newOnly: false,
  sort: 'rider',
  order: 'desc', // desc: 新しい作品が上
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
function isNew(t) {
  return !!t.firstSeen && t.firstSeen > NEW_SINCE;
}
function isReleased(t) {
  if (t.releaseDate) return t.releaseDate <= TODAY;
  if (t.status === '予約受付中') return false;
  if (t.preorderEnd) return t.preorderEnd < TODAY;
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
  state.sort = [...els.sort.options].some((o) => o.value === p.get('sort')) ? p.get('sort') : 'rider';
  state.order = p.get('order') === 'asc' ? 'asc' : 'desc';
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
  if (state.sort !== 'rider') p.set('sort', state.sort);
  if (state.order !== 'desc') p.set('order', state.order);
  const qs = p.toString();
  history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
}

// ---------- 絞り込み・並び替え ----------
function filtered() {
  const words = state.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const min = state.min === '' ? null : Number(state.min);
  const max = state.max === '' ? null : Number(state.max);
  return toys.filter((t) => {
    if (showFreshOnly && !freshIds.has(t.id)) return false;
    if (state.riders.size) {
      const codes = t.riders?.length ? t.riders.filter((c) => riderInfo.has(c)) : [];
      const keys = codes.length ? codes : [OTHER_RIDER];
      if (!keys.some((c) => state.riders.has(c))) return false;
    }
    if (state.cats.size && !(t.categories || [t.category]).some((c) => state.cats.has(c))) return false;
    if (min != null && (t.price == null || t.price < min)) return false;
    if (max != null && (t.price == null || t.price > max)) return false;
    if (state.rel === 'pre' && isReleased(t)) return false;
    if (state.rel === 'out' && !isReleased(t)) return false;
    if (state.shop === 'pb' && !t.isPremiumBandai) return false;
    if (state.shop === 'general' && t.isPremiumBandai) return false;
    if (state.newOnly && !isNew(t)) return false;
    if (words.length) {
      const hay = `${t.name} ${t.description || ''} ${(t.contents || []).join(' ')}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

// 発売日がない商品（プレバン）は予約開始日で代用
const sortDate = (t) => t.releaseDate || t.preorderStart || '';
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

// ---------- 描画 ----------
function cardHtml(t) {
  const cat = CAT_LABEL[t.category] || 'その他';
  const date = t.releaseDate
    ? `発売日 ${fmtDate(t.releaseDate)}`
    : t.preorderStart
      ? `予約開始 ${fmtDate(t.preorderStart)}`
      : '発売日未定';
  return `
    <button type="button" class="card" data-id="${esc(t.id)}">
      <div class="thumb">
        <img src="${esc(imgSrc(t.images?.[0]))}" alt="" loading="lazy" decoding="async">
        <div class="badges">
          ${isNew(t) ? '<span class="badge badge-new">NEW</span>' : ''}
          ${t.isPremiumBandai ? '<span class="badge badge-pb">プレバン</span>' : ''}
        </div>
      </div>
      <div class="card-body">
        <p class="card-name">${esc(t.name)}</p>
        <p class="card-rider">${esc(riderLabel(riderKey(t), t.riderName))}</p>
        <p class="card-price">${esc(fmtPrice(t.price))}</p>
        <p class="card-date">${esc(date)}${t.status ? ` <span class="status">${esc(t.status)}</span>` : ''}</p>
        <span class="tag tag-${esc(t.category)}">${esc(cat)}</span>
      </div>
    </button>`;
}

function render() {
  const items = filtered().sort(compare(state.sort));
  els.count.textContent = `${items.length.toLocaleString()} 件${showFreshOnly ? '（前回からの新着）' : ''}`;

  if (!items.length) {
    els.list.innerHTML = `<p class="empty">条件に合う商品がありません。しぼりこみをゆるめてみてください。</p>`;
    return;
  }

  if (state.sort === 'rider') {
    const groups = new Map();
    for (const t of items) {
      const k = riderKey(t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    els.list.innerHTML = orderedRiderKeys(groups.keys())
      .map((k) => {
        const list = groups.get(k);
        const info = riderInfo.get(k);
        return `
        <section class="group">
          <h2 class="group-title">
            ${esc(riderLabel(k))}
            ${info ? `<span class="group-year">${info.year}年〜</span>` : ''}
            <span class="group-count">${list.length}件</span>
          </h2>
          <div class="grid">${list.map(cardHtml).join('')}</div>
        </section>`;
      })
      .join('');
  } else {
    els.list.innerHTML = `<div class="grid">${items.map(cardHtml).join('')}</div>`;
  }
}

function renderControls() {
  els.q.value = state.q;
  els.priceMin.value = state.min;
  els.priceMax.value = state.max;
  els.newOnly.checked = state.newOnly;
  els.sort.value = state.sort;
  els.orderBtn.textContent = state.order === 'desc' ? '新しい作品が上' : '古い作品が上';
  els.orderBtn.hidden = state.sort !== 'rider';
  document.querySelectorAll('.seg').forEach((seg) => {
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
  for (const t of toys) for (const c of t.categories || [t.category]) catCounts.set(c, (catCounts.get(c) || 0) + 1);
  els.catChips.innerHTML = CATEGORIES.map(
    ([c, label]) =>
      `<button type="button" class="chip" data-cat="${c}" ${catCounts.get(c) ? '' : 'disabled'}>${esc(label)}<small>${catCounts.get(c) || 0}</small></button>`
  ).join('');

  els.eraButtons.innerHTML = ERAS.map(([e, label]) => `<button type="button" class="era" data-era="${e}">${label}</button>`).join('');
}

// ---------- 詳細 ----------
function openDetail(id) {
  const t = toys.find((x) => x.id === id);
  if (!t) return;
  const imgs = t.images?.length ? t.images : [null];
  const rows = [
    ['価格', `${fmtPrice(t.price)}（税込）`],
    ['発売日', t.releaseDate ? fmtDate(t.releaseDate) : '—'],
    ['予約開始', t.preorderStart ? fmtDate(t.preorderStart) : null],
    ['予約終了', t.preorderEnd ? fmtDate(t.preorderEnd) : null],
    ['状態', t.status],
    ['対象年齢', t.age],
    ['販売', t.isPremiumBandai ? 'プレミアムバンダイ' : '一般販売'],
    ['カテゴリ', (t.categories || [t.category]).map((c) => CAT_LABEL[c] || c).join('・')],
  ].filter(([, v]) => v);

  els.detailBody.innerHTML = `
    <div class="detail-head">
      <p class="detail-rider">${esc(riderLabel(riderKey(t), t.riderName))}</p>
      <button type="button" class="icon-btn detail-close" data-close aria-label="閉じる">×</button>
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
                  `<button type="button" class="gthumb" data-src="${esc(imgSrc(u))}" aria-label="画像${i + 1}" aria-pressed="${i === 0}"><img src="${esc(imgSrc(u))}" alt="" loading="lazy"></button>`
              )
              .join('')}</div>`
          : ''
      }
    </div>
    <dl class="spec">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${t.description ? `<div class="desc">${esc(t.description).replace(/\n/g, '<br>')}</div>` : ''}
    ${
      t.contents?.length
        ? `<h3 class="sub">セット内容</h3><ul class="contents">${t.contents.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
        : ''
    }
    <a class="official" href="${esc(t.url)}" target="_blank" rel="noopener">公式ページで見る ↗</a>
  `;
  if (typeof els.detail.showModal === 'function') els.detail.showModal();
  else els.detail.setAttribute('open', '');
  els.detail.scrollTop = 0;
}
function closeDetail() {
  if (typeof els.detail.close === 'function') els.detail.close();
  else els.detail.removeAttribute('open');
}

// ---------- イベント ----------
function update() {
  writeQuery();
  renderControls();
  render();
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
  document.querySelectorAll('.seg').forEach((seg) =>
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
    Object.assign(state, { q: '', riders: new Set(), cats: new Set(), min: '', max: '', rel: '', shop: '', newOnly: false });
    showFreshOnly = false;
    update();
  });

  els.filterToggle.addEventListener('click', () => {
    const open = els.filters.classList.toggle('open');
    els.filterToggle.setAttribute('aria-expanded', String(open));
  });

  els.list.addEventListener('click', (e) => {
    const card = e.target.closest('.card');
    if (card) openDetail(card.dataset.id);
  });
  // 画像が読めないときはプレースホルダー（error はバブリングしないのでキャプチャで拾う）
  document.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (img instanceof HTMLImageElement && img.src !== PLACEHOLDER) img.src = PLACEHOLDER;
    },
    true
  );

  els.detail.addEventListener('click', (e) => {
    if (e.target === els.detail || e.target.closest('[data-close]')) closeDetail();
    const th = e.target.closest('.gthumb');
    if (th) {
      $('#galleryMain').src = th.dataset.src;
      els.detail.querySelectorAll('.gthumb').forEach((b) => b.setAttribute('aria-pressed', String(b === th)));
    }
  });

  $('#noticeClose').addEventListener('click', () => (els.notice.hidden = true));
  $('#noticeShow').addEventListener('click', () => {
    showFreshOnly = true;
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

// ---------- 起動 ----------
async function main() {
  try {
    const [toysRes, ridersRes, metaRes] = await Promise.all([
      fetch('data/toys.json', { cache: 'no-cache' }),
      fetch('riders.json', { cache: 'no-cache' }),
      fetch('data/meta.json', { cache: 'no-cache' }).catch(() => null),
    ]);
    if (!toysRes.ok || !ridersRes.ok) throw new Error('データを読み込めませんでした');
    toys = await toysRes.json();
    riders = await ridersRes.json();
    const meta = metaRes && metaRes.ok ? await metaRes.json() : null;

    riders.forEach((r, i) => {
      riderIndex.set(r.code, i);
      riderInfo.set(r.code, r);
    });
    if (meta?.lastUpdated) {
      const d = new Date(meta.lastUpdated);
      els.updated.textContent = `最終更新 ${d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} ・ 全${toys.length.toLocaleString()}件`;
    } else {
      els.updated.textContent = `全${toys.length.toLocaleString()}件`;
    }

    readQuery();
    buildChips();
    bindEvents();
    checkFresh();
    update();
  } catch (err) {
    console.error(err);
    els.updated.textContent = '';
    els.list.innerHTML = `<p class="empty">データを読み込めませんでした。時間をおいて再読み込みしてください。</p>`;
  }
}

main();
