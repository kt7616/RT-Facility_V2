# Cloudflare Pages デプロイ引き継ぎ（2026-08-25）

## 現状

Cloudflare Pages に直接アップロードできる配信用モジュールを作成済み。

- 生成スクリプト: `publish/build-cloudflare-pages.mjs`
- 手順書: `publish/DEPLOY_CLOUDFLARE.md`
- npm入口: `publish/package.json`
- 生成済み配信モジュール: `publish/cloudflare-pages/`

デプロイは未実行。本番 Pages プロジェクト `rt-facility-map` に反映する直前の状態まで準備してある。

## 生成済みモジュールの構成

```text
publish/cloudflare-pages/
  wrangler.toml
  package.json
  README.md
  BUILD_MANIFEST.json
  functions/
  site/
    register.html
    robots.txt
    _redirects
    location/
    trend/
    simulation/
```

`wrangler.toml` は `pages_build_output_dir = "site"`。Cloudflare Pages Functions を使うため、デプロイはドラッグアンドドロップではなく Wrangler で行う。

## 生成・再生成

配信物を作り直す場合:

```powershell
cd <データルート>/_可視化アプリ/20260724_RT-Facility_V4/publish
npm run build:cloudflare
```

このコマンドは `publish/cloudflare-pages/` を削除して作り直す。元データ置き場や各アプリ本体は変更しない。

## 重要な実装上の注意

Cloudflare Pages の単一静的ファイル上限は 25 MiB。シミュレーションの以下2ファイルは元のままだと上限を超えるため、生成時に分割している。

- `site/simulation/app_data/rt/durs.bin`
- `site/simulation/app_data/rt/indices.bin`

生成後は次のようになる。

```text
site/simulation/app_data/rt/
  durs.bin.part001
  durs.bin.part002
  durs.bin.chunks.json
  indices.bin.part001
  indices.bin.part002
  indices.bin.chunks.json
```

シミュレーション側の既存ローダーは `*.chunks.json` を検出してチャンクを結合するので、アプリ本体 JS の恒久修正は不要。

また、公開物には作業用 `source_data/` を含めない。ただし境界表示に必要な `source_data/geo/*/border.geojson` だけ `site/simulation/app_data/geo/` にコピーし、生成物側の `20_map_rendering.js` は `app_data/geo/` を読むよう置換している。

`site/location/data/` では過去の公開メモに合わせ、直下の以下を除外している。

- `gadm41_JPN_1.json`
- `gadm41_JPN_2.json`
- `ndb_rt_claims_11.json`

## 検証済み

2026-08-25 に以下を実行済み。

```powershell
npm run build:cloudflare
node --check build-cloudflare-pages.mjs
node --check cloudflare-pages/functions/_middleware.js
node --check cloudflare-pages/functions/_lib.js
node --check cloudflare-pages/site/simulation/js/20_map_rendering.js
```

生成結果:

- 全体: 524 files
- `site/`: 513 files
- `site/` 合計サイズ: 417,452,363 bytes
- 25 MiB 超ファイル: 0 件
- `durs.bin` / `indices.bin`: 各2チャンクに分割済み

25 MiB 超ファイルの再確認:

```powershell
Get-ChildItem -LiteralPath 'cloudflare-pages' -Recurse -File |
  Where-Object { $_.Length -gt 26214400 } |
  Select-Object Length,FullName
```

何も出なければよい。

## デプロイ前チェック

Pages project `rt-facility-map` に次の secret が必要。

```powershell
npx wrangler pages secret list --project-name rt-facility-map
```

必要な名前:

- `SESSION_SECRET`
- `TURNSTILE_SECRET`
- `RESEND_API_KEY`
- `ADMIN_HASH`
- `SIMULATION_PASSWORD_HASH`

`SIMULATION_PASSWORD_HASH` が未設定だと `/simulation/` は誰も通過できない。

## デプロイ

本番へ直接効くので、実行前に `publish/cloudflare-pages/site/` の中身を確認する。

```powershell
cd <データルート>/_可視化アプリ/20260724_RT-Facility_V4/publish/cloudflare-pages
npx wrangler pages deploy
```

## 既知の注意点

- `publish/cloudflare-pages/` は生成物。ソース更新後は必ず `npm run build:cloudflare` で作り直す。
- `rt-facility-map` は Git 連携なしの Direct Upload 前提。
- アプリ全体のアップロードサイズは約417 MB。ネットワーク状態によって Wrangler のアップロードに時間がかかる可能性がある。
- 現在のファイル数は 524 件なので、Cloudflare Pages の 20,000 ファイル制限には余裕がある。
- Git working tree には前回セッション由来と思われる既存変更が多数ある。今回の作業範囲は `publish/` 配下の Cloudflare 配信モジュール追加・生成。
