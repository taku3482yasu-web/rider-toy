# ライダーおもちゃ図鑑

バンダイ公式「[仮面ライダーおもちゃウェブ](https://toy.bandai.co.jp/ja/series/rider/)」のおもちゃ情報を毎日自動で取得し、
仮面ライダー（作品）順に並べて、絞り込み・検索・詳細表示ができる非公式ファンアプリです。

- 公開: GitHub Pages（静的サイト。サーバー・DB・有料サービスなし）
- 自動更新: GitHub Actions が毎日 JST 7:00 に取得 → `data/` に差分があればコミット
- 新しく見つかった商品には 7 日間 NEW バッジ。前回見たときから増えた商品は画面上部でお知らせ
- **ほしいもの**：カードの ♡ で登録（端末の localStorage に保存）。これから発売・予約受付中のものを日付が近い順に、合計金額つきで表示
- **予約締切が近いプレバン商品**：一覧の上に、受付中のものを締切が近い順で横並び表示（「あと N 日」、3 日以内は赤）。締切「2999年」の常時受付商品は除外
- **カレンダー**：月ごとに発売日・予約開始・予約締切を日付順に表示。前の月／次の月で移動（`?view=calendar&m=2027-01` で共有可）

商品情報・画像の権利はバンダイに帰属します。画像はリポジトリに保存せず、公式の画像 URL をそのまま表示しています。

## ファイル構成

```
index.html / app.js / style.css   閲覧アプリ（フレームワークなし）
riders.json                       作品マスター（放送順・表示名・ブランドコード・時代・放送開始年）
data/toys.json                    取得した商品データ（Actions が更新）
data/meta.json                    最終更新日時・件数・今回の新着 ID
scraper/scrape.mjs                取得スクリプト（Node.js 18 以上・依存は cheerio のみ）
scraper/test.mjs                  保存した HTML で解析部分だけ確かめるテスト
.github/workflows/update.yml      毎日の自動更新
```

## GitHub Pages の有効化手順

1. このフォルダを GitHub の新しいリポジトリに push する（`main` ブランチ）
2. リポジトリの **Settings → Pages** を開く
3. **Build and deployment → Source** を「Deploy from a branch」にする
4. **Branch** を `main`、フォルダを `/ (root)` にして **Save**
5. 1〜2 分待つと `https://<ユーザー名>.github.io/<リポジトリ名>/` で見られる

自動更新のコミットが入るたびに Pages も自動で更新されます。

## 手動で更新を走らせる方法

1. リポジトリの **Actions** タブを開く
2. 左の一覧から **「おもちゃ情報を更新」** を選ぶ
3. 右の **Run workflow** → **Run workflow** を押す

数分で終わり、差分があれば `github-actions[bot]` がコミットします。
（Actions が動かないときは **Settings → Actions → General → Workflow permissions** を
「Read and write permissions」にしてください）

## 手元で動かす

```bash
# 閲覧アプリ（fetch を使うのでファイルを直接開くのではなくサーバー経由で）
npx serve .
# → http://localhost:3000

# 取得
cd scraper
npm ci
node scrape.mjs                                        # 通常
node scrape.mjs --max-pages 1 --limit 12 --max-details 3  # 試運転（少しだけ）
```

## 取得のしくみ

- 一覧は `limit=100` で全ページ（約 16 リクエスト）を毎回見て、価格・発売日・予約開始/終了・状態（予約受付中/予約終了）の変化を拾い、変わったら `updatedAt` を更新
- 詳細ページは、まだ詳細を取っていない商品（＝新しい商品）だけ取得
- 作品・カテゴリは一覧カードのタグ（`tag_作品コード` / `tag_カテゴリコード`）から紐づけ。作品別・カテゴリ別一覧の結果と一致することを確認済み
- 公式でカテゴリタグが付いていない商品（約 2 割）は商品名から推定（`categoryGuessed: true`）
- 公式サイトに個別ページがなくプレミアムバンダイへ直接リンクしている商品は、ID を `pb＋プレバン商品番号` にして一覧の情報だけ保存
- リクエスト間隔 1.2 秒・同時アクセスなし・専用 User-Agent・robots.txt を毎回確認
- 失敗したら数回リトライし、それでもだめなら何も書き込まずに終了（既存データは壊さない）
- 初回（データが空）の取得では全件に NEW が付かないよう `firstSeen` を空にする

## 新しいライダーが始まったら

一覧に `riders.json` にない作品コードが出てくると、その作品の商品は「その他」に入り、
Actions のログに警告（`riders.json にない作品コードがあります`）が出ます。
`riders.json` の令和の最後に `{ "code": "…", "name": "…", "era": "reiwa", "year": 20xx }` を足してください。
`data/meta.json` の `unknownRiders` にも記録されます。
