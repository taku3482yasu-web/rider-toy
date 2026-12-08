// 変化の判定（changes.mjs）とアプリ用データ（build.mjs）のテスト: node test-changes.mjs
import assert from 'node:assert/strict';
import { diffChanges, mergeChangeLog } from './changes.mjs';
import { listItem, detailItem, detailKey } from './build.mjs';

const D = '2026-12-02';
const base = { id: '1', name: 'DXテスト', price: 5000, releaseDate: null, preorderStart: '2026-10-01', status: '予約終了' };
const kinds = (old, next) => diffChanges(old, next, D).map((c) => c.kind);

// 予約開始・再販
assert.deepEqual(kinds({ ...base, status: null, preorderStart: null }, { ...base, status: '予約受付中', preorderStart: '2026-12-02' }), ['start']);
assert.deepEqual(kinds(base, { ...base, status: '予約受付中' }), ['resale'], '予約終了→受付中は再販');
assert.deepEqual(kinds({ ...base, status: '予約受付中' }, { ...base, status: '予約受付中', preorderStart: '2026-12-01' }), ['resale'], '受付中のまま開始日が新しくなったら再販');
assert.deepEqual(kinds(null, { ...base, status: '予約受付中' }), ['start'], '新しい商品が最初から受付中');
assert.deepEqual(kinds(null, base), [], '新しい商品で受付中でなければ何もなし');
assert.deepEqual(kinds({ ...base, status: '予約受付中' }, base), [], '受付終了は記録しない');

// 価格
const p = diffChanges(base, { ...base, price: 5500 }, D);
assert.deepEqual(p.map((c) => [c.kind, c.from, c.to]), [['price', 5000, 5500]]);
assert.deepEqual(kinds({ ...base, price: null }, base), ['price'], '価格が決まった');
assert.deepEqual(kinds(base, { ...base, price: null }), [], '価格が消えたのは記録しない');

// 発売日
assert.deepEqual(kinds(base, { ...base, releaseDate: '2027-01-24' }), ['date']);
assert.deepEqual(kinds({ ...base, releaseDate: '2027-01-24' }, { ...base, releaseDate: '2027-02-28' }), ['delay']);
assert.deepEqual(kinds({ ...base, releaseDate: '2027-02-28' }, { ...base, releaseDate: '2027-01-24' }), ['early']);
assert.deepEqual(kinds({ ...base, releaseDate: '2027-01-24' }, { ...base, releaseDate: '2027-01-24' }), []);

// 記録の結合: 60 日より古いものは捨てる・同じ日の同じ変化は置き換え
const prev = [
  { date: '2026-12-02', id: '1', kind: 'price', from: 1, to: 2 },
  { date: '2026-11-01', id: '2', kind: 'start' },
  { date: '2026-09-01', id: '3', kind: 'start' },
];
const merged = mergeChangeLog(prev, D, [{ date: D, id: '1', kind: 'price', from: 1, to: 3 }]);
assert.deepEqual(merged.map((c) => `${c.date}/${c.id}/${c.to ?? ''}`), ['2026-12-02/1/3', '2026-11-01/2/']);

// アプリ用データ
const toy = { id: '9', name: 'X', rider: 'zeztz', riders: ['zeztz'], category: 'belt', categories: ['belt'], price: 1, images: ['a', 'b'], description: '説明', contents: [], detailFetchedAt: D, isPremiumBandai: false };
assert.deepEqual(listItem(toy), { id: '9', name: 'X', rider: 'zeztz', category: 'belt', price: 1, images: ['a'] });
assert.deepEqual(detailItem(toy), { description: '説明', images: ['a', 'b'] });
assert.equal(detailKey(toy), 'zeztz');
assert.equal(detailKey({ rider: null }), '_other');
assert.equal(detailKey({ rider: '../x' }), '_other');
console.log('changes / build テスト OK');

// 詳細ページの本文（.free_space）の 3 つの書き方
const { parseFreeSpace } = await import('./scrape.mjs');
const a = parseFreeSpace('<p><b><strong>■商品説明</strong></b><br><span>説明A</span></p><p><b><strong>■セット内容</strong></b><br><span>カード…48種各1枚</span></p><p><b><strong>■備考</strong></b><br>注意書き</p>');
assert.deepEqual(a, { description: '説明A', contents: ['カード…48種各1枚'] });
const b = parseFreeSpace('<p><b><strong>商品説明</strong></b></p><p>説明B<b><strong>強調</strong></b>続き</p><p><br><b><strong>セット内容</strong></b></p><p>ベルト…1</p><p>眼魂…1</p><p><b><strong>電池</strong></b><br><span>単4×3</span><br><br><b><strong>備考</strong></b><br>注意</p>');
assert.equal(b.description, '説明B\n強調\n続き\n\n［電池］\n単4×3', '強調の太字は本文のまま・備考は捨てる');
assert.deepEqual(b.contents, ['ベルト…1', '眼魂…1']);
const c = parseFreeSpace('<div><span>登場！</span><br></div><br><strong>商品説明</strong><br><div><div>説明C</div></div><strong>セット内容</strong><br><div>カード…111種各1枚</div>');
assert.deepEqual(c, { description: '登場！\n\n説明C', contents: ['カード…111種各1枚'] });
console.log('free_space テスト OK');

// データのおかしな所のチェック
const { checkToys } = await import('./checks.mjs');
const img = (f) => `https://assets-toy.bandai.co.jp/toy/ja/product/2026/10/x/${f}`;
const okToy = { id: '1', name: 'PREMIUM DX ライドケミートレカ メモリアルセット', price: 7700, pbItem: '1000246043', images: [img('memorial_set_01.jpg')], hasDetailPage: true, detailFetchedAt: D, description: 'あ' };
const lastGacha = { ...okToy, id: '21219', name: 'PREMIUM DX ライドケミートレカ ラストガッチャセット', images: [img('260907_pdx_rct_legend_rider_set_m_shouhin_img_01.jpg')] };
const kindsOf = (list, opts) => checkToys(list, { today: D, ...opts }).map((i) => `${i.id}:${i.kind}`);
assert.deepEqual(kindsOf([okToy]), [], '問題なし');
assert.deepEqual(kindsOf([lastGacha]), ['21219:name-mismatch'], 'ラストガッチャセットに legend の画像');
assert.deepEqual(kindsOf([lastGacha], { override: { 21219: { images: ['x'] } } }), [], '画像を差し替え済みなら出さない');
assert.deepEqual(kindsOf([lastGacha], { checked: { 21219: ['name-mismatch'] } }), [], '確認済みなら出さない');
assert.deepEqual(kindsOf([{ ...okToy, images: ['https://bandai-a.akamaihd.net/bc/img/model/b/1000077813_1.jpg'] }]), ['1:pbno-mismatch']);
assert.deepEqual(kindsOf([{ ...okToy, description: '' }]), ['1:no-description']);
assert.deepEqual(kindsOf([okToy, { ...okToy, id: '2' }]).sort(), ['1:dup-image', '2:dup-image']);
assert.deepEqual(kindsOf([{ ...okToy, price: 10, releaseDate: '2099-01-01', preorderStart: '2026-05-01', preorderEnd: '2026-04-01' }]), ['1:bad-price', '1:bad-date', '1:bad-period']);
console.log('checks テスト OK');

// RSS
const { buildFeed } = await import('./feed.mjs');
const feed = buildFeed(
  [
    { date: '2026-12-02', id: '21219', kind: 'resale', name: 'A&B<セット>', from: '2026-09-07', to: '2026-12-02' },
    { date: '2026-12-01', id: '9', kind: 'delay', name: 'X', from: '2027-01-24', to: '2027-02-28' },
    { date: '2026-12-01', id: '9', kind: 'unknown', name: 'X' },
  ],
  new Map([['21219', { name: 'A&B<セット>', price: 7700, riderName: '仮面ライダーガッチャード' }]]),
  new Date('2026-12-02T00:00:00Z')
);
assert.equal((feed.match(/<item>/g) || []).length, 2, '知らない種類は入れない');
assert.ok(feed.includes('<title>【再販】A&amp;B&lt;セット&gt;</title>'), 'XML の特殊文字をエスケープ');
assert.ok(feed.includes('?item=21219</link>'));
assert.ok(feed.includes('2026年12月2日から再び予約受付中 ・ 7,700円（税込） ・ 仮面ライダーガッチャード'));
assert.ok(feed.includes('<pubDate>Tue, 01 Dec 2026 22:00:00 GMT</pubDate>'), '取得日の 7:00 JST');
assert.ok(feed.includes('発売日が 2027年1月24日 → 2027年2月28日 に延期'));
console.log('feed テスト OK');

// 一覧に載らないプレバン商品の手がかり
const { parseHints, mergeHints, mergeChecked } = await import('./hints.mjs');
const hintHtml = `<title>トップ | x</title>
<a href="https://p-bandai.jp/item/item-1000260302/"><picture><img src="https://a/b.jpg" alt="レイジングソード1"></picture></a>
<a class="contentList" href="https://p-bandai.jp/item/item-1000257143/"><img src="https://a/g.jpg" alt="gochipod"><p class="ttl">『仮面ライダーガヴ』より「ゴチポッド」が登場!</p></a>
<a href="./topics/01_21413/">記事</a><a href="https://example.com/ja/series/rider/topics/01_1/">よそ</a>`;
const h = parseHints(hintHtml, 'https://toy.bandai.co.jp/ja/series/rider/');
assert.deepEqual(h.pbs.map((p) => [p.pb, p.label]), [['1000260302', 'レイジングソード'], ['1000257143', 'ゴチポッド']], 'alt の番号を外す・ファイル名っぽい alt より「」の中');
assert.deepEqual(h.topics, ['https://toy.bandai.co.jp/ja/series/rider/topics/01_21413/'], 'よそのサイトの記事は読まない');
const found = h.pbs.map((p) => ({ ...p, from: 'top' }));
const m1 = mergeHints({}, found, { known: new Set(['1000257143']), today: D });
assert.deepEqual(m1.unknown.map((u) => [u.pb, u.firstSeen]), [['1000260302', D]], '一覧にある番号は出さない');
assert.deepEqual(mergeHints(m1, [], { known: new Set(), today: '2026-12-20' }).unknown.map((u) => u.firstSeen), [D], '見えなくなっても 60 日は残す');
assert.deepEqual(mergeHints(m1, [], { known: new Set(), today: '2027-02-20' }).unknown, [], '60 日たったら消す');
assert.deepEqual(mergeHints(m1, [], { known: new Set(), ignore: ['1000260302'], today: D }).unknown, [], 'ignorePb');
assert.deepEqual(mergeChecked(['a', 'b'], ['c', 'a']), ['c', 'a', 'b']);
console.log('hints テスト OK');

// 連動（このベルトで使えるアイテム）
const { buildLinks, beltKey } = await import('./build.mjs');
assert.equal(beltKey('変身ベルト　DXゼッツドライバー'), 'DXゼッツドライバー');
assert.equal(beltKey('変身ベルト DXガッチャードライバー（初回版）'), 'DXガッチャードライバー');
const belt = { id: '10', name: '変身ベルト DXゼッツドライバー', category: 'belt', description: '' };
const belt2 = { id: '11', name: 'SUPER BEST 変身ベルト DXゼッツドライバー', category: 'belt', description: 'DXゼッツドライバーの再販' };
const cap = { id: '20', name: 'DXカプセムセット', category: 'linkitem', description: '変身ベルトDXゼッツドライバー（別売）に装填すると…' };
const other = { id: '21', name: 'DXなにか', category: 'linkitem', description: '関係ない説明' };
const ln = buildLinks([belt, belt2, cap, other]);
assert.deepEqual(ln.get('20'), { uses: ['10'] }, '説明にベルトの名前');
assert.deepEqual(ln.get('10'), { usedBy: ['20'] });
assert.equal(ln.get('11'), undefined, '同じベルトの再販は「使える」にしない');
assert.equal(ln.get('21'), undefined);
assert.deepEqual(buildLinks([belt, cap, other], { links: { 21: ['10'] }, unlinks: { 20: ['10'] } }).get('10'), { usedBy: ['21'] }, 'extra.json の links / unlinks');
console.log('links テスト OK');

// セットの中身・同じ商品の別の売り方
const { buildSets, toyKey, contentKey } = await import('./build.mjs');
assert.equal(toyKey('SUPER BEST 変身ベルト DXデンオウベルト'), 'デンオウベルト');
assert.equal(toyKey('変身ベルト ver.20th DXエボルドライバー'), 'エボルドライバー');
assert.equal(toyKey('COMPLETE SELECTION MODIFICATION OOO DRIVER（CSMオーズドライバー）【2次：2018年7月発送】'), 'OOODRIVER', 'CSM の別名カッコと【】は外す');
assert.notEqual(toyKey('CSM戦極ドライバー EDITION（シルバー）'), toyKey('CSM戦極ドライバー EDITION（イエロー）'), '色違いは別');
assert.equal(contentKey('変身ベルト DXマイスドライバー…1'), 'マイスドライバー');
assert.equal(contentKey('アサルトウルフプログライズキー本体…１'), 'アサルトウルフプログライズキー');
const key1 = { id: '30', name: 'DXアサルトウルフプログライズキー', price: 2750 };
const key1pb = { id: 'pb1000137920', name: 'DXアサルトウルフプログライズキー', price: 2750 };
const key2 = { id: '31', name: 'DXシャイニングホッパープログライズキー', price: 2530 };
const set1 = { id: '40', name: 'DXシャイニングホッパープログライズキー＆アサルトウルフプログライズキーセット', price: 5280 };
const set2 = { id: '41', name: 'DXなりきりセット', price: 9000, contents: ['シャイニングホッパープログライズキー…1', 'アサルトウルフプログライズキー…1'] };
const memo = { id: '42', name: 'DXメモリアルアサルトウルフプログライズキー＆台座セット', price: 6000 };
const csmSet = { id: '43', name: 'CSMアサルトウルフプログライズキー＆台座セット', price: 30000 };
const single = { id: '44', name: 'DXアサルトグリップつきキー', price: 3000, contents: ['アサルトウルフプログライズキー…1'] };
const st = buildSets([key1, key1pb, key2, set1, set2, memo, csmSet, single]);
assert.deepEqual(st.get('40').parts.sort(), ['30', '31'], '名前から中身（同じ物の売り方違いは公式の 1 つだけ）');
assert.deepEqual(st.get('41').parts.sort(), ['30', '31'], 'セット内容から中身');
assert.equal(st.get('42')?.parts, undefined, '名前の途中（メモリアル〜）は数えない');
assert.equal(st.get('43')?.parts, undefined, 'CSM と DX は混ぜない');
assert.deepEqual(st.get('30').alts, ['pb1000137920'], '同じ名前は別の売り方');
assert.deepEqual(buildSets([key1, key2, set1], { unsets: { 40: ['31'] }, sets: { 40: ['30'] } }).get('40').parts, ['30'], 'extra.json の sets / unsets');
assert.equal(buildSets([key1, key1pb], { notAlts: ['pb1000137920'] }).get('30'), undefined, 'notAlts');
console.log('sets テスト OK');

// 商品ごとの履歴
const { addHistory } = await import('./changes.mjs');
const hb = new Map([['1', { id: '1' }], ['2', { id: '2', history: [{ date: '2026-01-01', kind: 'start', from: null, to: '2026-01-01' }] }]]);
assert.equal(addHistory(hb, [{ date: D, id: '1', kind: 'resale', name: 'x', from: '2026-01-01', to: D }, { date: D, id: '9', kind: 'start' }]), 1, '知らない ID は飛ばす');
assert.deepEqual(hb.get('1').history, [{ date: D, kind: 'resale', from: '2026-01-01', to: D }], 'name・id は入れない');
assert.equal(addHistory(hb, [{ date: D, id: '1', kind: 'resale', from: '2026-01-01', to: D }]), 0, '同じものは二重に入らない');
addHistory(hb, [{ date: '2025-06-01', id: '2', kind: 'price', from: 1, to: 2 }]);
assert.deepEqual(hb.get('2').history.map((h) => h.date), ['2025-06-01', '2026-01-01'], '古い順');
console.log('history テスト OK');
