// 保存した HTML で解析部分だけ確かめる: node test.mjs <一覧.html> <詳細.html>
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { parseList, parseDetail } from './scrape.mjs';

const [listFile, detailFile] = process.argv.slice(2);
if (listFile) {
  const l = parseList(fs.readFileSync(listFile, 'utf8'));
  assert.ok(l.items.length > 0, '一覧から商品が読めること');
  assert.ok(Object.keys(l.brands).length >= 30, '作品コード一覧が読めること');
  assert.ok(l.items.every((i) => i.id && i.name && i.url), '全商品に id・名前・URL があること');
  console.log(`一覧 OK: ${l.items.length}件 / 作品${Object.keys(l.brands).length} / 最終p${l.lastPage} / プレバン${l.items.filter((i) => i.isPremiumBandai).length}`);
}
if (detailFile) {
  const d = parseDetail(fs.readFileSync(detailFile, 'utf8'));
  assert.ok(d.images.length > 0, '画像が取れること');
  console.log('詳細 OK:', JSON.stringify({ ...d, description: d.description.slice(0, 60) + '…' }, null, 1));
}
