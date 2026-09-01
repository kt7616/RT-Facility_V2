// 管理ページ /admin : 管理者パスワードで保護。
// 登録台帳・閲覧ログの集計表示と、メール単位の失効操作。
//
// 認証: ADMIN_HASH シークレット（管理パスワードのSHA-256）。
// 管理セッションは admin_session Cookie（HMAC署名・v2形式のadmin版・1日）。

import { sha256hex, getCookie, ADMIN_COOKIE, validAdminSession, APPS } from "./_lib.js";

function page(bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex">
<title>放射線治療施設マップ - 管理</title>
<style>
  :root { --ink:#1a202c; --sub:#5f6b7a; --mute:#94a0ae; --line:#e5e8ec; --accent:#2563eb; --accent-ink:#1d4fd7; --accent-weak:#eff4ff; --danger:#c0392b; }
  * { box-sizing: border-box; }
  body { font-family: "Inter","Helvetica Neue",Arial,"Hiragino Kaku Gothic ProN",Meiryo,sans-serif;
         background:#fafbfc; color:var(--ink); margin:0; padding:24px; font-size:13.5px; }
  h1 { font-size:18px; margin:0 0 4px; }
  .sub { color:var(--sub); font-size:12px; margin:0 0 20px; }
  .cards { display:flex; gap:12px; flex-wrap:wrap; margin-bottom:22px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:12px; padding:14px 18px; min-width:150px; box-shadow:0 1px 2px rgba(16,24,40,.05); }
  .card .k { font-size:11px; color:var(--mute); font-weight:600; }
  .card .v { font-size:26px; font-weight:700; letter-spacing:-.02em; font-variant-numeric:tabular-nums; }
  h2 { font-size:14px; margin:24px 0 10px; }
  table { border-collapse:collapse; width:100%; background:#fff; border:1px solid var(--line); border-radius:12px; overflow:hidden; font-size:12.5px; }
  th { background:#fff; color:var(--mute); text-align:left; padding:9px 12px; border-bottom:2px solid var(--line); font-size:11px; letter-spacing:.03em; }
  td { padding:8px 12px; border-bottom:1px solid #eef1f4; }
  tbody tr:hover { background:var(--accent-weak); }
  td.num { text-align:right; font-variant-numeric:tabular-nums; }
  .revoked { color:var(--danger); font-weight:600; }
  .btn { padding:4px 12px; font-size:12px; font-weight:600; border-radius:6px; border:1px solid var(--line); background:#fff; color:var(--sub); cursor:pointer; }
  .btn.danger { color:var(--danger); border-color:#e8c4be; }
  .btn.danger:hover { background:#fbeeec; }
  .btn.ok { color:#2e7d5b; border-color:#c4e3d3; }
  form.inline { display:inline; }
  .login { max-width:380px; margin:60px auto; background:#fff; border:1px solid var(--line); border-radius:12px; padding:32px 36px; box-shadow:0 1px 2px rgba(16,24,40,.05); }
  .login h1 { margin-bottom:12px; }
  .login input { width:100%; padding:10px 12px; font-size:14px; border:1px solid var(--line); border-radius:8px; margin:10px 0; }
  .login button { width:100%; padding:10px; font-size:14px; font-weight:700; color:#fff; background:var(--accent); border:none; border-radius:8px; cursor:pointer; }
  .err { color:var(--danger); font-size:12.5px; }
  .muted { color:var(--mute); font-size:11.5px; }
  /* 登録URL + QR */
  .reg-card { display:flex; gap:20px; align-items:center; background:#fff; border:1px solid var(--line);
              border-radius:12px; padding:16px 18px; margin-bottom:22px; box-shadow:0 1px 2px rgba(16,24,40,.05); flex-wrap:wrap; }
  .reg-card .qr { width:120px; height:120px; flex:none; cursor:zoom-in; border:1px solid var(--line); border-radius:8px; padding:6px; background:#fff; }
  .reg-card .qr img, .reg-card .qr canvas { width:100%; height:100%; display:block; }
  .reg-info { min-width:240px; flex:1; }
  .reg-info .lbl { font-size:11px; color:var(--mute); font-weight:700; letter-spacing:.06em; }
  .reg-url { display:flex; gap:8px; align-items:center; margin:6px 0 4px; flex-wrap:wrap; }
  .reg-url code { font-size:14px; color:var(--accent-ink); background:var(--accent-weak); padding:5px 10px; border-radius:6px; word-break:break-all; }
  .reg-url a.open { font-size:12px; color:var(--accent-ink); }
  /* 拡大時は背景の統計情報が透けないよう不透明な白で覆う */
  .qr-modal { position:fixed; inset:0; background:#fff; display:none; align-items:center; justify-content:center; z-index:50; cursor:zoom-out; }
  .qr-modal.open { display:flex; }
  .qr-modal .inner { background:#fff; border-radius:14px; padding:24px; text-align:center; }
  .qr-modal .inner .big { width:min(80vw,80vh,460px); height:min(80vw,80vh,460px); margin:0 auto; }
  .qr-modal .inner .big img, .qr-modal .inner .big canvas { width:100%; height:100%; }
  .qr-modal .inner p { margin:14px 0 4px; font-size:14px; color:var(--ink); word-break:break-all; }
  .qr-modal .inner .hint { font-size:12px; color:var(--mute); }
</style>
</head>
<body>${bodyHtml}</body>
</html>`;
}

function loginBody(message) {
  return `<div class="login">
  <h1>管理ページ</h1>
  <p class="sub">管理パスワードを入力してください。</p>
  ${message ? '<p class="err">' + message + "</p>" : ""}
  <form method="POST" action="/api/admin">
    <input type="hidden" name="action" value="login">
    <input type="password" name="pw" placeholder="管理パスワード" autofocus autocomplete="current-password">
    <button type="submit">ログイン</button>
  </form>
</div>`;
}

function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function listAll(env, prefix) {
  const out = [];
  let cursor;
  do {
    const res = await env.AUTH_KV.list({ prefix: prefix, cursor: cursor });
    out.push(...res.keys);
    cursor = res.list_complete ? null : res.cursor;
  } while (cursor);
  return out;
}

function fmtDwell(ms) {
  if (!ms) return "-";
  const s = Math.round(ms / 1000);
  if (s < 60) return s + "秒";
  const m = Math.floor(s / 60);
  return m < 60 ? m + "分" + (s % 60) + "秒" : Math.floor(m / 60) + "時間" + (m % 60) + "分";
}

async function dashboard(env, origin) {
  const appKeys = Object.keys(APPS);

  // 登録台帳
  const regKeys = await listAll(env, "reg:");
  const regs = [];
  for (const k of regKeys) {
    const v = await env.AUTH_KV.get(k.name, "json");
    if (v) regs.push({ time: k.name.split(":")[1] || "", ...v });
  }
  regs.sort((a, b) => (a.time < b.time ? 1 : -1));

  const revKeys = await listAll(env, "revoke:");
  const revokedHashes = new Set(revKeys.map((k) => k.name.slice("revoke:".length)));

  // 認証リンクのクリック（従来の「閲覧回数」）
  const authKeys = await listAll(env, "log:auth:");
  const authByHash = {};
  for (const k of authKeys) {
    const h = k.name.split(":").pop();
    authByHash[h] = (authByHash[h] || 0) + 1;
  }

  // アプリ別の表示回数と最終アクセス日時。キー名だけで分かるので値の取得は不要（読み取り節約）。
  //   log:view:<iso>:<hash8>:<app>:<rnd>
  const viewKeys = await listAll(env, "log:view:");
  const viewBy = {};                       // hash8 -> { app: 回数 }
  const viewTotal = {};                    // app -> 回数
  const lastViewBy = {};                   // hash8 -> ISO文字列（最新）
  for (const k of viewKeys) {
    const parts = k.name.split(":");
    const app = parts[parts.length - 2], h8 = parts[parts.length - 3];
    if (!appKeys.includes(app)) continue;
    (viewBy[h8] = viewBy[h8] || {})[app] = (viewBy[h8][app] || 0) + 1;
    viewTotal[app] = (viewTotal[app] || 0) + 1;
    // ISO8601（常に同じ桁数・ゼロ埋め）なので文字列比較のままで新旧が判定できる
    const iso = k.name.slice("log:view:".length, "log:view:".length + 24);
    if (!lastViewBy[h8] || iso > lastViewBy[h8]) lastViewBy[h8] = iso;
  }

  // 滞在時間・表示リクエスト数（離脱ビーコン）。こちらは値の中身が要る。
  const dwellKeys = await listAll(env, "log:dwell:");
  const dwellBy = {};                       // hash8 -> { app: {ms, reqs, n} }
  const dwellTotal = {};                    // app -> {ms, reqs, n}
  for (const k of dwellKeys) {
    const v = await env.AUTH_KV.get(k.name, "json");
    if (!v || !appKeys.includes(v.app)) continue;
    const a = ((dwellBy[v.emailHash8] = dwellBy[v.emailHash8] || {})[v.app] =
      dwellBy[v.emailHash8][v.app] || { ms: 0, reqs: 0, n: 0 });
    a.ms += v.dwellMs || 0; a.reqs += v.reqCount || 0; a.n += 1;
    const g = (dwellTotal[v.app] = dwellTotal[v.app] || { ms: 0, reqs: 0, n: 0 });
    g.ms += v.dwellMs || 0; g.reqs += v.reqCount || 0; g.n += 1;
  }

  let rows = "";
  for (const r of regs) {
    const eh = await sha256hex(r.email);
    const h8 = eh.slice(0, 8);
    const isRev = revokedHashes.has(eh);
    let appCells = "";
    for (const a of appKeys) {
      const n = (viewBy[h8] && viewBy[h8][a]) || 0;
      const d = (dwellBy[h8] && dwellBy[h8][a]) || null;
      appCells += `<td class="num">${n}</td>` +
                  `<td class="num muted">${d ? fmtDwell(d.ms) : "-"}</td>` +
                  `<td class="num muted">${d ? d.reqs : "-"}</td>`;
    }
    const lastView = lastViewBy[h8];
    rows += `<tr>
      <td>${esc(r.time).replace("T", " ").replace(/\..*/, "")}</td>
      <td>${esc(r.name)}${isRev ? ' <span class="revoked">（失効中）</span>' : ""}</td>
      <td>${esc(r.affiliation)}</td>
      <td>${esc(r.email)}</td>
      <td class="num">${authByHash[h8] || 0}</td>
      <td class="muted">${lastView ? esc(lastView).replace("T", " ").replace(/\..*/, "") : "-"}</td>
      ${appCells}
      <td>${isRev
        ? `<form class="inline" method="POST" action="/api/admin"><input type="hidden" name="action" value="unrevoke"><input type="hidden" name="email" value="${esc(r.email)}"><button class="btn ok">失効解除</button></form>`
        : `<form class="inline" method="POST" action="/api/admin" onsubmit="return confirm('${esc(r.email)} の閲覧を失効させますか？')"><input type="hidden" name="action" value="revoke"><input type="hidden" name="email" value="${esc(r.email)}"><button class="btn danger">失効</button></form>`}
      </td>
    </tr>`;
  }

  const uniqueViewers = new Set([...Object.keys(authByHash), ...Object.keys(viewBy)]).size;
  const regUrl = origin + "/register";

  let appCards = "";
  for (const a of appKeys) {
    const g = dwellTotal[a];
    appCards += `<div class="card">
      <div class="k">${esc(APPS[a].label)} 表示</div>
      <div class="v">${viewTotal[a] || 0}</div>
      <div class="muted">平均滞在 ${g && g.n ? fmtDwell(g.ms / g.n) : "-"} ／ 平均${g && g.n ? Math.round(g.reqs / g.n) : "-"}req</div>
    </div>`;
  }
  const appHeads = appKeys.map((a) =>
    `<th colspan="3" style="text-align:center;border-left:1px solid var(--line)">${esc(APPS[a].label)}</th>`).join("");
  const appSubHeads = appKeys.map(() =>
    '<th style="text-align:right;border-left:1px solid var(--line)">表示</th><th style="text-align:right">滞在</th><th style="text-align:right">req</th>').join("");

  return page(`
  <h1>管理ページ</h1>
  <p class="sub">rt-info.org ・ 閲覧登録とアプリ別アクセスの状況</p>
  <div class="reg-card">
    <div class="qr" id="qrSmall" title="タップで拡大"></div>
    <div class="reg-info">
      <div class="lbl">閲覧登録ページ（配布用URL・QR）</div>
      <div class="reg-url">
        <code id="regUrl">${esc(regUrl)}</code>
        <button class="btn" onclick="navigator.clipboard.writeText('${esc(regUrl)}');this.textContent='コピー済み'">URLをコピー</button>
        <a class="open" href="${esc(regUrl)}" target="_blank" rel="noopener">開く ↗</a>
      </div>
      <p class="muted">このURL／QRを学会等で配布すると、閲覧希望者が登録して閲覧用リンクをメールで受け取れます。QRをタップすると拡大表示します。</p>
    </div>
  </div>
  <div class="qr-modal" id="qrModal"><div class="inner"><div class="big" id="qrBig"></div><p>${esc(regUrl)}</p><p class="hint">画面のどこかをクリック／タップで閉じます</p></div></div>
  <div class="cards">
    <div class="card"><div class="k">登録者数</div><div class="v">${regs.length}</div></div>
    <div class="card"><div class="k">失効中</div><div class="v">${revokedHashes.size}</div></div>
    <div class="card"><div class="k">認証リンク使用</div><div class="v">${authKeys.length}</div></div>
    <div class="card"><div class="k">閲覧した人数（概算）</div><div class="v">${uniqueViewers}</div></div>
    ${appCards}
  </div>
  <h2>登録者一覧</h2>
  <table>
    <thead>
      <tr><th colspan="6"></th>${appHeads}<th></th></tr>
      <tr><th>登録日時</th><th>氏名</th><th>所属</th><th>メール</th><th style="text-align:right">認証</th><th>最終アクセス</th>${appSubHeads}<th>操作</th></tr>
    </thead>
    <tbody>${rows || '<tr><td colspan="' + (7 + appKeys.length * 3) + '" class="muted">登録はまだありません。</td></tr>'}</tbody>
  </table>
  <p class="muted">「認証」はメール認証リンクへのアクセス数。「最終アクセス」はいずれかのアプリの入口を最後に開いた日時。「表示」は各アプリの入口を開いた回数（資材リクエストは含めない）。
  「滞在」「req」はページを離れるときに送られる計測値の合計で、ブラウザを強制終了した場合などは届きません。いずれも90日分。</p>
  <p class="muted" style="margin-top:16px"><a href="/api/admin?action=logout" style="color:var(--accent-ink)">ログアウト</a></p>
  <script src="https://unpkg.com/qrcode-generator@1.4.4/qrcode.js"></script>
  <script>
    (function(){
      var url = ${JSON.stringify(regUrl)};
      function render(el, cell){
        if (typeof qrcode === "undefined") { el.textContent = "QR生成失敗"; return; }
        var qr = qrcode(0, "M"); qr.addData(url); qr.make();
        el.innerHTML = qr.createImgTag(cell, 0);
        var img = el.querySelector("img"); if (img) { img.style.width="100%"; img.style.height="100%"; }
      }
      render(document.getElementById("qrSmall"), 4);
      render(document.getElementById("qrBig"), 10);
      var modal = document.getElementById("qrModal");
      document.getElementById("qrSmall").addEventListener("click", function(){ modal.classList.add("open"); });
      modal.addEventListener("click", function(){ modal.classList.remove("open"); });
    })();
  </script>
`);
}

function html(body, status, extraHeaders) {
  return new Response(body, {
    status: status || 200,
    headers: Object.assign(
      { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      extraHeaders || {}
    ),
  });
}

// GET /admin : 管理セッションがあればダッシュボード、なければログイン
export async function onRequestGet(context) {
  const { request, env } = context;
  const ok = await validAdminSession(env, getCookie(request, ADMIN_COOKIE));
  if (!ok) return html(page(loginBody("")), 401);
  return html(await dashboard(env, new URL(request.url).origin));
}
