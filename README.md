# きょうこそ⭐

できなかったことを責めず、やることを「きょう」から「あした」へつなぐ毎日用TODOアプリです。

## 技術構成

- `index.html` + vanilla JS + CSS（ビルド不要）
- GitHub Pagesで配信
- privateリポジトリ `kyoukoso-data` のJSONをGitHub REST APIで読み書き
- PWA対応（ホーム画面からstandalone表示）

設計書・開発資料は手元のみで管理しています（このリポジトリには含まれません）。

## privateデータリポジトリの初期ファイル

`kyoukoso-data` のルートに、次の**形式**で `routines.json` を置きます。このファイルはアプリ側のpublicリポジトリには置きません。

```json
{
  "version": 1,
  "routines": [
    { "id": "r-1", "name": "（毎日やること1）", "days": "daily" },
    { "id": "r-2", "name": "（毎日やること2）", "days": "daily" }
  ]
}
```

`name` は自由に決めてください。**実際の中身はprivateリポジトリにだけ置かれ、公開されません**（このpublicリポジトリには書きません）。

将来使う場合は、各ルーティンに `"category": "創作"` のような文字列を任意で追加できます。最初の版の画面には表示されません。

## ファイル構成

- `index.html` — 画面の骨組み
- `styles.css` — 夜空×刺繍の見た目
- `js/app.mjs` — 画面操作、起動、保存、競合時の再試行
- `js/core.mjs` — ルーティン投入・繰り越しなどのデータ処理
- `js/github-api.mjs` — GitHub APIとの通信
- `manifest.webmanifest` / `sw.js` — PWAとアプリ本体のオフライン起動
- `assets/` — 星の子、キャンディ、PWAアイコン

トークンと日々のタスクデータはコード内に保存しません。トークンは利用端末の `localStorage`、タスクはprivateリポジトリだけに保存されます。
