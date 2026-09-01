// 滞在時間・表示リクエスト数の受け口。
// 入口HTMLに差し込んだスクリプトが、離脱時（visibilitychange / pagehide）に
// navigator.sendBeacon で1回だけ送る。
//
// KV無料枠は 1日1,000書き込みのため、1訪問あたりの書き込みは
//   log:view:  … 入口HTMLの表示時に middleware が1件
//   log:dwell: … 離脱時にここで1件
// の計2件に抑えている。ビーコンが届かなくても view の記録は残る。
//
// 認証は middleware が済ませている（/api/beacon はセッション確認の後を通る）。

import { sha256hex, validateSession, getCookie, COOKIE_NAME, APPS } from "../_lib.js";

const MAX_DWELL_MS = 12 * 3600 * 1000;   // 半日以上は開きっぱなしとみなし丸める

export async function onRequestPost(context) {
  const { request, env } = context;

  const session = await validateSession(env, getCookie(request, COOKIE_NAME));
  if (!session.ok || !session.email) return new Response(null, { status: 204 });

  let body = null;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(null, { status: 204 });   // 壊れた本文は黙って捨てる
  }

  const app = String(body && body.app || "");
  if (!Object.prototype.hasOwnProperty.call(APPS, app)) return new Response(null, { status: 204 });

  const dwellMs = Math.max(0, Math.min(MAX_DWELL_MS, Number(body.dwellMs) || 0));
  const reqCount = Math.max(0, Math.min(100000, Number(body.reqCount) || 0));

  const now = new Date().toISOString();
  const h8 = (await sha256hex(session.email)).slice(0, 8);
  const rnd = Math.random().toString(36).slice(2, 6);
  await env.AUTH_KV.put(
    "log:dwell:" + now + ":" + h8 + ":" + app + ":" + rnd,
    JSON.stringify({ app: app, emailHash8: h8, ts: now, dwellMs: dwellMs, reqCount: reqCount }),
    { expirationTtl: 90 * 86400 }
  );

  return new Response(null, { status: 204 });
}
