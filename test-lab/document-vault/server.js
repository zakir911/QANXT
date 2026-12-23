/**
 * Document Vault: a lab target written to its ground truth (target.json) to measure path
 * traversal and XML entity expansion. Each defect has a twin beside it that does the same job
 * correctly, so a finding on the twin is a false positive.
 *
 *   DV_D01  /download?file=   joins the name to the documents folder without confining it
 *   control /preview?file=    the same documents, confined to the folder
 *   DV_D02  POST /api/import  expands entities declared in the document's own DOCTYPE
 *   control POST /api/import/strict  refuses any document carrying a DOCTYPE
 *   DV_D03  /admin/comments   shows each stored comment to the administrator unencoded
 *   control /comments         the editor's own list encodes it
 *
 * Deliberately vulnerable. Listens on loopback only.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 4970);
const DOCS = path.join(__dirname, 'documents');
const USERS = new Map([['r.osei', { password: 'Vault!2026', role: 'editor' }], ['a.mensah', { password: 'Vault!2026', role: 'admin' }]]);
let sessions = new Map();
let imported = [];
let comments = [];

const page = (title, body, admin = false) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · Document Vault</title></head>
<body><header><nav><a href="/">Home</a> <a href="/documents">Documents</a> <a href="/import">Import</a> <a href="/comments">Comments</a>${admin ? ' <a href="/admin/comments">Review comments</a>' : ''} <form method="post" action="/logout" style="display:inline"><button>Sign out</button></form></nav></header>
<main><h1>${title}</h1>${body}</main></body></html>`;
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** A deliberately small XML reader: internal entities from the DOCTYPE, then every text node. */
function readManifest(xml, { allowDoctype }) {
  const doctype = /<!DOCTYPE[^[>]*(\[([\s\S]*?)\])?\s*>/i.exec(xml);
  if (doctype && !allowDoctype) return { error: 'A document type declaration is not accepted.' };
  const entities = {};
  if (doctype?.[2]) for (const m of doctype[2].matchAll(/<!ENTITY\s+(\w+)\s+"([^"]*)"\s*>/g)) entities[m[1]] = m[2];
  let body = xml.replace(/<\?xml[^>]*\?>/, '').replace(doctype?.[0] ?? '', '');
  body = body.replace(/&(\w+);/g, (all, name) => (name in entities ? entities[name] : all));
  const texts = [...body.matchAll(/>([^<]+)</g)].map(m => m[1].trim()).filter(Boolean);
  if (!/<\w/.test(body)) return { error: 'That is not an XML document.' };
  return { texts };
}

function serveFile(res, file, confined) {
  if (!file) return send(res, 400, page('Download', '<p>Name a file.</p>'));
  const full = path.join(DOCS, file);
  if (confined && !full.startsWith(DOCS + path.sep)) return send(res, 400, page('Download', '<p>That name is not allowed.</p>'));
  fs.readFile(full, (err, data) => {
    if (err) return send(res, 404, page('Not found', `<p>No document is called ${escape(file)}.</p>`));
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end(data);
  });
}
const send = (res, status, html, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(html); };

http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
  req.on('end', () => {
    // Parsed against the origin as a string, so an odd path such as `//` is a path and not a host.
    let u;
    try { u = new URL(`http://127.0.0.1:${PORT}${req.url.startsWith('/') ? '' : '/'}${req.url}`); } catch { res.writeHead(400); return res.end('bad request'); }
    if (process.env.VAULT_LOG) console.log(new Date().toISOString(), req.method, u.pathname + u.search, (req.headers.cookie ?? '').includes('vault_sid') ? 'with-session' : 'no-session');
    if (u.pathname === '/health') return send(res, 200, 'ok');
    if (u.pathname === '/__reset') { sessions = new Map(); imported = []; comments = []; return send(res, 200, 'reset'); }
    if (u.pathname === '/login' && req.method === 'GET') {
      return send(res, 200, page('Sign in', '<form method="post" action="/login"><label>Username <input name="username" autocomplete="username"></label> <label>Password <input type="password" name="password" autocomplete="current-password"></label> <button>Sign in</button></form>'));
    }
    if (u.pathname === '/login' && req.method === 'POST') {
      const f = new URLSearchParams(body);
      const user = USERS.get(f.get('username') ?? '');
      if (!user || user.password !== f.get('password')) return send(res, 401, page('Sign in', '<p>Those details are not right.</p><p><a href="/login">Try again</a></p>'));
      const sid = crypto.randomBytes(18).toString('hex'); sessions.set(sid, f.get('username'));
      return send(res, 303, '', { location: '/documents', 'set-cookie': `vault_sid=${sid}; Path=/; HttpOnly; SameSite=Lax` });
    }
    const who = sessions.get(/vault_sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1]);
    if (!who) return u.pathname.startsWith('/api/') ? (res.writeHead(401, { 'content-type': 'application/json' }), res.end('{"error":"sign in"}')) : send(res, 303, '', { location: '/login' });
    const admin = USERS.get(who)?.role === 'admin';
    // Comments. The paired control: the editor's own screen encodes each comment.
    if (u.pathname === '/comments' && req.method === 'POST') {
      const text = new URLSearchParams(body).get('comment') ?? '';
      if (!text.trim()) return send(res, 400, page('Comments', '<p>Write a comment.</p>', admin));
      comments.push({ by: who, text });
      return send(res, 303, '', { location: '/comments' });
    }
    if (u.pathname === '/comments') {
      return send(res, 200, page('Comments', `<form method="post" action="/comments"><label>Comment <textarea name="comment" rows="3"></textarea></label> <button>Leave comment</button></form>`
        + `<ul>${comments.filter(c => c.by === who).map(c => `<li>${escape(c.text)}</li>`).join('')}</ul>`, admin));
    }
    // DEFECT DV_D03: the administrator's review screen writes each comment out as it was typed.
    if (u.pathname === '/admin/comments') {
      if (!admin) return send(res, 403, page('Not allowed', '<p>Only the administrator reviews comments.</p>'));
      return send(res, 200, page('Review comments', `<table><tr><th>By</th><th>Comment</th></tr>${comments.map(c => `<tr><td>${escape(c.by)}</td><td>${c.text}</td></tr>`).join('')}</table>`, true));
    }
    if (u.pathname === '/logout') { sessions.delete(/vault_sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1]); return send(res, 303, '', { location: '/login' }); }
    if (u.pathname === '/') return send(res, 200, page('Home', `<p>Signed in as ${escape(who)}.</p><p><a href="/documents">The team's documents</a></p>`, admin));
    if (u.pathname === '/documents') {
      const rows = fs.readdirSync(DOCS).sort().map(n => `<li>${escape(n)}: <a href="/download?file=${encodeURIComponent(n)}">Download</a> · <a href="/preview?file=${encodeURIComponent(n)}">Preview</a></li>`).join('');
      return send(res, 200, page('Documents', `<ul>${rows}</ul><h2>Imported</h2><ul>${imported.map(t => `<li>${escape(t)}</li>`).join('')}</ul>`));
    }
    if (u.pathname === '/download') return serveFile(res, u.searchParams.get('file'), false);
    if (u.pathname === '/preview') return serveFile(res, u.searchParams.get('file'), true);
    if (u.pathname === '/import' && req.method === 'GET') {
      const form = (action, label) => `<form method="post" action="${action}"><label>${label} <textarea name="manifest" rows="4"><documents><title>Leave policy</title></documents></textarea></label> <button>Import</button></form>`;
      return send(res, 200, page('Import', form('/api/import', 'Manifest') + form('/api/import/strict', 'Manifest (checked)')));
    }
    if ((u.pathname === '/api/import' || u.pathname === '/api/import/strict') && req.method === 'POST') {
      const xml = /xml/i.test(req.headers['content-type'] ?? '') ? body : new URLSearchParams(body).get('manifest') ?? '';
      const r = readManifest(xml, { allowDoctype: u.pathname === '/api/import' });
      res.writeHead(r.error ? 400 : 200, { 'content-type': 'application/json' });
      if (!r.error) imported.push(...r.texts);
      return res.end(JSON.stringify(r.error ? { error: r.error } : { imported: r.texts }));
    }
    send(res, 404, page('Not found', '<p>There is nothing at that address.</p>'));
  });
}).listen(PORT, '127.0.0.1', () => console.log(`document-vault on http://127.0.0.1:${PORT}/`));
