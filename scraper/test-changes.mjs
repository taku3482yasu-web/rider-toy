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
