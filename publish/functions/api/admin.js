// /api/admin : 管理ページの操作（ログイン・失効・失効解除・ログアウト）
// 認証: ADMIN_HASH（管理パスワードのSHA-256）。成功で admin_session Cookie発行。

import {
  sha256hex, secretEnv, getCookie,
  ADMIN_COOKIE, makeAdminSession, validAdminSession, adminCookie,
} from "../_lib.js";

function redirect(location, cookie) {
  const headers = { "Location": location, "Cache-Control": "no-store" };
  if (cookie) headers["Set-Cookie"] = cookie;
  return new Response(null, { status: 303, headers: headers });
}

// GET /api/admin?action=logout
export async function onRequestGet(context) {
  const { request } = context;
  const action = new URL(request.url).searchParams.get("action");
  if (action === "logout") {
    return redirect("/admin", ADMIN_COOKIE + "=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
  }
  return redirect("/admin");
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let form;
  try {
    form = await request.formData();
  } catch (e) {
    return redirect("/admin");
  }
  const action = String(form.get("action") || "");

  // ログインは管理セッション不要
  if (action === "login") {
    const pw = String(form.get("pw") || "");
    const adminHash = secretEnv(env, "ADMIN_HASH");
    if (pw && adminHash && (await sha256hex(pw)) === adminHash) {
      const token = await makeAdminSession(env);
      return redirect("/admin", adminCookie(token));
    }
    // 失敗時はログインページ（admin.js が 401 で表示）へ
    return redirect("/admin");
  }

  // 以降は管理セッション必須
  const ok = await validAdminSession(env, getCookie(request, ADMIN_COOKIE));
  if (!ok) return redirect("/admin");

  const email = String(form.get("email") || "").trim().toLowerCase();
  if (email && (action === "revoke" || action === "unrevoke")) {
    const key = "revoke:" + (await sha256hex(email));
    if (action === "revoke") {
      await env.AUTH_KV.put(key, new Date().toISOString());
    } else {
      await env.AUTH_KV.delete(key);
    }
  }
  return redirect("/admin");
}
