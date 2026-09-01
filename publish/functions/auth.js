// 閲覧用リンクの検証: /auth?t=<token> → セッションCookie発行 → ポータルへ
// （複数アプリがあるため、どれを見るかは rt-info.org で選んでもらう）

import { sha256hex, makeSessionV2, sessionCookie, messagePage, PORTAL_URL } from "./_lib.js";

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const token = String(url.searchParams.get("t") || "").trim();

  if (!/^[0-9a-f]{32}$/.test(token)) {
    return messagePage("無効なリンク",
      '<p>リンクの形式が正しくありません。</p>' +
      '<a class="btn" href="/register">登録ページへ</a>', 400);
  }

  let rec = null;
  try {
    rec = await env.AUTH_KV.get("tok:" + (await sha256hex(token)), "json");
  } catch (e) {
    rec = null; // 破損した値は無効トークン扱い
  }
  if (!rec || !rec.email) {
    return messagePage("リンクの有効期限切れ",
      "<p>この閲覧用リンクは有効期限切れか、無効化されています。</p>" +
      "<p>お手数ですが、登録ページから再発行してください。</p>" +
      '<a class="btn" href="/register">再発行（登録ページへ）</a>', 410);
  }

  // 利用ログ（90日保持）
  const now = new Date().toISOString();
  await env.AUTH_KV.put(
    "log:auth:" + now + ":" + (await sha256hex(rec.email)).slice(0, 8),
    JSON.stringify({ email: rec.email, ip: request.headers.get("CF-Connecting-IP") || "", ua: request.headers.get("User-Agent") || "" }),
    { expirationTtl: 90 * 86400 }
  );

  const session = await makeSessionV2(env, rec.email);
  return new Response(null, {
    status: 302,
    headers: {
      "Location": PORTAL_URL,
      "Set-Cookie": sessionCookie(session),
      "Cache-Control": "no-store",
    },
  });
}
