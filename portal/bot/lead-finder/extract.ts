const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
const ASSET = /\.(png|jpe?g|gif|svg|webp|ico|css|js)$/i;
const PLACEHOLDER_DOMAIN = /^(example\.(com|org|net)|yourdomain\.com|domain\.com|email\.com|sentry\.io)$/i;
const NO_REPLY = /^(no-?reply|do-?not-?reply|donotreply)@/i;
const FREE_MAIL = /^(gmail|yahoo|hotmail|outlook|aol|icloud|live|msn)\./i;

/** Emails found in a page, best first: same-domain addresses, then others. Placeholders, assets and no-reply are dropped. */
export function extractEmails(html: string, siteHost: string): string[] {
  const host = siteHost.toLowerCase().replace(/^www\./, "");
  const seen = new Set<string>();
  for (const m of html.matchAll(EMAIL)) {
    const email = m[0].toLowerCase();
    const domain = email.split("@")[1];
    if (ASSET.test(email) || PLACEHOLDER_DOMAIN.test(domain) || NO_REPLY.test(email)) continue;
    seen.add(email);
  }
  const rank = (e: string) => {
    const d = e.split("@")[1];
    return d === host || d.endsWith(`.${host}`) ? 0 : FREE_MAIL.test(d) ? 2 : 1;
  };
  return [...seen].sort((a, b) => rank(a) - rank(b));
}

const NAME = "([A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,2})";
const LABELLED = new RegExp(`(?:Owner|Founder|Contact|President)\\s*:?\\s+${NAME}`);

/** A person's name that the page labels as owner, founder, contact or president. */
export function extractContactName(html: string): string | undefined {
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  return LABELLED.exec(text)?.[1];
}
