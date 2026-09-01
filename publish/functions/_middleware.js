// 放射線治療施設マップ 認証ゲート（Pages Functions middleware）
// メール個別トークン方式のみ: /register で登録 → /auth?t=... でセッション発行（v2）
// 共有パスワード方式(v1)は 2026-07-25 に廃止。
//
// 必要なシークレット:
//   SESSION_SECRET   : セッション署名用ランダム文字列
//   TURNSTILE_SECRET / RESEND_API_KEY : api/register 用
//   ADMIN_HASH       : 管理ページ(/admin)用パスワードの SHA-256
// バインディング: AUTH_KV

import {
  validateSession, isRevoked,
  getCookie, COOKIE_NAME, PORTAL_URL, isAppEntry, logView, APPS,
  isSimulationAllowedEmail, checkSimulationPassword,
  SIM_COOKIE, makeSimCookieToken, validSimCookieToken, simCookie,
} from "./_lib.js";

const SIM_BASE = APPS.simulation.path;           // "/simulation/"
const SIM_LOGIN_PATH = "/api/simulation-login";

function isSimulationPath(path) {
  return path === SIM_BASE.slice(0, -1) || path.startsWith(SIM_BASE);
}

// 入口HTMLに差し込む計測スクリプト。滞在時間と表示リクエスト数を
// 離脱時に一度だけ送る（KVへの書き込みを1訪問1件に抑えるため）。
function beaconScript(app) {
  return `
(function(){
  var app=${JSON.stringify(app)}, t0=Date.now(), sent=false;
  function send(){
    if(sent) return; sent=true;
    var reqs=0;
    try { reqs=performance.getEntriesByType("resource").length + 1; } catch(e){}
    var body=JSON.stringify({app:app,dwellMs:Date.now()-t0,reqCount:reqs});
    try {
      if(navigator.sendBeacon) navigator.sendBeacon("/api/beacon", new Blob([body],{type:"application/json"}));
      else fetch("/api/beacon",{method:"POST",body:body,keepalive:true});
    } catch(e){}
  }
  addEventListener("visibilitychange", function(){ if(document.visibilityState==="hidden") send(); });
  addEventListener("pagehide", send);
})();`;
}

function loginPage(message) {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex">
<title>放射線治療施設マップ - 認証</title>
<style>
  body { font-family: "Inter", "Helvetica Neue", Arial, "Hiragino Kaku Gothic ProN", Meiryo, sans-serif;
         background: #fafbfc; display: flex; align-items: center; justify-content: center;
         min-height: 100vh; margin: 0; padding: 24px 12px; }
  .box { background: #fff; border: 1px solid #e5e8ec; border-radius: 12px;
         box-shadow: 0 1px 2px rgba(16,24,40,.05); padding: 34px 38px; max-width: 420px;
         animation: fadeUp .3s ease; }
  h1 { font-size: 17px; color: #1a202c; margin: 0 0 10px; }
  p { font-size: 13px; color: #5f6b7a; line-height: 1.8; }
  ${message ? ".err { color: #c0392b; font-size: 12.5px; }" : ""}
  a.btn { display: inline-block; margin-top: 16px; padding: 11px 28px; font-size: 14px;
          font-weight: 700; color: #fff; background: #2563eb; border-radius: 8px; text-decoration: none;
          transition: background .15s ease; }
  a.btn:hover { background: #1d4fd7; }
  @keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
</style>
</head>
<body>
<div class="box">
  <h1>放射線治療施設マップ</h1>
  <p>このページは限定公開です。閲覧には、メールで受け取った閲覧用リンクからのアクセスが必要です。</p>
  ${message ? '<p class="err">' + message + "</p>" : ""}
  <p>閲覧用リンクをお持ちでない方、または有効期限が切れた方は、下記の登録ページからメールで受け取れます。</p>
  <a class="btn" href="/register">閲覧登録・再発行はこちら</a>
</div>
</body>
</html>`;
}

// /simulation 用の追加ゲート画面。既存の認証（青）と見分けがつくよう
// 差し色をグレーにしている（開発中・共同研究者限定であることを示す）。
function simGateBox(inner) {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex">
<title>開発中ツール（共同研究者用）</title>
<style>
  body { font-family: "Inter", "Helvetica Neue", Arial, "Hiragino Kaku Gothic ProN", Meiryo, sans-serif;
         background: #fafbfc; display: flex; align-items: center; justify-content: center;
         min-height: 100vh; margin: 0; padding: 24px 12px; }
  .box { background: #fff; border: 1px solid #e5e8ec; border-top: 3px solid #737b86; border-radius: 12px;
         box-shadow: 0 1px 2px rgba(16,24,40,.05); padding: 34px 38px; max-width: 420px;
         animation: fadeUp .3s ease; }
  h1 { font-size: 17px; color: #1a202c; margin: 0 0 10px; }
  p { font-size: 13px; color: #5f6b7a; line-height: 1.8; }
  .err { color: #c0392b; font-size: 12.5px; }
  input[type=password] { width: 100%; box-sizing: border-box; margin-top: 14px; padding: 10px 12px;
         font-size: 14px; border: 1px solid #d5dbe1; border-radius: 8px; }
  button { display: block; width: 100%; margin-top: 14px; padding: 11px 0; font-size: 14px;
         font-weight: 700; color: #fff; background: #737b86; border: none; border-radius: 8px;
         cursor: pointer; transition: background .15s ease; }
  button:hover { background: #5f6771; }
  @keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
</style>
</head>
<body>
<div class="box">
  <h1>開発中ツール（共同研究者用）</h1>
  <p>共同研究者用のページです。閲覧にはメール認証に加えパスワードが必要です。</p>
  ${inner}
</div>
</body>
</html>`;
}

function simPasswordPage(message) {
  return simGateBox(
    (message ? '<p class="err">' + message + "</p>" : "") +
    `<form method="POST" action="${SIM_LOGIN_PATH}">
  <input type="password" name="password" placeholder="パスワード" autocomplete="off" autofocus required>
  <button type="submit">開く</button>
</form>`
  );
}

function simForbiddenPage() {
  return simGateBox('<p>このアカウントには閲覧権限がありません。</p>');
}

async function handleSimulationLogin(request, env) {
  let form;
  try {
    form = await request.formData();
  } catch (e) {
    return htmlResponse(simPasswordPage("送信内容を読み取れませんでした。"), 400);
  }
  const password = String(form.get("password") || "");
  if (!(await checkSimulationPassword(env, password))) {
    return htmlResponse(simPasswordPage("パスワードが違います。"), 401);
  }
  return new Response(null, {
    status: 303,
    headers: {
      "Location": SIM_BASE,
      "Set-Cookie": simCookie(await makeSimCookieToken(env)),
      "Cache-Control": "no-store",
    },
  });
}

function htmlResponse(body, status) {
  return new Response(body, {
    status: status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function onRequest(context) {
  const { request, env, next, waitUntil } = context;
  const url = new URL(request.url);
  const path = url.pathname;

  // 旧ブックマーク対策。アプリは /location と /trend に分かれたので、
  // ルートに来た人はポータルへ送ってどちらを見るか選んでもらう。
  if (path === "/" || path === "/index.html") {
    return Response.redirect(PORTAL_URL, 302);
  }

  // 認証不要のパス（/register は Pages が register.html を配信）
  if (path === "/robots.txt" || path === "/register" || path === "/register.html") return next();
  if (path === "/api/register" || path === "/auth") return next();
  // 管理ページは /admin 側で独自にパスワード認証する
  if (path === "/admin" || path === "/api/admin") return next();

  // セッション確認（v2: メール個別トークンのみ）
  const cookie = getCookie(request, COOKIE_NAME);
  const session = await validateSession(env, cookie);
  if (!session.ok || (await isRevoked(env, session.email))) {
    return htmlResponse(loginPage(""), 401);
  }

  // ビーコンの受け口はセッション確認の後（誰の滞在かを紐づけるため）
  if (path === "/api/beacon") return next();

  // /simulation は既存のメール個別認証に加えて、許可メール＋専用パスワードを要求する。
  // 通過しない限り next() を呼ばない＝資材（app_data配下のバイナリ含む）も一切返さない。
  if (isSimulationPath(path) || path === SIM_LOGIN_PATH) {
    if (!isSimulationAllowedEmail(session.email)) {
      return htmlResponse(simForbiddenPage(), 403);
    }
    if (path === SIM_LOGIN_PATH && request.method === "POST") {
      return handleSimulationLogin(request, env);
    }
    const simToken = getCookie(request, SIM_COOKIE);
    if (!(await validSimCookieToken(env, simToken))) {
      return htmlResponse(simPasswordPage(""), 401);
    }
  }

  const entry = isAppEntry(path);
  const res = await next();
  if (!entry) return res;

  // アプリの入口を開いたときだけ1件記録する（資材リクエストでは書かない）
  waitUntil(logView(env, session.email, entry, request));

  // 同じ応答に計測スクリプトを差し込む。アプリ側のソースは触らない。
  const ct = res.headers.get("Content-Type") || "";
  if (!ct.includes("text/html")) return res;
  return new HTMLRewriter()
    .on("body", {
      element(el) { el.append("<script>" + beaconScript(entry) + "</script>", { html: true }); },
    })
    .transform(res);
}
