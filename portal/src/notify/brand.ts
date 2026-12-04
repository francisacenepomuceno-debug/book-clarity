/** Puts the Book Clarity logo at the top of an outgoing email. Safe to call twice. */
const MARKER = "<!--bc-logo-->";

export function logoUrl(): string {
  const base = (process.env.PORTAL_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  return `${base}/brand/book-clarity-logo.png`;
}

export function withLogo(html: string): string {
  if (html.includes(MARKER)) return html;
  const img = `${MARKER}<div style="max-width:560px;margin:0 0 18px"><img src="${logoUrl()}" alt="Book Clarity" width="200" height="54" style="display:block;border:0;outline:none;height:auto;width:200px;max-width:100%"></div>`;
  return img + html;
}
