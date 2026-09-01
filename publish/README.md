# 公開（Cloudflare Pages）デプロイ手順

公開URL: https://rtmap.rt-info.org （= rt-facility-map.pages.dev）
初回公開: 2026-07-25 / メール個別認証: 2026-07-25。設計は `docs/2026-07-24-hosting-plan.md`。

## 構成

- Cloudflare Pages プロジェクト `rt-facility-map`（アカウント: ktakeda7616@gmail.com）
- KV namespace `AUTH_KV`（id: 53e4693f28024eb79baa21c5222dd613）— `wrangler.toml` でバインド
- 認証（`functions/` 一式、robots.txt以外の全リクエストを検査。データ直リンクも401）:
  - `_middleware.js` … 認証ゲート。v2セッション（メール個別）のみ検証。失効(revoke)照合あり
  - `api/register.js` … 登録フォーム受付 → Turnstile検証 → レート制限 → トークン発行 → Resend送信
  - `auth.js` … `/auth?t=<token>` を検証しセッションCookie発行 → アプリへ302
  - `admin.js` … 管理ページ `/admin`（管理PW保護。登録台帳・アクセス集計・失効操作）
  - `api/admin.js` … 管理ページの操作（ログイン・失効・失効解除・ログアウト）
  - `_lib.js` … 共有ヘルパー（ハッシュ・HMAC署名・セッション・失効判定・管理セッション・共通ページ）
- フロント: `site/register.html`（`/register` で配信）+ Turnstileウィジェット + Web Analyticsビーコン
- シークレット（Pagesプロジェクトに設定済み）:
  - `SESSION_SECRET` = セッション署名用ランダム（利用者・管理の両セッション署名に共用）
  - `TURNSTILE_SECRET` = Turnstileシークレット（sitekeyはregister.htmlに直書き: 0x4AAAAAAD9LhuR2XTiOQKmA）
  - `RESEND_API_KEY` = Resend APIキー（送信専用権限）
  - `ADMIN_HASH` = 管理ページ用パスワードのSHA-256
  - ※共有パスワード方式(v1, GATE_HASH)は2026-07-25に廃止（削除済み）
  - すべてミドルウェア側で trim（CLI設定時の改行混入対策）

## 認証フロー（メール個別トークン）

1. `/register` で氏名・所属・メール入力＋同意＋Turnstile → POST `/api/register`
2. サーバ: Turnstile検証 → IP/メールのレート制限 → ランダム32桁トークン発行
   （KVには `tok:<sha256(token)>` にメール等をJSONで保存、TTL30日。平文トークンは保存しない）
   → `reg:<time>:<hash8>` に登録台帳、`rl:*` にレート制限を記録
   → Resendで `noreply@rt-info.org` からリンク `/auth?t=<token>` をメール送信
3. 利用者がリンクをクリック → `/auth` がトークンハッシュでKV照合 → v2セッションCookie（HMAC署名・30日）発行 → アプリ表示
   - トークンは再利用可（30日間、ブックマーク・再クリック可）。メール保護スキャナの自動アクセスでも失効しない設計
   - `log:auth:<time>:<hash8>` に利用ログ（90日TTL）

## ハマりどころ: ハニーポットと自動入力（2026-07-26 に実際に発生）

登録フォームのボット対策用の隠し欄が**パスワードマネージャ／ブラウザの自動入力に埋められる**と、
サーバはボットと判定して「送信しました」とだけ表示し、**メールを送らない**（利用者にはエラーが見えない）。

- 症状: 登録したのにメールが来ない。管理ページの登録台帳にも記録が残らない。
  Turnstile分析が「Challenges solved ≥1 / **Siteverify requests 0**」になる
  （ハニーポット判定はTurnstile検証より手前なので siteverify が呼ばれない）
- 原因: 隠し欄を `position:absolute; left:-9999px` で画面外に置くと、ブラウザからは
  「見えている入力欄」に見えるため自動入力の対象になる。欄名 `website` も
  パスワードマネージャが知っている名前だった
- 対策（実施済み）: 欄名を `contact_ref` に変更＋ `.hp { display:none }` で完全に隠す。
  さらにサーバ側で、隠し欄の値が氏名・所属・メールのいずれかと一致する場合は
  「自動入力の巻き添え」とみなして通す（ボット判定の本丸はTurnstile）
- あわせて `api/register.js` の各拒否分岐に `console.log` を追加。Pagesダッシュボードの
  Deployment → Functions → **Real-time Logs**、または `npx wrangler pages deployment tail` で追える

## KV運用メモ

- 登録台帳の閲覧: `npx wrangler kv key list --namespace-id 53e4693f28024eb79baa21c5222dd613 --remote`
  （`reg:` プレフィックス。値の取得は `kv key get`）
- **注意（ハマりどころ）**: KVへ手動でJSON値を書くとき PowerShell `Set-Content -Encoding utf8` は
  先頭にBOMを付け、Worker側 `JSON.parse` が失敗する。手動投入時は
  `[System.IO.File]::WriteAllText(path, json, (New-Object System.Text.UTF8Encoding($false)))` でBOMなし保存すること。
  （実運用の登録は Worker の `JSON.stringify` が書くのでBOMは付かない）
- 特定利用者の失効: **管理ページ `/admin` の「失効」ボタン**（`revoke:<sha256(email)>` を書く）。
  発行済みセッションCookieもミドルウェアの失効照合で即座に弾かれる。「失効解除」で復帰。
  全員即時失効は `SESSION_SECRET` を更新して再デプロイ。

## 管理ページ /admin

- 管理パスワードでログイン（`ADMIN_HASH`）。管理セッションは admin_session Cookie（12時間）。
- 表示: 登録者数・失効中・閲覧アクセス延べ・閲覧人数概算のカード、登録者一覧（氏名/所属/メール/閲覧回数/失効操作）。
- アクセス解析の元データ: `reg:`（登録台帳）、`log:auth:`（閲覧ログ90日）、`revoke:`（失効中）。
- Cloudflare Web Analytics（無料・Cookieレス）も併用。ダッシュボード Analytics → Web Analytics で
  ページビュー・流入を確認（ビーコントークン d15af58c95c64b029528ec85241f8b35 を index.html / register.html に埋込）。

## 構成の変更（2026-08-12）

アプリを2本抱えるようになったため、配置と導線を変えた。

| パス | 中身 | 元 |
|---|---|---|
| `/location/` | 放射線治療施設マップ | `20260724_RT-Facility_V4`（旧 `/`） |
| `/trend/` | 放射線治療件数 推移・推計 | `20260804_RT_Trend_Forecast` |
| `/` `/index.html` | ポータル（https://rt-info.org/）へ 302 | 旧ブックマーク対策 |

- **メールの閲覧用リンク（`/auth?t=...`）の遷移先はポータル**にした（`_lib.js` の `PORTAL_URL`）。
  アプリが複数あるので、どれを見るかは rt-info.org で選んでもらう。
- アプリを増やすときは `_lib.js` の `APPS` に1行足し、`site/<key>/` に置き、
  `site/_redirects` に末尾スラッシュの301を足す。管理ページの集計列は `APPS` から自動生成される。

## アクセス集計（2026-08-12 追加）

**KV無料枠は 1日1,000書き込み / 100,000読み取り**。これが設計上の制約なので、
資材リクエストごとには書かず、1訪問あたり最大2件に抑えている。

| KVキー | いつ書くか | 何が入るか |
|---|---|---|
| `log:auth:<iso>:<hash8>` | 認証リンクを踏んだとき | 従来どおり（メール・IP・UA） |
| `log:view:<iso>:<hash8>:<app>:<rnd>` | アプリの**入口HTML**を開いたとき（middleware） | app・IP・UA |
| `log:dwell:<iso>:<hash8>:<app>:<rnd>` | ページを離れるとき（ビーコン） | 滞在ミリ秒・表示リクエスト数 |

- 滞在時間と表示リクエスト数は、middleware が **HTMLRewriter で入口HTMLに計測スクリプトを差し込み**、
  `visibilitychange`（hidden）と `pagehide` で `navigator.sendBeacon` → `/api/beacon` が受ける。
  アプリ側のソースは触っていないので、アプリを差し替えても計測は生き続ける。
- 表示リクエスト数は `performance.getEntriesByType("resource").length + 1`（本文込み）。
  ブラウザが数えるのでサーバ側の書き込みは増えない。
- **ビーコンは届かないことがある**（ブラウザの強制終了、古い端末）。`log:view:` は必ず残るので、
  「表示回数」は正確、「滞在」「req」は取れた分の合計、という位置づけ。
- 集計は `admin.js` の `dashboard()`。`log:view:` はキー名だけで数え（値を読まない＝読み取り節約）、
  `log:dwell:` のみ値を取得する。
- 書き込みが1日1,000に近づく規模になったら、ビーコンを止める（`_middleware.js` の
  HTMLRewriter 差し込みを外す）か Workers 有料プラン（$5/月）に上げる。

## 相乗りアプリ: /trend（推移・推計）

`_可視化アプリ/20260804_RT_Trend_Forecast` を、このプロジェクトの `site/trend/` に
そのまま置いている（index.html / app.js / style.css / data/ の4点）。

同じオリジンなので `_middleware.js` の認証がそのまま効き、施設マップで発行した
セッション Cookie で閲覧できる。**認証まわりの追加設定は不要**。

- 公開URL: https://rtmap.rt-info.org/trend/
- `site/_redirects` に `/trend → /trend/ 301` を置いている。
  末尾スラッシュが無いと `style.css` 等の相対参照がサイト直下を指してしまうため。
- data は全部入り（最大 rt_forecast.json 約17MB。Pages の1ファイル25MiB制限内）
- 更新時は施設マップと同じ手順で、`site/trend/` にコピーしてから `npx wrangler pages deploy`

## 更新のデプロイ手順

作業ディレクトリ（例: scratchpad/pages）に以下を置く:
```
pages/
  wrangler.toml            ← publish/wrangler.toml（KVバインド・pages_build_output_dir=site）
  functions/               ← publish/functions/ 一式（_lib, _middleware, auth, api/register）
  site/                    ← index.html, app.js, style.css, register.html, robots.txt, data/
                             （data/ の gadm41_JPN_*.json, ndb_rt_claims_11.json は除外）
```
デプロイ（`pages/` をカレントにして。wrangler.tomlがoutput_dirを持つので引数不要）:
```
npx wrangler pages deploy
```
- データ更新時は `app.js` の `DATA_VERSION` と index.html の `app.js?v=N` を上げる
- 未認証なら `npx wrangler login`

## シークレットの変更

```
npx wrangler pages secret put <NAME> --project-name rt-facility-map
```
対象: SESSION_SECRET / GATE_HASH / TURNSTILE_SECRET / RESEND_API_KEY。変更は次のデプロイから有効。

## メール（Cloudflare Email Routing / Resend）

- 受信: `info@rt-info.org` → Email Routing で ktakeda7616@gmail.com へ転送（DNS: root MX/DKIM/SPF）
- 送信: Resend でドメイン `rt-info.org` 認証済み。送信は `send.rt-info.org` サブドメイン方式
  （feedback-smtp MX + SPF on `send`、DKIM on `resend._domainkey`）。root SPF（Email Routing）と非競合
- DMARC（`_dmarc` TXT `v=DMARC1; p=none;`）は任意・未設定

## 今後の拡張（未実施）

- アクセス解析の可視化（`log:auth:` / `reg:` の集計ダッシュボード）
- DMARC設定、送信元の到達率モニタリング
