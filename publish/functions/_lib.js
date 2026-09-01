// 認証まわりの共有ヘルパー（middleware / api/register / auth で共用）

export const SESSION_DAYS = 30;
export const TOKEN_DAYS = 30;
export const COOKIE_NAME = "rt_session";

// シークレットはCLI経由の設定で末尾に改行が混入し得るため必ずtrimして使う
export function secretEnv(env, name) {
  return String(env[name] || "").trim();
}

export async function sha256hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacHex(secret, payload) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function b64urlEncode(s) {
  return btoa(unescape(encodeURIComponent(s)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  try {
    return decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));
  } catch (e) {
    return null;
  }
}

// v2セッション: "2.<exp>.<b64url(email)>.<hmac>"（メール個別）
// v1セッション: "<exp>.<hmac>"（共有パスワード・後方互換）
export async function makeSessionV2(env, email) {
  const exp = Date.now() + SESSION_DAYS * 86400 * 1000;
  const em = b64urlEncode(email);
  const sig = await hmacHex(secretEnv(env, "SESSION_SECRET"), "v2." + exp + "." + em);
  return "2." + exp + "." + em + "." + sig;
}

// 戻り値: { ok: boolean, email: string|null }
export async function validateSession(env, token) {
  if (!token) return { ok: false, email: null };
  const parts = token.split(".");
  if (parts[0] === "2" && parts.length === 4) {
    const exp = parseInt(parts[1], 10);
    if (!exp || exp < Date.now()) return { ok: false, email: null };
    const expected = await hmacHex(secretEnv(env, "SESSION_SECRET"), "v2." + exp + "." + parts[2]);
    if (parts[3] !== expected) return { ok: false, email: null };
    return { ok: true, email: b64urlDecode(parts[2]) };
  }
  // v1（共有パスワード）は2026-07-25に廃止。過去に発行したv1セッションも無効化する。
  return { ok: false, email: null };
}

// 個別失効: 管理ページで revoke:<sha256(email)> を書くと、そのメールのセッションを拒否する
export async function isRevoked(env, email) {
  if (!email || !env.AUTH_KV) return false;
  const hit = await env.AUTH_KV.get("revoke:" + (await sha256hex(email)));
  return !!hit;
}

// ===== 管理ページ(/admin, /api/admin)用の管理セッション =====
export const ADMIN_COOKIE = "admin_session";
const ADMIN_HOURS = 12;

export async function makeAdminSession(env) {
  const exp = Date.now() + ADMIN_HOURS * 3600 * 1000;
  const sig = await hmacHex(secretEnv(env, "SESSION_SECRET"), "admin." + exp);
  return exp + "." + sig;
}

export async function validAdminSession(env, token) {
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot < 0) return false;
  const exp = parseInt(token.slice(0, dot), 10);
  if (!exp || exp < Date.now()) return false;
  const expected = await hmacHex(secretEnv(env, "SESSION_SECRET"), "admin." + exp);
  return token.slice(dot + 1) === expected;
}

export function adminCookie(token, maxAgeSec) {
  return ADMIN_COOKIE + "=" + token +
    "; Path=/; Max-Age=" + (maxAgeSec == null ? ADMIN_HOURS * 3600 : maxAgeSec) +
    "; HttpOnly; Secure; SameSite=Lax";
}

export function sessionCookie(token) {
  return COOKIE_NAME + "=" + token +
    "; Path=/; Max-Age=" + SESSION_DAYS * 86400 +
    "; HttpOnly; Secure; SameSite=Lax";
}

export function getCookie(request, name) {
  const m = (request.headers.get("Cookie") || "").match(
    new RegExp("(?:^|;\\s*)" + name + "=([^;]+)")
  );
  return m ? m[1] : null;
}

// 案内・結果ページの共通ラッパー（登録ページとトーンを合わせる）
export function messagePage(title, bodyHtml, status) {
  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex">
<title>放射線治療施設マップ - ${title}</title>
<style>
  body { font-family: "Inter", "Helvetica Neue", Arial, "Hiragino Kaku Gothic ProN", Meiryo, sans-serif;
         background: #fafbfc; display: flex; align-items: center; justify-content: center;
         min-height: 100vh; margin: 0; padding: 24px 12px; }
  .box { background: #fff; border: 1px solid #e5e8ec; border-radius: 12px;
         box-shadow: 0 1px 2px rgba(16,24,40,.05); padding: 34px 38px; max-width: 440px;
         animation: fadeUp .3s ease; }
  h1 { font-size: 18px; color: #1a202c; margin: 0 0 10px; }
  p { font-size: 13.5px; color: #5f6b7a; line-height: 1.8; margin: 8px 0; }
  a.btn { display: inline-block; margin-top: 14px; padding: 10px 26px; font-size: 13.5px;
          font-weight: 700; color: #fff; background: #2563eb; border-radius: 8px;
          text-decoration: none; }
  a { color: #1d4fd7; }
  @keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
</style>
</head>
<body><div class="box"><h1>${title}</h1>${bodyHtml}</div></body>
</html>`;
  return new Response(html, {
    status: status || 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// ===== /simulation 追加ゲート（共同研究者向け・許可メール＋専用パスワード）=====
// 既存のメール個別認証（rt_session）に加えて、許可リストのメールかつ
// 専用パスワードを入力した場合だけ通す。パスワードはコード直書きではなく
// SIMULATION_PASSWORD_HASH（sha256）を Pages secret に入れて比較する。

export const SIMULATION_ALLOWED_EMAILS = [
  "takeda7616@gmail.com",
  "ktakeda7616@gmail.com",
  "kjingurad@yahoo.co.jp",
];

export function isSimulationAllowedEmail(email) {
  return !!email && SIMULATION_ALLOWED_EMAILS.includes(String(email).trim().toLowerCase());
}

export async function checkSimulationPassword(env, password) {
  const hash = secretEnv(env, "SIMULATION_PASSWORD_HASH");
  if (!hash || !password) return false;
  return (await sha256hex(password)) === hash;
}

// 専用パスワードの通過状態を表すCookie。admin_session と同じ
// 「有効期限+HMAC署名」方式だが、こちらはブラウザを閉じたら消える**セッションCookie**にする
// （Max-Age を付けない）。メールログイン（rt_session）は30日記憶してよいが、
// 専用パスワードは毎回きちんと要求する、という運用のため。SIM_COOKIE_HOURS は
// セッションCookieが万一残ってしまった場合（ブラウザのセッション復元機能など）の
// 保険としての有効期限で、通常はブラウザを閉じた時点で先にCookie自体が消える。
export const SIM_COOKIE = "sim_pw_session";
const SIM_COOKIE_HOURS = 12;

export async function makeSimCookieToken(env) {
  const exp = Date.now() + SIM_COOKIE_HOURS * 3600 * 1000;
  const sig = await hmacHex(secretEnv(env, "SESSION_SECRET"), "sim." + exp);
  return exp + "." + sig;
}

export async function validSimCookieToken(env, token) {
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot < 0) return false;
  const exp = parseInt(token.slice(0, dot), 10);
  if (!exp || exp < Date.now()) return false;
  const expected = await hmacHex(secretEnv(env, "SESSION_SECRET"), "sim." + exp);
  return token.slice(dot + 1) === expected;
}

export function simCookie(token) {
  // Max-Age を付けない = セッションCookie。ブラウザを閉じると消え、次回アクセス時に
  // パスワードを再度要求する。
  return SIM_COOKIE + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Lax";
}

// ===== 相乗りアプリと閲覧ログ =====
// 認証後の入口はポータル。ここから利用者がアプリを選ぶ。
export const PORTAL_URL = "https://rt-info.org/";

// このプロジェクトが抱えるアプリ。key はログの識別子、path は配信先。
export const APPS = {
  location:   { path: "/location/",   label: "施設マップ" },
  trend:      { path: "/trend/",      label: "推移・推計" },
  simulation: { path: "/simulation/", label: "最適配置シミュレーション" },
};

// パスがどのアプリに属するか（資材も含む）。該当しなければ null。
export function appOfPath(path) {
  for (const key of Object.keys(APPS)) {
    const base = APPS[key].path;                       // "/location/"
    if (path === base || path === base.slice(0, -1) || path.startsWith(base)) return key;
  }
  return null;
}

// そのパスがアプリの入口HTMLか（資材リクエストは数えない）。
export function isAppEntry(path) {
  for (const key of Object.keys(APPS)) {
    const base = APPS[key].path;
    if (path === base || path === base.slice(0, -1) || path === base + "index.html") return key;
  }
  return null;
}

// 閲覧ログ。KV無料枠は 1日1,000書き込みのため、入口HTMLの表示だけを1件書く
// （資材リクエストごとには書かない）。滞在時間と表示リクエスト数は
// 離脱時のビーコンが log:dwell: に別途1件書く。
export async function logView(env, email, app, request) {
  if (!env.AUTH_KV || !email || !app) return;
  const now = new Date().toISOString();
  const h8 = (await sha256hex(email)).slice(0, 8);
  const rnd = Math.random().toString(36).slice(2, 6);
  await env.AUTH_KV.put(
    "log:view:" + now + ":" + h8 + ":" + app + ":" + rnd,
    JSON.stringify({
      app: app, emailHash8: h8, ts: now,
      ip: request.headers.get("CF-Connecting-IP") || "",
      ua: (request.headers.get("User-Agent") || "").slice(0, 180),
    }),
    { expirationTtl: 90 * 86400 }
  );
}
