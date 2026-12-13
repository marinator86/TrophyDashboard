const escape = value => String(value ?? '').replace(/[&<>"']/g, symbol => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[symbol]);

export function assistedPage({ seconds, targets }, browserUrl) {
  const gui = URL.canParse(browserUrl ?? '') ? new URL(browserUrl) : undefined;
  const link = gui && ['http:', 'https:'].includes(gui.protocol) && !gui.username && !gui.password
    ? `<a class="button" href="${escape(gui.href)}" target="_blank" rel="noopener noreferrer">Open Chromium</a>` : '';
  const profiles = targets.map(({ label, status, detail, lastRead }) => `
    <li><h2>${escape(label)}</h2><strong>${escape(status)}</strong>
    ${detail ? `<p>${escape(detail)}</p>` : ''}
    ${lastRead ? `<p>Last import <time datetime="${escape(lastRead)}">${escape(lastRead.replace('T', ' ').slice(0, 19))} UTC</time></p>` : ''}</li>`).join('');
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="10"><title>Profile imports</title>
<style>
body{background:#f0f4f8;color:#18263a;font:16px/1.5 system-ui,sans-serif;margin:0}
main{max-width:680px;margin:48px auto;padding:0 20px}h1{font-size:2rem;margin:0 0 12px}
ul{list-style:none;padding:0;display:grid;gap:12px}li{background:white;border:1px solid #d5dfe9;border-radius:10px;padding:18px 22px}
h2{margin:0 0 6px;font-size:1.15rem}p{margin:8px 0}.button{display:inline-block;background:#174878;color:white;text-decoration:none;padding:9px 16px;border-radius:6px;margin:8px 0}
</style></head><body><main><h1>Profile imports</h1>
<p>Complete any verification in Chromium and leave the profile tabs open. An API request reads the tab when the cached snapshot is missing or at least ${seconds} seconds old.</p>
${link}
${profiles ? `<ul>${profiles}</ul>` : '<p>Set ASSISTED_PSN_ONLINE_ID or ASSISTED_STEAM_ID64 in .env to start importing.</p>'}
</main></body></html>`, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
