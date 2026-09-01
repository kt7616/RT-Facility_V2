# /simulation デプロイ引き継ぎ（2026-08-25）

## 依頼内容

`20260819_最適配置_ver2`（全放射線治療アクセスマップ）を `https://rtmap.rt-info.org/simulation/` として公開する。

## 問題: `site/` の実体がローカルに無い

`rt-facility-map` Pages プロジェクトは `publish/wrangler.toml` の `pages_build_output_dir = "site"` が指す
`site/` フォルダを丸ごとアップロードする方式（`npx wrangler pages deploy`）。しかし **`publish/` 配下に
`site/` フォルダそのものが存在しない**。

- `publish/` にあるのは `functions/`, `wrangler.toml`, `README.md`, `register.html`, `robots.txt`, `_redirects` のみ。
- `README.md` の「更新のデプロイ手順」には「作業ディレクトリ（例 `scratchpad/pages`）に `site/` を組んでデプロイする」とあるが、
  その実体はこのプロジェクトフォルダ配下に見つからない（リファクタリングで削れた可能性が高い、とのユーザー確認あり）。
- `20260724_RT-Facility_V4` の git リポジトリ（`git log` = "first commit" 1件のみ）にも `site/` の履歴はない。
  Cloudflare Pages 側も Git 連携なし（`wrangler pages project list` で Git Provider = No）なので、
  Cloudflare 側からも復元できない。
- 認証ミドルウェアが robots.txt 以外の全リクエストを 401 でゲートしているため、ライブサイトを外部から
  スクレイプして `site/` を復元することもできない。
- 一応 OneDrive の「バージョン履歴」「ごみ箱」に旧 `site/` フォルダが残っている可能性があるので、
  ゼロから組み直す前に一度確認する価値はある（OneDrive Web UI から該当フォルダを右クリック→履歴の復元）。

## 進んでいる部分（そのまま使える）

`functions/_lib.js` と `functions/_middleware.js` は **/simulation 用のゲートまで実装済み**。
- `APPS` に `simulation: { path: "/simulation/", label: "最適配置シミュレーション" }` が登録済み。
- 通常のメール個別認証（`rt_session`）に加え、`/simulation/` 配下は許可メールのみ
  （`SIMULATION_ALLOWED_EMAILS` = takeda7616@gmail.com / ktakeda7616@gmail.com / kjingurad@yahoo.co.jp）
  ＋専用パスワード（`SIMULATION_PASSWORD_HASH` の sha256 照合）の二重ゲートが `_middleware.js` に実装済み。
- `publish/_redirects` にも `/simulation  /simulation/  301` が追加済み。

→ **Functions 側は触らなくてよい。足りないのは `site/` 配下の静的資材そのもの。**

## `site/` を組み直す手順

作業ディレクトリ（例 `pages/`）に以下を集める。

```
pages/
  wrangler.toml        ← publish/wrangler.toml をそのままコピー（KVバインド・output_dir=site）
  functions/            ← publish/functions/ 一式をそのままコピー（_lib.js, _middleware.js, auth.js, admin.js, api/）
  site/
    register.html       ← publish/register.html
    robots.txt           ← publish/robots.txt
    _redirects            ← publish/_redirects
    location/            ← 20260724_RT-Facility_V4 のアプリ本体
                             （index.html, app.js, style.css, data/。
                             旧README注記: data/ の gadm41_JPN_*.json, ndb_rt_claims_11.json は除外）
    trend/                ← 20260804_RT_Trend_Forecast のアプリ本体
                             （index.html, app.js, style.css, data/ を丸ごと）
    simulation/           ← 20260819_最適配置_ver2 のアプリ本体（今回の新規追加分）
                             index.html, app.js, app_chunks.json, style.css,
                             js/（00_config_state_utils.js〜50_tour_startup.js の6本）,
                             app_data/（rt/ サブフォルダ含む全バイナリ・json）
                             ※ paper/, source_data/, scripts/, tmp/, output/, outputs/,
                               発展型検討/, data/（旧作業用）, docs/, HANDOFF.md, CLAUDE.md,
                               .wrangler/ は公開物ではないので含めない
```

`site/location/` と `site/trend/` は今回変更対象ではないので、既存の公開内容と差分が出ないよう
「アプリ本体フォルダの中身をそのままコピー」で揃える（過去のデプロイ実績から中身は上記の想定で間違いないはず）。

デプロイ:
```powershell
cd pages
npx wrangler pages deploy
```

## デプロイ前に確認すること

1. **`SIMULATION_PASSWORD_HASH` シークレットが Pages プロジェクトに設定済みか**
   （`npx wrangler pages secret list --project-name rt-facility-map` はシークレット名の一覧のみ表示。
   値は確認できないので、未設定なら `npx wrangler pages secret put SIMULATION_PASSWORD_HASH --project-name rt-facility-map` で設定する）。
   未設定のまま公開すると `/simulation/` は誰も通過できない（`checkSimulationPassword` が常に false を返す）。
2. `site/simulation/` の初回ロードはCSRデータだけで約80MB（`HANDOFF.md` 記載）。Pages の1ファイル25MiB制限に
   引っかかるファイルが無いか確認（`indptr.bin` 等の分割バイナリなので基本は問題ないはず）。
3. 本番の認証済み利用者（`rt_session` Cookie保持者）に影響が出ないよう、`site/location/` `site/trend/` は
   中身を変えずに揃えるだけにする。
4. デプロイは本番プロジェクト（`rt-facility-map`）に直接効くため、`npx wrangler pages deploy` 実行前に
   `site/` の中身を目視確認してから実行する。

## 未確認・要判断

- OneDrive バージョン履歴に旧 `site/` が残っているか（残っていればゼロから組み直すより確実）。
- `site/location/` の除外ファイル（`gadm41_JPN_*.json`, `ndb_rt_claims_11.json`）が現在の
  `20260724_RT-Facility_V4/data/` にも同名で存在するか要確認（存在すれば同様に除外）。
