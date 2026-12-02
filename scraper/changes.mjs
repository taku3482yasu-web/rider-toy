// 前回との差分から「何が変わったか」を作り、data/changes.json に直近 KEEP_DAYS 日分を残す。
//
// 種類（kind）:
//   start   予約開始   … 予約受付中になった（新しく見つかった商品が最初から受付中のときも）
//   resale  再販       … 予約終了 → 予約受付中に戻った、または予約開始日が新しくなった
//   price   価格変更   … 価格が変わった・決まった
//   date    発売日決定 … 発売日がなかった商品に発売日が付いた
//   delay   延期       … 発売日が後ろにずれた
//   early   発売日変更 … 発売日が前にずれた
//
// 1 件の形: { date, id, kind, name, from, to }（from / to は表示用の値。日付は YYYY-MM-DD、価格は数値）

export const KEEP_DAYS = 60;
const OPEN = '予約受付中';
const DONE = '予約終了';

// old: 前回の商品（なければ新しく見つかった商品）、next: 今回の商品
export function diffChanges(old, next, date) {
  const out = [];
  const add = (kind, from, to) => out.push({ date, id: next.id, kind, name: next.name, from: from ?? null, to: to ?? null });

  if (!old) {
    if (next.status === OPEN) add('start', null, next.preorderStart);
    return out;
  }

  const startMoved = !!old.preorderStart && !!next.preorderStart && next.preorderStart > old.preorderStart;
  if (next.status === OPEN && old.status !== OPEN) {
    if (old.status === DONE || startMoved) add('resale', old.preorderStart, next.preorderStart);
    else add('start', null, next.preorderStart);
  } else if (next.status === OPEN && startMoved) {
    add('resale', old.preorderStart, next.preorderStart);
  }

  if (next.price != null && old.price !== next.price) add('price', old.price, next.price);

  const oldDate = old.releaseDate;
  const newDate = next.releaseDate;
  if (newDate && !oldDate) add('date', old.releaseMonth ?? null, newDate);
  else if (newDate && oldDate && newDate > oldDate) add('delay', oldDate, newDate);
  else if (newDate && oldDate && newDate < oldDate) add('early', oldDate, newDate);
  return out;
}

// 前回までの記録に今回の分を足し、古いものを捨てる。同じ日・同じ商品・同じ種類は今回の分で置き換える
export function mergeChangeLog(prev, today, fresh) {
  const since = new Date(Date.parse(today) - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  const key = (c) => `${c.date}|${c.id}|${c.kind}`;
  const freshKeys = new Set(fresh.map(key));
  return [...fresh, ...prev.filter((c) => c.date > since && !freshKeys.has(key(c)))].sort(
    (a, b) => b.date.localeCompare(a.date) || String(b.id).localeCompare(String(a.id), 'en', { numeric: true })
  );
}

// 商品ごとの動きをずっと残す（changes.json は 60 日で消えるので、toys.json の各商品の history に積む）。
// 1 件の形: { date, kind, from, to }。同じ日の同じ種類は置き換え。古い順に最大 HISTORY_MAX 件
export const HISTORY_MAX = 40;
export function addHistory(byId, list) {
  let n = 0;
  for (const c of list) {
    const t = byId.get(c.id);
    if (!t) continue;
    const e = { date: c.date, kind: c.kind, from: c.from ?? null, to: c.to ?? null };
    const prev = t.history || [];
    const same = prev.find((h) => h.date === e.date && h.kind === e.kind);
    if (same && same.from === e.from && same.to === e.to) continue;
    t.history = [...prev.filter((h) => h !== same), e]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-HISTORY_MAX);
    n++;
  }
  return n;
}
