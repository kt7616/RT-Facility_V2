# Cloudflare Pages 配信手順

この `publish` フォルダから、Cloudflare Pages に直接アップロードできる配信モジュールを生成する。

## 生成

```powershell
cd <データルート>/_可視化アプリ/20260724_RT-Facility_V4/publish
npm run build:cloudflare
```

生成先:

```text
publish/cloudflare-pages/
  wrangler.toml
  functions/
  site/
    register.html
    robots.txt
    _redirects
    location/
    trend/
    simulation/
```

`site/simulation/app_data/rt/indices.bin` と `durs.bin` は Cloudflare Pages の単一ファイル上限 25 MiB を超えるため、生成時に `*.partNNN` と `*.chunks.json` に分割する。シミュレーション側の既存ローダーは `*.chunks.json` を検出して結合する。

公開物に作業用の `source_data/` は含めない。ただしシミュレーションの境界表示に必要な `source_data/geo/*/border.geojson` だけは `site/simulation/app_data/geo/` にコピーし、配信 JS 側の参照も `app_data/geo/` に置換する。

## 事前確認

Cloudflare Pages プロジェクト `rt-facility-map` に以下の secret があることを確認する。

```powershell
npx wrangler pages secret list --project-name rt-facility-map
```

- `SESSION_SECRET`
- `TURNSTILE_SECRET`
- `RESEND_API_KEY`
- `ADMIN_HASH`
- `SIMULATION_PASSWORD_HASH`

`SIMULATION_PASSWORD_HASH` が無いと `/simulation/` は誰も通過できない。

## デプロイ

本番へ直接反映されるため、`publish/cloudflare-pages/site/` の中身を確認してから実行する。

```powershell
cd <データルート>/_可視化アプリ/20260724_RT-Facility_V4/publish/cloudflare-pages
npx wrangler pages deploy
```

Functions を使うため、Cloudflare ダッシュボードのドラッグアンドドロップではなく Wrangler でデプロイする。
