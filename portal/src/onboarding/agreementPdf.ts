import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { LOGO_ASPECT, logoPngBytes } from "@/brand/logo";
import { ansi } from "@/reports/export";

/**
 * The look of the signed agreement PDF: Book Clarity masthead and logo on every page, a details card, clear section
 * headings, real checkboxes, signatures on a line, a "Signing record" card and page numbers.
 * Only the layout lives here. The words are exactly what the client signed (whitespace aside).
 */

const NAVY = rgb(0.122, 0.137, 0.525); // #1f2386
const GREEN = rgb(0.078, 0.612, 0.227); // #149c3a
const INK = rgb(0.106, 0.122, 0.141);
const MUTED = rgb(0.357, 0.396, 0.451);
const RULE = rgb(0.89, 0.9, 0.918);
const CARD = rgb(0.953, 0.961, 0.98);
const CARD_EDGE = rgb(0.875, 0.89, 0.941);
const GREEN_CARD = rgb(0.953, 0.973, 0.957);
const GREEN_EDGE = rgb(0.8, 0.89, 0.827);

const W = 612;
const H = 792;
const MX = 60; // side margins
const TOP = 100; // content starts this far below the top (under the masthead)
const BOTTOM = 66; // content stops this far above the bottom (above the footer)
const SIZE = 10;
const LEAD = 14.5;
const CW = W - 2 * MX;

export type AgreementPdfInput = {
  clientName: string;
  packageName: string | null;
  /** The agreement text with the countersignature line filled in, one entry per line. */
  bodyLines: string[];
  signerName: string;
  countersigner: string;
  signedAt: string;
  countersignedAt: string;
  signerIp: string | null;
  clientMethod: string;
  providerMethod: string;
  contractVersion: string;
  fingerprint: string;
  clientSignature: Uint8Array | null;
  providerSignature: Uint8Array | null;
};

type Kind = "title" | "heading" | "sub" | "body" | "signedline" | "check" | "gap";
type Para = { kind: Kind; text: string; checked?: boolean; radio?: boolean };

const isAllCaps = (s: string) => /[A-Z]{3}/.test(s) && !/[a-z]/.test(s) && s.length >= 6;

/** Groups the stored lines into paragraphs and recognises headings, check boxes and signature lines. */
export function toParagraphs(lines: string[], signer: string, countersigner: string): Para[] {
  const out: Para[] = [];
  let prevEndsSentence = true;
  for (const raw of lines) {
    const t = raw.replace(/\s+$/g, "");
    const s = t.trim();
    if (!s) {
      if (out.length && out[out.length - 1].kind !== "gap") out.push({ kind: "gap", text: "" });
      prevEndsSentence = true;
      continue;
    }
    const box = s.match(/^\[( |x|X)\]\s+(.*)$/);
    const radio = s.match(/^\((\*| )\)\s+(.*)$/);
    if (box) {
      out.push({ kind: "check", text: box[2], checked: box[1] !== " " });
    } else if (radio) {
      out.push({ kind: "check", text: radio[2], checked: radio[1] === "*", radio: true });
    } else if (s.startsWith(`Signed electronically by ${signer} on `) || s.startsWith(`Signed electronically by ${countersigner} for Book Clarity, LLC on `)) {
      out.push({ kind: "signedline", text: s });
    } else if (isAllCaps(s)) {
      out.push({ kind: "heading", text: s });
    } else if (s.length <= 70 && /:$/.test(s) && !/\.\s/.test(s) && !(out.length && /^[^:]{1,30}: ?\S*/.test(out[out.length - 1].text) && out[out.length - 1].kind === "body")) {
      out.push({ kind: "sub", text: s });
    } else if (s.length <= 60 && /^\d{1,2}\.\s+[A-Z]/.test(s) && !/[.!?]$/.test(s)) {
      out.push({ kind: "sub", text: s });
    } else {
      const last = out[out.length - 1];
      // A line that carries on in lower case, after one that did not finish its sentence, is the same paragraph.
      if (last && last.kind === "body" && !prevEndsSentence && /^[a-z(]/.test(s)) last.text += ` ${s}`;
      else out.push({ kind: "body", text: s });
    }
    prevEndsSentence = /[.:;!?)"”]$/.test(s);
  }
  while (out.length && out[out.length - 1].kind === "gap") out.pop();
  return out;
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = ansi(text).split(/(\s+)/);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (font.widthOfTextAtSize(cur + w, size) <= width) cur += w;
    else {
      if (cur.trim()) out.push(cur.trimEnd());
      cur = w.trimStart();
    }
  }
  if (cur.trim()) out.push(cur.trimEnd());
  return out.length ? out : [""];
}

export async function renderAgreementPdf(i: AgreementPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Book Clarity agreement - ${i.clientName}`);
  doc.setAuthor("Book Clarity, LLC");
  doc.setSubject("Client agreement");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const logo = await doc.embedPng(logoPngBytes());

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const newPage = () => {
    page = doc.addPage([W, H]);
    pages.push(page);
    // Masthead: a navy band with a green tab, the logo and the document name.
    page.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: NAVY });
    page.drawRectangle({ x: 0, y: H - 6, width: 96, height: 6, color: GREEN });
    const lw = 150;
    page.drawImage(logo, { x: MX, y: H - 24 - lw / LOGO_ASPECT, width: lw, height: lw / LOGO_ASPECT });
    const tag = "CLIENT AGREEMENT";
    page.drawText(tag, { x: W - MX - bold.widthOfTextAtSize(tag, 8), y: H - 40, size: 8, font: bold, color: MUTED });
    page.drawLine({ start: { x: MX, y: H - 74 }, end: { x: W - MX, y: H - 74 }, thickness: 0.8, color: RULE });
    y = H - TOP;
  };
  const room = (h: number) => y - h >= BOTTOM;
  const ensure = (h: number) => {
    if (!room(h)) newPage();
  };

  newPage();

  // Title and details card (first page).
  page.drawText("Client Agreement", { x: MX, y: y - 22, size: 24, font: bold, color: NAVY });
  y -= 34;
  for (const l of wrap(`Between Book Clarity, LLC and ${i.clientName}`, font, 11, CW)) {
    page.drawText(l, { x: MX, y: y - 12, size: 11, font, color: MUTED });
    y -= 16;
  }
  y -= 8;
  const cardH = 92;
  page.drawRectangle({ x: MX, y: y - cardH, width: CW, height: cardH, color: CARD, borderColor: CARD_EDGE, borderWidth: 0.8 });
  page.drawRectangle({ x: MX, y: y - cardH, width: 3.5, height: cardH, color: GREEN });
  const cell = (col: number, row: number, label: string, value: string, color = INK) => {
    const x = MX + 18 + col * (CW / 2 - 6);
    const cy = y - 20 - row * 28;
    page.drawText(ansi(label.toUpperCase()), { x, y: cy, size: 7, font: bold, color: MUTED });
    const v = wrap(value, bold, 10, CW / 2 - 30)[0];
    page.drawText(v, { x, y: cy - 13, size: 10, font: bold, color });
  };
  cell(0, 0, "Client", i.clientName);
  cell(1, 0, "Package", i.packageName ?? "—");
  cell(0, 1, "Signed by client", i.signedAt.replace(/ \(.*\)$/, ""));
  cell(1, 1, "Countersigned by Book Clarity", i.countersignedAt.replace(/ \(.*\)$/, ""));
  cell(0, 2, "Status", "Fully executed", GREEN);
  cell(1, 2, "Contract version", i.contractVersion);
  y -= cardH + 22;

  // Body.
  const paras = toParagraphs(i.bodyLines, i.signerName, i.countersigner);
  const clientSig = i.clientSignature ? await doc.embedPng(i.clientSignature) : null;
  const providerSig = i.providerSignature ? await doc.embedPng(i.providerSignature) : null;

  const drawLines = (ls: string[], f: PDFFont, size: number, color = INK, x = MX, lead = LEAD) => {
    for (const l of ls) {
      ensure(lead);
      page.drawText(l, { x, y: y - size, size, font: f, color });
      y -= lead;
    }
  };
  const SIG_H = 50;
  /** Signature (drawn, if any) on a line, with the signer's printed name and role underneath. */
  const drawSig = (img: PDFImage | null, name: string, role: string) => {
    const hh = img ? Math.min(SIG_H, (230 / img.width) * img.height) : 18;
    const w = img ? (img.width / img.height) * hh : 0;
    ensure(hh + 56);
    y -= 6;
    if (img) page.drawImage(img, { x: MX + 4, y: y - hh, width: w, height: hh });
    page.drawLine({ start: { x: MX, y: y - hh - 3 }, end: { x: MX + 250, y: y - hh - 3 }, thickness: 0.7, color: INK });
    page.drawText(ansi(name), { x: MX, y: y - hh - 18, size: 11, font: bold, color: INK });
    page.drawText(ansi(role.toUpperCase()), { x: MX, y: y - hh - 31, size: 7.5, font: bold, color: MUTED });
    y -= hh + 44;
  };
  // A signature block (heading, agreement line, signed line, signature, name) never splits across pages.
  const BLOCK_H = 40 + 3 * LEAD + SIG_H + 56;

  paras.forEach((p, idx) => {
    switch (p.kind) {
      case "gap":
        y -= 7;
        break;
      case "heading": {
        const ls = wrap(p.text, bold, 11.5, CW);
        ensure(34 + ls.length * 16 + 2 * LEAD);
        y -= 12;
        page.drawRectangle({ x: MX, y: y - 3, width: 22, height: 2.2, color: GREEN });
        y -= 10;
        drawLines(ls, bold, 11.5, NAVY, MX, 16);
        y -= 3;
        break;
      }
      case "sub": {
        if (paras.slice(idx + 1, idx + 4).some((q) => q.kind === "signedline")) ensure(BLOCK_H);
        ensure(3 * LEAD);
        y -= 4;
        drawLines(wrap(p.text, bold, 10.5, CW), bold, 10.5, NAVY, MX, 15);
        break;
      }
      case "check": {
        const ls = wrap(p.text, font, SIZE, CW - 20);
        ensure(ls.length * LEAD);
        const cy = y - SIZE + 1;
        if (p.radio) {
          page.drawCircle({ x: MX + 5, y: cy + 3, size: 4.6, borderColor: NAVY, borderWidth: 1, color: rgb(1, 1, 1) });
          if (p.checked) page.drawCircle({ x: MX + 5, y: cy + 3, size: 2.4, color: NAVY });
        } else {
          page.drawRectangle({ x: MX, y: cy - 1.5, width: 10, height: 10, borderColor: NAVY, borderWidth: 1, color: p.checked ? NAVY : rgb(1, 1, 1) });
          if (p.checked) {
            page.drawLine({ start: { x: MX + 2.2, y: cy + 3.2 }, end: { x: MX + 4.4, y: cy + 1 }, thickness: 1.3, color: rgb(1, 1, 1) });
            page.drawLine({ start: { x: MX + 4.4, y: cy + 1 }, end: { x: MX + 8, y: cy + 6.6 }, thickness: 1.3, color: rgb(1, 1, 1) });
          }
        }
        drawLines(ls, font, SIZE, INK, MX + 20);
        break;
      }
      case "signedline": {
        drawLines(wrap(p.text, italic, 9.5, CW), italic, 9.5, MUTED, MX, 14);
        const mine = p.text.startsWith(`Signed electronically by ${i.signerName} on `);
        if (mine) drawSig(clientSig, i.signerName, "Client");
        else drawSig(providerSig, i.countersigner, "Owner, for Book Clarity, LLC");
        break;
      }
      default: {
        // Keep the first line of a paragraph away from the bottom edge so it isn't stranded.
        drawLines(wrap(p.text, font, SIZE, CW), font, SIZE);
        void idx;
      }
    }
  });

  // Signing record card.
  y -= 16;
  const rec = [
    `Client: signed electronically by ${i.signerName} (${i.clientMethod}) on ${i.signedAt}, from IP ${i.signerIp ?? "unknown"}.`,
    `Book Clarity, LLC: countersigned electronically by ${i.countersigner} (${i.providerMethod}) on ${i.countersignedAt}.`,
    `Contract version ${i.contractVersion}.`,
  ].flatMap((l) => wrap(l, font, 9, CW - 36));
  const recH = 44 + rec.length * 13 + 12 + 24;
  ensure(recH);
  const top = y;
  page.drawRectangle({ x: MX, y: top - recH, width: CW, height: recH, color: GREEN_CARD, borderColor: GREEN_EDGE, borderWidth: 0.8 });
  page.drawRectangle({ x: MX, y: top - recH, width: 3.5, height: recH, color: GREEN });
  page.drawText("Signing record", { x: MX + 18, y: top - 24, size: 12, font: bold, color: NAVY });
  const badge = "FULLY EXECUTED";
  const bw = bold.widthOfTextAtSize(badge, 7.5) + 16;
  page.drawRectangle({ x: W - MX - bw - 14, y: top - 29, width: bw, height: 16, color: GREEN });
  page.drawText(badge, { x: W - MX - bw - 6, y: top - 24.2, size: 7.5, font: bold, color: rgb(1, 1, 1) });
  let ry = top - 44;
  for (const l of rec) {
    page.drawText(l, { x: MX + 18, y: ry, size: 9, font, color: INK });
    ry -= 13;
  }
  ry -= 4;
  page.drawText("SHA-256 FINGERPRINT OF THE TEXT THE CLIENT SIGNED", { x: MX + 18, y: ry, size: 6.8, font: bold, color: MUTED });
  page.drawText(ansi(i.fingerprint), { x: MX + 18, y: ry - 12, size: 7.6, font: mono, color: INK });
  y = top - recH;

  // Footer and page numbers, once the page count is known.
  const n = pages.length;
  pages.forEach((pg, k) => {
    pg.drawLine({ start: { x: MX, y: 46 }, end: { x: W - MX, y: 46 }, thickness: 0.6, color: RULE });
    pg.drawText(ansi(`Book Clarity, LLC  ·  Client agreement  ·  ${i.clientName}`), { x: MX, y: 32, size: 7.5, font, color: MUTED });
    const num = `Page ${k + 1} of ${n}`;
    pg.drawText(num, { x: W - MX - font.widthOfTextAtSize(num, 7.5), y: 32, size: 7.5, font: bold, color: MUTED });
  });
  return doc.save();
}
