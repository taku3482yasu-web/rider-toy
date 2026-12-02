// 公式データのおかしな所を見つける（毎日の取得の最後に実行し、Actions のログに警告を出す）。
//
// 種類（kind）:
//   no-description  詳細ページがあるのに説明が空（ページの書き方が変わった可能性）
//   no-image        画像がない
//   dup-image       ほかの商品と 1 枚目の画像が同じ
//   pbno-mismatch   画像のファイル名のプレバン商品番号が、この商品の番号と違う
//   name-mismatch   画像のファイル名の英単語（legend など）が商品名に出てこない
//                   （例: ラストガッチャセットのページに legend_rider_set の画像が載っていた）
//   bad-price       価格が 100 円未満・50 万円超
//   bad-date        発売日が 1971 年より前・5 年より先
//   bad-period      予約締切が予約開始より前
//
// 確認して問題ないものは data/extra.json の "checked": { "商品ID": ["種類", …] } に書くと出なくなる。
// 画像を extra.json の override で差し替えた商品は、画像のチェックをしない。

// ファイル名の英単語 → 商品名に出てくるはずの言葉
const NAME_WORDS = {
  legend: /レジェンド|legend/i,
  memorial: /メモリアル|memorial/i,
  last: /ラスト|last/i,
  extra: /エクストラ|extra/i,
  special: /スペシャル|special/i,
  sound: /サウンド|sound/i,
  random: /ランダム|random/i,
  collection: /コレクション|collection/i,
  final: /ファイナル|final/i,
  ultimate: /アルティメット|ultimate/i,
  hyper: /ハイパー|hyper/i,
  update: /アップデート|update/i,
};

const fileOf = (u) => {
  try {
    return decodeURIComponent(u.split('/').pop() || '').toLowerCase();
  } catch {
    return (u.split('/').pop() || '').toLowerCase();
  }
};

export function checkToys(toys, { override = {}, checked = {}, today = new Date().toISOString().slice(0, 10) } = {}) {
  const issues = [];
  const add = (t, kind, detail) => {
    if ((checked[t.id] || []).includes(kind)) return;
    issues.push({ id: t.id, name: t.name, kind, detail });
  };
  const maxDate = `${Number(today.slice(0, 4)) + 5}${today.slice(4)}`;

  const byImage = new Map();
  for (const t of toys) {
    const first = t.images?.[0];
    if (first && !override[t.id]?.images) {
      if (!byImage.has(first)) byImage.set(first, []);
      byImage.get(first).push(t);
    }
  }

  for (const t of toys) {
    if (t.hasDetailPage && t.detailFetchedAt && !t.description) add(t, 'no-description', '詳細ページの説明が読めない');
    if (!t.images?.length) add(t, 'no-image', '画像がない');
    if (t.price != null && (t.price < 100 || t.price > 500000)) add(t, 'bad-price', `価格 ${t.price}円`);
    if (t.releaseDate && (t.releaseDate < '1971-01-01' || t.releaseDate > maxDate)) add(t, 'bad-date', `発売日 ${t.releaseDate}`);
    if (t.preorderStart && t.preorderEnd && t.preorderEnd < t.preorderStart) add(t, 'bad-period', `予約 ${t.preorderStart}〜${t.preorderEnd}`);

    if (override[t.id]?.images || !t.images?.length) continue;
    const files = t.images.map(fileOf);
    if (t.pbItem) {
      const other = files.map((f) => (/(?:^|[^\d])(10\d{8})_\d+\.\w+$/.exec(f) || [])[1]).find((no) => no && no !== String(t.pbItem));
      if (other) add(t, 'pbno-mismatch', `画像の番号 ${other}（この商品は ${t.pbItem}）`);
    }
    // 説明的なファイル名（公式サイト側の画像）だけ見る。1 枚目で判定
    if (/assets-toy\.bandai\.co\.jp/.test(t.images[0])) {
      const words = files[0].split(/[^a-z]+/);
      const bad = Object.entries(NAME_WORDS).filter(([w, re]) => words.includes(w) && !re.test(t.name)).map(([w]) => w);
      if (bad.length) add(t, 'name-mismatch', `画像のファイル名「${files[0]}」の ${bad.join(', ')} が商品名にない`);
    }
  }
  for (const [u, list] of byImage) {
    if (list.length > 1) for (const t of list) add(t, 'dup-image', `同じ画像: ${list.filter((x) => x !== t).map((x) => x.id).join(', ')}（${fileOf(u)}）`);
  }
  return issues;
}
