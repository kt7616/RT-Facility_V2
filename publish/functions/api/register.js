// 閲覧登録API: フォーム受付 → Turnstile検証 → レート制限 → トークン発行 → メール送信
//
// 必要なシークレット:
//   TURNSTILE_SECRET : Turnstileシークレットキー
//   RESEND_API_KEY   : Resend APIキー
// バインディング:
//   AUTH_KV          : トークン・レート制限・登録台帳の保存先

import { sha256hex, messagePage, TOKEN_DAYS } from "../_lib.js";

const RL_IP_MAX_PER_HOUR = 5;    // 同一IPからの発行回数上限
const RL_EMAIL_COOLDOWN_S = 600; // 同一メールへの再送間隔（秒）

function randomToken() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function verifyTurnstile(env, token, ip) {
  const secret = String(env.TURNSTILE_SECRET || "").trim();
  if (!secret) return false;
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret: secret, response: token, remoteip: ip }),
  });
  const data = await res.json();
  return !!data.success;
}

async function sendMail(env, to, name, link) {
  const apiKey = String(env.RESEND_API_KEY || "").trim();
  const text = [
    name + " 様",
    "",
    "放射線治療施設マップの閲覧用リンクをお送りします。",
    "",
    "▼ 閲覧用リンク（有効期限: 発行から" + TOKEN_DAYS + "日）",
    link,
    "",
    "・リンクを開くと、お使いのブラウザに閲覧権限が保存されます（" + TOKEN_DAYS + "日間）。",
    "・期限が切れた場合は、登録ページから再発行できます。",
    "・このリンクの第三者への共有・転送はご遠慮ください。",
    "・お心当たりがない場合は、このメールを破棄してください。",
    "",
    "お問い合わせ: info@rt-info.org",
    "放射線治療施設マップ",
  ].join("\n");

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "放射線治療施設マップ <noreply@rt-info.org>",
      reply_to: "info@rt-info.org",
      to: [to],
      subject: "【放射線治療施設マップ】閲覧用リンクのご案内",
      text: text,
    }),
  });
  // 失敗時はResendの返す理由（ドメイン未認証・キー無効・送信上限等）をログに残す
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.text()).slice(0, 300); } catch (e) { detail = "(body read failed)"; }
    console.log("register: resend failed status=" + res.status + " body=" + detail);
  }
  return res.ok;
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";

  let form;
  try {
    form = await request.formData();
  } catch (e) {
    return messagePage("エラー", "<p>リクエストを処理できませんでした。</p>", 400);
  }

  const name = String(form.get("name") || "").trim().slice(0, 60);
  const affiliation = String(form.get("affiliation") || "").trim().slice(0, 100);
  const email = String(form.get("email") || "").trim().toLowerCase().slice(0, 254);
  const honeypot = String(form.get("contact_ref") || "").trim();
  const tsToken = String(form.get("cf-turnstile-response") || "");

  // ハニーポット（ボットはここに入力する）: 静かに成功を装う
  //
  // ただし2026-07-26、パスワードマネージャの自動入力がこの欄にメールアドレスを入れ、
  // 正規の登録が黙って握り潰される事故が発生した（利用者にはエラーが一切見えない）。
  // 欄名変更・display:none で自動入力されにくくしたうえで、なお埋まっていても
  // 中身が正規入力と同じなら「自動入力の巻き添え」とみなして通す。
  // ボット判定の本丸はTurnstileなので、この緩和による実害はない。
  const hpLower = honeypot.toLowerCase();
  const honeypotIsAutofill =
    honeypot !== "" &&
    (hpLower === email || hpLower === name.toLowerCase() || hpLower === affiliation.toLowerCase());
  if (honeypot && !honeypotIsAutofill) {
    console.log("register: rejected(honeypot) ip=" + ip + " email=" + email);
    return messagePage("送信しました", "<p>メールをご確認ください。</p>");
  }
  if (honeypotIsAutofill) {
    console.log("register: honeypot autofill ignored ip=" + ip + " email=" + email);
  }

  if (!name || !affiliation || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.log("register: rejected(validation) ip=" + ip + " email=" + email);
    return messagePage("入力エラー",
      '<p>ご氏名・ご所属・正しいメールアドレスを入力してください。</p>' +
      '<a class="btn" href="/register">登録ページへ戻る</a>', 400);
  }

  // Turnstile
  if (!(await verifyTurnstile(env, tsToken, ip))) {
    console.log("register: rejected(turnstile) ip=" + ip + " email=" + email +
      " tokenLen=" + tsToken.length);
    return messagePage("確認エラー",
      '<p>ボット確認に失敗しました。お手数ですが再度お試しください。</p>' +
      '<a class="btn" href="/register">登録ページへ戻る</a>', 400);
  }

  // レート制限: IP毎
  const ipKey = "rl:ip:" + (await sha256hex(ip));
  const ipCount = parseInt((await env.AUTH_KV.get(ipKey)) || "0", 10);
  if (ipCount >= RL_IP_MAX_PER_HOUR) {
    console.log("register: rejected(rate-limit-ip) ip=" + ip + " count=" + ipCount);
    return messagePage("送信制限",
      "<p>短時間に多数のリクエストがありました。しばらく時間をおいてお試しください。</p>", 429);
  }
  // レート制限: メール毎（再送間隔）
  const emKey = "rl:em:" + (await sha256hex(email));
  if (await env.AUTH_KV.get(emKey)) {
    console.log("register: rejected(cooldown-email) ip=" + ip + " email=" + email);
    return messagePage("送信済みです",
      "<p>このメールアドレスには最近リンクを送信済みです。メールをご確認のうえ、届いていない場合は10分ほどおいて再度お試しください。</p>");
  }

  // トークン発行（KVにはハッシュのみ保存）
  const token = randomToken();
  const tokenHash = await sha256hex(token);
  const now = new Date().toISOString();
  await env.AUTH_KV.put(
    "tok:" + tokenHash,
    JSON.stringify({ email: email, name: name, affiliation: affiliation, created: now }),
    { expirationTtl: TOKEN_DAYS * 86400 }
  );

  // 登録台帳（発行記録・恒久保存）
  await env.AUTH_KV.put(
    "reg:" + now + ":" + tokenHash.slice(0, 8),
    JSON.stringify({ email: email, name: name, affiliation: affiliation, ip: ip, ua: request.headers.get("User-Agent") || "" })
  );

  // レート制限カウンタ更新
  await env.AUTH_KV.put(ipKey, String(ipCount + 1), { expirationTtl: 3600 });
  await env.AUTH_KV.put(emKey, "1", { expirationTtl: RL_EMAIL_COOLDOWN_S });

  // メール送信
  const link = new URL(request.url).origin + "/auth?t=" + token;
  const sent = await sendMail(env, email, name, link);
  if (!sent) {
    console.log("register: mail send error ip=" + ip + " email=" + email);
    return messagePage("送信エラー",
      "<p>メールの送信に失敗しました。時間をおいて再度お試しいただくか、info@rt-info.org までご連絡ください。</p>", 500);
  }

  console.log("register: sent ip=" + ip + " email=" + email);
  return messagePage("送信しました",
    "<p><b>" + email.replace(/</g, "&lt;") + "</b> 宛に閲覧用リンクをお送りしました。メールをご確認ください。</p>" +
    "<p>届かない場合は迷惑メールフォルダをご確認ください（送信元: noreply@rt-info.org）。</p>");
}
