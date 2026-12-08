const EMAIL = /[a-z0-9._+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
const ASSET = /\.(png|jpe?g|gif|svg|webp|ico|css|js)$/i;
const PLACEHOLDER_DOMAIN = /^(example\.(com|org|net)|yourdomain\.com|domain\.com|email\.com|sentry\.io)$/i;
const NO_REPLY = /^(no-?reply|do-?not-?reply|donotreply)@/i;
const FREE_MAIL = /^(gmail|yahoo|hotmail|outlook|aol|icloud|live|msn)\./i;

const JUNK_DOMAIN = /(^|\.)(sentry\.io|wixpress\.com)$/i;
const HEX_LOCAL = /^[0-9a-f]{16,}$/i;

/** Undoes URL-encoding (%20) and JSON escapes (\u003e) so they don't end up glued to an address. */
function decode(html: string): string {
  return html
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** True when the address is on the business's own domain (or a subdomain of it). */
export function isSameDomain(email: string, siteHost: string): boolean {
  const host = siteHost.toLowerCase().replace(/^www\./, "");
  const d = email.split("@")[1];
  return d === host || d.endsWith(`.${host}`);
}

/** Emails found in a page, best first: same-domain addresses, then others. Placeholders, assets and no-reply are dropped. */
export function extractEmails(html: string, siteHost: string): string[] {
  const seen = new Set<string>();
  for (const m of decode(html).matchAll(EMAIL)) {
    const email = m[0].toLowerCase();
    const [local, domain] = email.split("@");
    if (ASSET.test(email) || PLACEHOLDER_DOMAIN.test(domain) || JUNK_DOMAIN.test(domain) || HEX_LOCAL.test(local) || NO_REPLY.test(email)) continue;
    seen.add(email);
  }
  const rank = (e: string) => {
    return isSameDomain(e, siteHost) ? 0 : FREE_MAIL.test(e.split("@")[1]) ? 2 : 1;
  };
  return [...seen].sort((a, b) => rank(a) - rank(b));
}

const NAME = "([A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,2})";
const LABELLED = new RegExp(`\\b(?:Owner|Founder|Contact|President)\\b\\s*:?\\s+${NAME}`, "g");
/** First words that mean the "name" is really navigation or marketing text ("Contact Us Today"). */
const NOT_A_NAME = /^(Us|Our|Info|Information|Form|Page|Details|Now|Today|Free|The|For|Operated|Owned|Support|Sales|Team|Number|Email|Phone)$/;

/** A person's name that the page labels as owner, founder, contact or president. */
export function extractContactName(html: string): string | undefined {
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const m of text.matchAll(LABELLED)) if (!NOT_A_NAME.test(m[1].split(" ")[0])) return m[1];
  return undefined;
}
