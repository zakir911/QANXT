/**
 * A test mailbox the application under test sends its email to.
 *
 * Teams testing an application point its SMTP at a mail catcher in the test environment; Mailpit
 * and MailHog are the two in common use. This reads what arrived through their HTTP APIs, so a
 * check can ask what the application sent: the reset link, the verification link, the notice.
 *
 * The mailbox is the operator's own infrastructure, named in the worker's configuration
 * (QANXT_INBOX_URL), not the application under test, so it is read with a plain request and not
 * through the scope guard, which governs what is sent to the application.
 */

const json = async (url) => {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
};

/** The links in an email body, HTML or text, with entities undone. */
export function linksIn(body) {
  const text = String(body ?? '').replace(/&amp;/g, '&');
  const found = new Set();
  for (const m of text.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) found.add(m[1]);
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s"'<>)]+/gi)) found.add(m[0]);
  return [...found].filter(u => /^https?:\/\//i.test(u));
}

/**
 * An inbox over Mailpit (`/api/v1/messages`) or MailHog (`/api/v2/messages`), whichever answers.
 * Each message comes back as { id, to: [addresses], subject, at: Date, body }.
 */
export function mailCatcher(baseUrl) {
  const base = String(baseUrl).replace(/\/+$/, '');
  let kind = null;
  const detect = async () => {
    if (kind) return kind;
    try { await json(`${base}/api/v1/messages?limit=1`); kind = 'mailpit'; return kind; } catch { /* not Mailpit */ }
    await json(`${base}/api/v2/messages?limit=1`); kind = 'mailhog';
    return kind;
  };
  return {
    async messages({ to = null, since = 0 } = {}) {
      const k = await detect();
      // A message with no recipient (BCC only, or a malformed one) is simply not this person's: it must
      // not make the whole mailbox unreadable, which is what reading `.toLowerCase()` off null did.
      const want = m => (!to || m.to.some(a => typeof a === 'string' && a.toLowerCase() === to.toLowerCase())) && m.at.getTime() >= since;
      if (k === 'mailpit') {
        const list = await json(`${base}/api/v1/messages?limit=50`);
        const out = [];
        for (const m of list.messages ?? []) {
          const head = { id: m.ID, to: (m.To ?? []).map(a => a.Address), subject: m.Subject ?? '', at: new Date(m.Created),
            // Everyone the message went to, copies included: an address added by an injected Bcc is in none of the To fields.
            recipients: [...(m.To ?? []), ...(m.Cc ?? []), ...(m.Bcc ?? [])].map(a => a.Address).filter(Boolean) };
          if (!want(head)) continue;
          const full = await json(`${base}/api/v1/message/${encodeURIComponent(m.ID)}`);
          out.push({ ...head, body: `${full.HTML ?? ''}\n${full.Text ?? ''}` });
        }
        return out;
      }
      const list = await json(`${base}/api/v2/messages?limit=50`);
      return (list.items ?? []).map(m => ({
        id: m.ID, to: (m.To ?? []).map(a => `${a.Mailbox}@${a.Domain}`),
        recipients: [...new Set([...(m.To ?? []).map(a => `${a.Mailbox}@${a.Domain}`), ...(m.Raw?.To ?? [])])],
        subject: m.Content?.Headers?.Subject?.[0] ?? '', at: new Date(m.Created), body: m.Content?.Body ?? ''
      })).filter(want);
    },
    /** Wait for the newest message to an address after `since`, up to `timeoutMs`. */
    async waitFor({ to, since, timeoutMs = 15000, pollMs = 500 }) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const found = (await this.messages({ to, since })).sort((a, b) => b.at - a.at)[0];
        if (found) return found;
        if (Date.now() >= end) return null;
        await new Promise(r => setTimeout(r, pollMs));
      }
    }
  };
}
