/**
 * Client and Owner message copy (draft for Book Clarity's approval). Plain, warm, short; always signed Book Clarity.
 * Each returns an email subject + HTML body and an SMS (≤ 320 chars).
 */
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { nextPaymentText } from "@/receipts/lines";
import { STUCK_DAYS } from "@/domain/pipeline";
export type Message = { subject: string; html: string; sms: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** First word of a real name; "there" for placeholders or email-looking names ("Hi there,"). */
export const looksLikeName = (name: string) => Boolean(name.trim()) && !name.includes("@") && !name.trim().startsWith("(");
const firstName = (name: string) => (looksLikeName(name) ? name.trim().split(/\s+/)[0] : "there");

function html(paragraphs: string[], button?: { label: string; url: string }): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px">${p}</p>`).join("");
  const btn = button
    ? `<p style="margin:18px 0"><a href="${esc(button.url)}" style="background:#1f2386;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">${esc(button.label)}</a></p><p style="margin:0 0 14px;font-size:12px;color:#5b6573">Or open this link: ${esc(button.url)}</p>`
    : "";
  return `<div style="font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1b1f24;max-width:560px">${body}${btn}<p style="margin:18px 0 0">Thank you,<br>Book Clarity</p></div>`;
}

const sms = (text: string) => (text.length <= 320 ? text : `${text.slice(0, 317)}...`);

export const templates = {
  paymentReceipt(i: { name: string; amount: string; paidOn: Date; paidWith: string; invoiceNumber: string | null; lines: { label: string; detail?: string; cents: number }[]; nextChargeOn: Date | null; nextChargeCents: number | null; nextIsFirstBill: boolean; downloadUrl: string; invoiceUrl: string | null }): Message {
    const next = nextPaymentText({ nextChargeOn: i.nextChargeOn, nextChargeCents: i.nextChargeCents, nextIsFirstBill: i.nextIsFirstBill });
    const row = (k: string, v: string, strong = false) => `<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:14px"><span style="color:#5b6573">${esc(k)}</span><span${strong ? ' style="font-weight:700"' : ""}>${esc(v)}</span></div>`;
    const summary = `<div style="background:#f6f7fb;border-radius:8px;padding:14px 16px;margin:0 0 18px">${row("Amount paid", i.amount, true)}${row("Date paid", fmtDate(i.paidOn))}${row("Paid with", i.paidWith)}${i.invoiceNumber ? row("Invoice", i.invoiceNumber) : ""}</div>`;
    const items = i.lines.map((l) => `<tr><td style="padding:7px 0;border-bottom:1px solid #e6e9ee">${esc(l.label)}${l.detail ? `<br><span style="font-size:12px;color:#5b6573">${esc(l.detail)}</span>` : ""}</td><td style="padding:7px 0;border-bottom:1px solid #e6e9ee;text-align:right">${esc(formatUsd(l.cents))}</td></tr>`).join("");
    const table = `<table style="width:100%;border-collapse:collapse;margin:6px 0 18px;font-size:14px">${items}<tr><td style="padding:10px 0 0;border-top:2px solid #1b1f24;font-weight:700;font-size:16px">Total paid</td><td style="padding:10px 0 0;border-top:2px solid #1b1f24;text-align:right;font-weight:700;font-size:16px">${esc(i.amount)}</td></tr></table>`;
    const invoiceLink = i.invoiceUrl ? `<p style="margin:0 0 14px;font-size:13px"><a href="${esc(i.invoiceUrl)}">View your invoice</a></p>` : "";
    const body = [
      `<p style="margin:0 0 14px">Hi ${esc(firstName(i.name))},</p>`,
      `<p style="margin:0 0 14px">Thank you, we received your payment. Here is your receipt.</p>`,
      summary,
      table,
      next ? `<p style="margin:0 0 14px">${esc(next)}</p>` : "",
      `<p style="margin:18px 0"><a href="${esc(i.downloadUrl)}" style="background:#1f2386;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">Download receipt (PDF)</a></p>`,
      invoiceLink,
      `<p style="margin:0 0 14px;font-size:12px;color:#5b6573">Questions about this payment? Just reply to this email.</p>`,
      `<p style="margin:18px 0 0">Thank you,<br>Book Clarity</p>`,
    ].join("");
    return {
      subject: `Receipt: your Book Clarity payment of ${i.amount}`,
      html: `<div style="font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1b1f24;max-width:560px">${body}</div>`,
      sms: `Book Clarity: we received your payment of ${i.amount}. Thank you!`,
    };
  },
  upcomingCharge(i: { name: string; amount: string; date: string; updateUrl: string }): Message {
    return {
      subject: "Your Book Clarity payment is coming up",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `A friendly heads-up: your monthly Book Clarity payment of <strong>${esc(i.amount)}</strong> will be charged on <strong>${esc(i.date)}</strong>.`,
          `Nothing to do if your payment details are up to date. Paying by bank account (ACH) avoids the 3% processing fee that applies to credit cards and Stripe Link.`,
        ],
        { label: "Review payment method", url: i.updateUrl },
      ),
      sms: sms(`Book Clarity: your ${i.amount} payment will be charged on ${i.date}. Update your payment method: ${i.updateUrl}`),
    };
  },

  paymentFailed(i: { name: string; amount: string; day: 0 | 3 | 7 | 14; updateUrl: string; period?: string; /** updateUrl is Stripe's own page for this invoice (emailed invoices), not the new-payment-method link. */ hosted?: boolean }): Message {
    const lead =
      i.day === 0
        ? `We attempted to collect <strong>${esc(i.amount)}</strong> for your Book Clarity bookkeeping service${i.period ? ` (service period ${esc(i.period)})` : ""}, but the payment was not successful. This can happen when a card has expired or has insufficient funds, or when a bank declines the debit.`
        : i.day === 14
          ? `Your Book Clarity invoice of <strong>${esc(i.amount)}</strong>${i.period ? ` (service period ${esc(i.period)})` : ""} is now two weeks past due. Please settle it today so your bookkeeping can continue without interruption.`
          : `This is a courteous reminder that your Book Clarity invoice of <strong>${esc(i.amount)}</strong>${i.period ? ` (service period ${esc(i.period)})` : ""} remains unpaid.`;
    return {
      subject:
        i.day === 0
          ? "Action needed: your Book Clarity payment was unsuccessful"
          : i.day === 14
            ? "Action needed: your Book Clarity invoice is past due"
            : "Reminder: your Book Clarity invoice is unpaid",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          lead,
          i.hosted
            ? `To pay, please use the secure link below to open your invoice and pay it by credit or debit card, or by bank account via ACH, which has no processing fee.`
            : `To resolve this, please use the secure link below to add a new payment method (credit or debit card, or bank account via ACH, which has no processing fee). We will bill this invoice to the new method right away, and it will be used for your automatic monthly payments going forward.`,
          `If you have already taken care of this, thank you, and please disregard this message. If you have any questions, simply reply to this email and we will be glad to help.`,
        ],
        { label: i.hosted ? "View and pay invoice" : "Pay invoice with a new payment method", url: i.updateUrl },
      ),
      sms: sms(
        i.hosted
          ? `Book Clarity reminder: your ${i.amount} invoice is unpaid. View and pay it here: ${i.updateUrl}`
          : i.day === 0
          ? `Book Clarity: your ${i.amount} payment was unsuccessful. Please pay with a new payment method (it becomes your autopay): ${i.updateUrl}`
          : `Book Clarity reminder: your ${i.amount} invoice is unpaid. Pay with a new payment method (it becomes your autopay): ${i.updateUrl}`,
      ),
    };
  },

  paymentMethodUpdated(i: { name: string; company: string; method: string; emailed?: boolean }): Message {
    const acct = i.company.trim() ? ` for ${esc(i.company.trim())}` : "";
    return {
      subject: "Your Book Clarity payment method was updated",
      html: html([`Hi ${esc(firstName(i.name))},`, `Thank you. We saved ${esc(i.method)} as the payment method${acct}. ${i.emailed ? "Your monthly invoice will still be emailed to you. If you would like to switch to automatic payments, just reply to this message." : "It will be used for your next payment."}`, `If you did not make this change, please reply to this message right away.`]),
      sms: sms(`Book Clarity: thank you, your payment method${i.company.trim() ? ` for ${i.company.trim()}` : ""} has been updated.`),
    };
  },
  paymentMethodReplaced(i: { name: string; amount: string; outcome: "paid" | "processing" | "declined" | "settled"; retryUrl: string }): Message {
    const body =
      i.outcome === "paid"
        ? `Thank you. Your payment of <strong>${esc(i.amount)}</strong> was received, and your new payment method is now saved for your automatic monthly payments.`
        : i.outcome === "processing"
          ? `Thank you. Your bank payment of <strong>${esc(i.amount)}</strong> has been submitted and is processing (this usually takes a few business days). Your new payment method is now saved for your automatic monthly payments.`
          : i.outcome === "declined"
            ? `We saved your new payment method for automatic monthly payments, but the payment of <strong>${esc(i.amount)}</strong> was declined. Please try another card or bank account using the link below.`
            : `Your new payment method is now saved for your automatic monthly payments. Your invoice has already been settled, so nothing further is due.`;
    return {
      subject: i.outcome === "declined" ? "Your Book Clarity payment was declined again" : "Your Book Clarity payment method was updated",
      html: html([`Hi ${esc(firstName(i.name))},`, body], i.outcome === "declined" ? { label: "Try another payment method", url: i.retryUrl } : undefined),
      sms: sms(i.outcome === "declined" ? `Book Clarity: your ${i.amount} payment was declined. Please try another method: ${i.retryUrl}` : `Book Clarity: thank you, your payment method has been updated.`),
    };
  },

  webhookAlert(i: { problems: string[]; url: string }): Message {
    return {
      subject: "Action needed: Stripe payments may not be reaching the portal",
      html: html(
        [
          `The portal checks several times a day that Stripe's payment notifications are arriving. Just now it found:`,
          `<ul style="margin:0 0 4px;padding-left:20px">${i.problems.map((p) => `<li style="margin:0 0 6px">${esc(p)}</li>`).join("")}</ul>`,
          `Until this is fixed, new payments may not show up in the portal, receipts may not go out, and commission can run late. Open the webhook page in Stripe to see the errors and resend the failed events.`,
        ],
        { label: "Open Stripe webhooks", url: i.url },
      ),
      sms: sms(`Book Clarity portal alert: Stripe payment notifications are not reaching the portal. ${i.problems.length} problem(s). Check Stripe > Developers > Webhooks.`),
    };
  },

  biweeklyReport(i: { forecastLabel: string; forecast: string; cancelled: number; date: string; activeCount: number; active: string; pending: string; ace: string; total: string; annual: string; url: string }): Message {
    return {
      subject: `Book Clarity bi-weekly account status report - ${i.date}`,
      html: html(
        [
          `Here is the bi-weekly account status report as of <strong>${esc(i.date)}</strong>.`,
          `<table style="border-collapse:collapse;font-size:14px;margin:0 0 4px">${[
            [`Current active revenue (${i.activeCount} clients)`, i.active],
            ["Pending additional revenue", i.pending],
            ["ACE clients not on direct bill yet", i.ace],
            ["<strong>Total potential monthly revenue</strong>", `<strong>${i.total}</strong>`],
            ["Annualized", i.annual],
            [`Expected ${esc(i.forecastLabel)} revenue`, i.forecast],
            ["Cancelled or not continuing", String(i.cancelled)],
          ].map(([k, v]) => `<tr><td style="padding:3px 18px 3px 0">${k}</td><td style="padding:3px 0;text-align:right">${v}</td></tr>`).join("")}</table>`,
          `The full report is a PDF. You need to be signed in to the portal to open it.`,
        ],
        { label: "Open the PDF", url: i.url },
      ),
      sms: sms(`Book Clarity bi-weekly report ready: total potential monthly revenue ${i.total}.`),
    };
  },

  cronAlert(i: { problems: string[]; url: string }): Message {
    return {
      subject: "Action needed: scheduled jobs in the portal have stopped or keep failing",
      html: html(
        [
          `The portal runs a few jobs on a schedule (meeting bookings, the Stripe check and sync, and the daily reminders). Just now it found:`,
          `<ul style="margin:0 0 4px;padding-left:20px">${i.problems.map((p) => `<li style="margin:0 0 6px">${esc(p)}</li>`).join("")}</ul>`,
          `Until this is fixed, reminders, payment follow-ups and meeting bookings can stop going out. Open the project in Vercel, go to Settings, then Cron Jobs (and Logs) to see what happened, and press Run on a job to try it again.`,
        ],
        { label: "Open Vercel", url: i.url },
      ),
      sms: sms(`Book Clarity portal alert: ${i.problems.length} scheduled job problem(s). Check Vercel > Cron Jobs.`),
    };
  },

  cancelRequested(i: { clientName: string; requestedOn: string; refund: "REFUND" | "NO_REFUND"; reason: string; endsText: string; unpaidText: string | null; enteredBy: string; offboardingUrl: string; clientUrl: string }): Message {
    const refund = i.refund === "REFUND" ? "With refund" : "No refund";
    const paras = [
      `<strong>${esc(i.clientName)}</strong> asked to cancel on <strong>${esc(i.requestedOn)}</strong> (${esc(refund)}). Entered by ${esc(i.enteredBy)}.`,
      `Reason: ${esc(i.reason)}. ${esc(i.endsText)}`,
    ];
    if (i.refund === "REFUND") paras.push("A refund was chosen. It is not made automatically: press Refund in full on the client's invoice.");
    if (i.unpaidText) paras.push(esc(i.unpaidText));
    paras.push(`<a href="${esc(i.clientUrl)}">Open the client in the portal</a>`);
    return {
      subject: `Cancellation requested: ${i.clientName} (${refund.toLowerCase()})`,
      html: html(paras, { label: "Open the offboarding", url: i.offboardingUrl }),
      sms: sms(`Book Clarity portal: ${i.clientName} asked to cancel (${refund.toLowerCase()}). See Offboarding.`),
    };
  },
  disputeAlert(i: { outcome: "opened" | "won" | "lost"; clientName: string | null; amount: string; reasonText: string; respondBy: string | null; stripeUrl: string; clientUrl: string | null; commissionNote: string | null }): Message {
    const who = i.clientName ? `<strong>${esc(i.clientName)}</strong>` : "a client";
    const subject =
      i.outcome === "opened" ? `Chargeback: ${i.clientName ?? "a client"} disputed ${i.amount}`
      : i.outcome === "won" ? `Chargeback won: ${i.amount} came back`
      : `Chargeback lost: ${i.amount} was taken`;
    const lead =
      i.outcome === "opened" ? `${who} disputed a payment of <strong>${esc(i.amount)}</strong> with their bank: ${esc(i.reasonText)}. Stripe has already taken the money back out of the account while the bank decides.`
      : i.outcome === "won" ? `The bank ruled for us on the <strong>${esc(i.amount)}</strong> dispute from ${who}. The money is returned to the account.`
      : `The bank ruled against us on the <strong>${esc(i.amount)}</strong> dispute from ${who}. The money is not coming back.`;
    const paras = [lead];
    if (i.respondBy) paras.push(`Send your evidence in Stripe by <strong>${esc(i.respondBy)}</strong>. After that date the dispute is lost by default.`);
    if (i.commissionNote) paras.push(esc(i.commissionNote));
    if (i.outcome === "opened") paras.push(`Commission is not held while a dispute is open; it is only taken back if the dispute is lost.`);
    if (i.clientUrl) paras.push(`<a href="${esc(i.clientUrl)}">Open the client in the portal</a>`);
    return {
      subject,
      html: html(paras, { label: "Open the dispute in Stripe", url: i.stripeUrl }),
      sms: sms(`Book Clarity portal: chargeback ${i.outcome} (${i.amount}${i.clientName ? `, ${i.clientName}` : ""}). Check Stripe > Disputes.`),
    };
  },

  ownerAtRisk(i: { clientName: string; amount: string; since: string; clientUrl: string }): Message {
    return {
      subject: `At risk: ${i.clientName} has been past due for 21 days`,
      html: html(
        [
          `<strong>${esc(i.clientName)}</strong> has an unpaid balance of <strong>${esc(i.amount)}</strong>, past due since ${esc(i.since)}.`,
          `Automatic reminders have gone out on day 0, 3, 7 and 14. It may be time for a personal call. Service is not paused automatically.`,
        ],
        { label: "Open client", url: i.clientUrl },
      ),
      sms: sms(`Book Clarity portal: ${i.clientName} is 21 days past due (${i.amount}). ${i.clientUrl}`),
    };
  },

  aceProgramEnding(i: { name: string; endDate: string; daysLeft: number; continueUrl: string }): Message {
    return {
      subject: i.daysLeft >= 60 ? "Your ACE-sponsored Book Clarity service ends soon" : `Reminder: your ACE-sponsored service ends on ${i.endDate}`,
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `Your Book Clarity bookkeeping, paid for by ACE, ends on <strong>${esc(i.endDate)}</strong>.`,
          `We'd love to keep working with you. If you'd like to continue, you can set up monthly autopay directly with Book Clarity (by bank account or card) and your service carries on without a gap. Your first payment would be the day after your ACE period ends.`,
          `Please let us know either way using the link below: choose <strong>Yes, continue</strong> or <strong>No thanks</strong>.`,
        ],
        { label: "Let us know", url: i.continueUrl },
      ),
      sms: sms(`Book Clarity: your ACE-sponsored bookkeeping ends ${i.endDate}. Want to continue directly with us? Let us know: ${i.continueUrl}`),
    };
  },

  ownerAceNoDecision(i: { clientName: string; endDate: string; clientUrl: string }): Message {
    return {
      subject: `Decision needed: ${i.clientName}'s ACE period has ended`,
      html: html(
        [
          `<strong>${esc(i.clientName)}</strong>'s ACE-prepaid period ended on ${esc(i.endDate)}, and they aren't on autopay yet.`,
          `Please follow up and either mark them as continuing or confirm the end of service. The portal won't end their service on its own.`,
        ],
        { label: "Open client", url: i.clientUrl },
      ),
      sms: sms(`Book Clarity portal: ${i.clientName}'s ACE period ended ${i.endDate} with no decision. ${i.clientUrl}`),
    };
  },

  aceSetupReminder(i: { name: string; endDate: string; continueUrl: string }): Message {
    return {
      subject: "One last step to continue with Book Clarity",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `Thank you for choosing to continue with Book Clarity! To keep your bookkeeping going after your ACE period ends on <strong>${esc(i.endDate)}</strong>, please finish setting up your monthly payment (bank account with no fee, or card).`,
        ],
        { label: "Finish setup", url: i.continueUrl },
      ),
      sms: sms(`Book Clarity: please finish setting up your monthly payment before ${i.endDate} so your service continues: ${i.continueUrl}`),
    };
  },

  aceAgreementReady(i: { name: string; packageName: string; monthly: string; endDate: string; agreementUrl: string }): Message {
    return {
      subject: "Your Book Clarity agreement is ready to sign",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `Your next step to continue with Book Clarity after your ACE period ends on <strong>${esc(i.endDate)}</strong> is ready: your <strong>${esc(i.packageName)}</strong> package at <strong>${esc(i.monthly)}/month</strong>. Please review and sign your agreement, then save your payment method. Nothing is charged until your ACE period ends.`,
        ],
        { label: "Review and sign", url: i.agreementUrl },
      ),
      sms: sms(`Book Clarity: your agreement to continue is ready to sign: ${i.agreementUrl}`),
    };
  },

  ownerAceAwaitingPm(i: { clientName: string; endDate: string; clientUrl: string }): Message {
    return {
      subject: `Follow up: ${i.clientName} is continuing but hasn't set up payment`,
      html: html(
        [
          `<strong>${esc(i.clientName)}</strong> chose to continue, but their ACE period ended on ${esc(i.endDate)} and no payment method has been saved yet, so nothing is being billed.`,
          `Please follow up with them.`,
        ],
        { label: "Open client", url: i.clientUrl },
      ),
      sms: sms(`Book Clarity portal: ${i.clientName} is continuing but has no payment method since ${i.endDate}. ${i.clientUrl}`),
    };
  },

  aceBatchUnpaid(i: { amount: string; sentOn: string; payUrl: string }): Message {
    return {
      subject: "Reminder: Book Clarity invoice for your client batch",
      html: html(
        [
          `Hello,`,
          `This is a reminder that the Book Clarity invoice for <strong>${esc(i.amount)}</strong>, sent on ${esc(i.sentOn)}, is still open.`,
          `You can pay by bank account (ACH, no fee) or by card using the link below.`,
        ],
        { label: "Pay invoice", url: i.payUrl },
      ),
      sms: sms(`Book Clarity: reminder that the ${i.amount} batch invoice sent ${i.sentOn} is still open. Pay here: ${i.payUrl}`),
    };
  },

  /** Portal staff invite: sign-in page, email and a one-time temporary password. */
  staffInvite(i: { name: string; email: string; password: string; loginUrl: string; roleLabel: string }): Message {
    return {
      subject: "Your Book Clarity portal sign-in",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `You've been given access to the Book Clarity portal as <strong>${esc(i.roleLabel)}</strong>. Sign in with your email and this temporary password, then change it right away from the Account page.`,
          `<span style="font-size:14px">Email: <strong>${esc(i.email)}</strong><br>Temporary password: <strong style="font-family:ui-monospace,Menlo,monospace">${esc(i.password)}</strong></span>`,
          `Any earlier password no longer works. If you need an authenticator code to sign in, your administrator will give it to you separately.`,
        ],
        { label: "Sign in", url: i.loginUrl },
      ),
      sms: sms(`Book Clarity: you've been invited to the portal. Sign in at ${i.loginUrl}. Your administrator will share your temporary password.`),
    };
  },

  onboardingInvite(i: { name: string; url: string; ace?: boolean }): Message {
    return {
      subject: "Welcome to Book Clarity: let's get you set up",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          i.ace
            ? `Welcome to Book Clarity! Your first 6 months are prepaid through the ACE program, so there is nothing to pay. Getting started takes about 10 minutes: confirm your details, sign your agreement, answer a few questions about your business, and book your onboarding call.`
            : `Welcome to Book Clarity! Getting started takes about 10 minutes: confirm your package and details, sign your agreement, pay the onboarding fee, answer a few questions about your business, and book your onboarding call.`,
          `You can stop at any point and pick up where you left off with the same link.`,
        ],
        { label: "Start onboarding", url: i.url },
      ),
      sms: sms(`Welcome to Book Clarity! Start your onboarding here: ${i.url}`),
    };
  },

  countersignRequest(i: { name: string; clientName: string; packageName: string; url: string }): Message {
    return {
      subject: `Countersign: ${i.clientName} signed the ${i.packageName} agreement`,
      html: html(
        [`Hi ${esc(firstName(i.name))},`, `<strong>${esc(i.clientName)}</strong> just signed their ${esc(i.packageName)} agreement. Please review and countersign it.`],
        { label: "Review and countersign", url: i.url },
      ),
      sms: sms(`${i.clientName} signed their agreement. Countersign: ${i.url}`),
    };
  },

  onboardingFeeFailed(i: { name: string; amount: string; url: string }): Message {
    return {
      subject: "Your Book Clarity onboarding fee didn't go through",
      html: html(
        [`Hi ${esc(firstName(i.name))},`, `Your onboarding fee payment of <strong>${esc(i.amount)}</strong> didn't go through. Please use your onboarding link to pay with another bank account or card.`],
        { label: "Pay onboarding fee", url: i.url },
      ),
      sms: sms(`Book Clarity: your onboarding fee of ${i.amount} didn't go through. Please try again: ${i.url}`),
    };
  },

  outsidePaymentDue(i: { clientName: string; amount: string; dueOn: string; daysUntil: number; method: string | null; url: string }): { subject: string; html: string } {
    const when = i.daysUntil <= 0 ? "is due today" : i.daysUntil === 1 ? "is due tomorrow" : `is due in ${i.daysUntil} days`;
    return {
      subject: `Check payment: ${i.clientName} ${when} (${i.amount})`,
      html: html(
        [
          `<strong>${esc(i.clientName)}</strong> pays outside Stripe${i.method ? ` (${esc(i.method)})` : ""}. Their payment of <strong>${esc(i.amount)}</strong> ${when}, on <strong>${esc(i.dueOn)}</strong>.`,
          `Please check whether it has been received. Once it has, mark it paid in the portal so reports and commission include it.`,
        ],
        { label: "Open payments outside Stripe", url: i.url },
      ),
    };
  },

  contractExecuted(i: { name: string; text: string; downloadUrl: string }): Message {
    return {
      subject: "Your signed Book Clarity agreement",
      html:
        html(
          [`Hi ${esc(firstName(i.name))},`, `Your agreement with Book Clarity has been countersigned. Download the signed PDF for your records; the full text is also below.`],
          { label: "Download signed agreement (PDF)", url: i.downloadUrl },
        ) +
        `<pre style="white-space:pre-wrap;font:13px/1.5 system-ui,sans-serif;background:#fafbfc;border:1px solid #e3e6ea;border-radius:8px;padding:14px;max-width:640px">${esc(i.text)}</pre>`,
      sms: sms(`Book Clarity: your agreement has been countersigned. We've emailed you a copy.`),
    };
  },

  contractExecutedCopy(i: { clientName: string; text: string; downloadUrl: string }): Message {
    return {
      subject: `Signed agreement: ${i.clientName}`,
      html:
        html([`The agreement with <strong>${esc(i.clientName)}</strong> is now signed by both parties. The PDF is also kept in the portal under Onboarding → Signed agreements.`], {
          label: "Download signed agreement (PDF)",
          url: i.downloadUrl,
        }) +
        `<pre style="white-space:pre-wrap;font:13px/1.5 system-ui,sans-serif;background:#fafbfc;border:1px solid #e3e6ea;border-radius:8px;padding:14px;max-width:640px">${esc(i.text)}</pre>`,
      sms: sms(`Signed agreement: ${i.clientName}. Download: ${i.downloadUrl}`),
    };
  },

  intakeSubmittedStaff(i: { clientName: string; answers: { question: string; answer: string }[]; url: string }): Message {
    const rows = i.answers
      .map((a) => `<p style="margin:0 0 12px"><strong>${esc(a.question)}</strong><br>${a.answer ? esc(a.answer).replace(/\n/g, "<br>") : "<em>(no answer)</em>"}</p>`)
      .join("");
    return {
      subject: `Intake form completed: ${i.clientName}`,
      html: html([`<strong>${esc(i.clientName)}</strong> has completed their intake form. Their answers are below and are also saved in the portal.`], { label: "Open in the portal", url: i.url }) + rows,
      sms: sms(`Intake form completed: ${i.clientName}.`),
    };
  },

  intakeSubmittedOwner(i: { ownerName: string; clientName: string; url: string }): Message {
    return {
      subject: `Intake submitted: ${i.clientName}`,
      html: html([`Hi ${esc(firstName(i.ownerName))},`, `<strong>${esc(i.clientName)}</strong> has submitted their intake form. Their answers are on their client page in the portal (the office inbox also has a copy), ready for you before their onboarding call.`], { label: "Open their client page", url: i.url }),
      sms: sms(`Intake submitted: ${i.clientName}.`),
    };
  },

  stuckClientsOwner(i: { ownerName: string; items: { name: string; step: string; days: number; onUs: boolean }[]; more: number; url: string }): Message {
    const n = i.items.length + i.more;
    const rows = i.items
      .map((x) => `<li style="margin:0 0 6px"><strong>${esc(x.name)}</strong>: ${esc(x.step)}, no progress for ${x.days} day${x.days === 1 ? "" : "s"} (${x.onUs ? "waiting on us" : "waiting on the client"})</li>`)
      .join("");
    return {
      subject: n === 1 ? "1 onboarding client needs a nudge" : `${n} onboarding clients need a nudge`,
      html: html([`Hi ${esc(firstName(i.ownerName))},`, `These onboarding clients have made no progress for ${STUCK_DAYS} days or more. Each is listed once; you'll hear about one again only if they move and then stall again.`], { label: "Open the stuck clients", url: i.url }) + `<ul style="font:15px/1.5 system-ui,sans-serif;padding-left:20px">${rows}</ul>${i.more > 0 ? `<p style="font:15px/1.5 system-ui,sans-serif">…and ${i.more} more on the Onboarding page.</p>` : ""}`,
      sms: sms(`${n} onboarding client${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} a nudge.`),
    };
  },

  onboardingIntake(i: { name: string; url: string }): Message {
    return {
      subject: "Next step: your Book Clarity intake form",
      html: html(
        [`Hi ${esc(firstName(i.name))},`, "Thank you, your agreement is signed. Your next step is a short intake form. It tells our team about your business so we can hit the ground running. It only takes a few minutes, and after it you can book your onboarding call."],
        { label: "Fill in the intake form", url: i.url },
      ),
      sms: sms(`Book Clarity: your agreement is signed! Next step: a short intake form. Start here: ${i.url}`),
    };
  },

  onboardingIntakeReminder(i: { name: string; url: string }): Message {
    return {
      subject: "Reminder: your Book Clarity intake form",
      html: html(
        [`Hi ${esc(firstName(i.name))},`, "A quick reminder that your intake form is still waiting. It only takes a few minutes, and our team needs it to get your books started. You can pick up right where you left off."],
        { label: "Fill in the intake form", url: i.url },
      ),
      sms: sms(`Book Clarity: a quick reminder to fill in your intake form. It only takes a few minutes: ${i.url}`),
    };
  },

  onboardingNoShow(i: { name: string; bookUrl: string }): Message {
    return {
      subject: "We missed you: let's reschedule your Book Clarity onboarding call",
      html: html(
        [`Hi ${esc(firstName(i.name))},`, "We missed you on your onboarding call. No problem at all, these things happen. Please pick a new time that works for you so we can get your books started."],
        { label: "Reschedule my onboarding call", url: i.bookUrl },
      ),
      sms: sms(`Book Clarity: we missed you on your onboarding call. Please pick a new time here: ${i.bookUrl}`),
    };
  },

  onboardingCallReminder(i: { name: string; when: string; lead: string; bookUrl: string | null }): Message {
    return {
      subject: `Reminder: your Book Clarity onboarding call is ${i.lead}`,
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `A friendly reminder that your Book Clarity onboarding call is ${esc(i.lead)}: <strong>${esc(i.when)}</strong>.`,
          ...(i.bookUrl ? ["Need a different time? You can reschedule from the link below."] : []),
        ],
        i.bookUrl ? { label: "Reschedule my call", url: i.bookUrl } : undefined,
      ),
      sms: sms(`Book Clarity: reminder, your onboarding call is ${i.lead} (${i.when}).${i.bookUrl ? ` Need to reschedule? ${i.bookUrl}` : ""}`),
    };
  },

  quickbooksInviteRequest(i: { name: string; qbEmail: string }): Message {
    return {
      subject: "Please invite Book Clarity to your QuickBooks",
      html: html([
        `Hi ${esc(firstName(i.name))},`,
        `To work in your books, we need you to invite Book Clarity to your QuickBooks Online as your accountant.`,
        `In QuickBooks Online, go to <strong>Settings &rarr; Manage users &rarr; Accountant tab</strong>, enter <strong>${esc(i.qbEmail)}</strong> and send the invite. Once it's sent, just reply to this email to let us know and we'll accept it right away.`,
      ]),
      sms: sms(`Book Clarity: please invite ${i.qbEmail} as your accountant in QuickBooks Online (Settings > Manage users > Accountant), then reply to let us know.`),
    };
  },

  onboardingQuickbooksInvite(i: { name: string; qbEmail: string; url: string }): Message {
    return {
      subject: "One more step: invite Book Clarity to your QuickBooks",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `Your onboarding call is booked. Before we start, please invite Book Clarity to your QuickBooks Online as your accountant, so we can work in your books.`,
          `In QuickBooks Online, go to <strong>Settings &rarr; Manage users &rarr; Accountant tab</strong>, enter <strong>${esc(i.qbEmail)}</strong> and send the invite. Then press the button below to let us know.`,
        ],
        { label: "I've sent the invite", url: i.url },
      ),
      sms: sms(`Book Clarity: please invite ${i.qbEmail} as your accountant in QuickBooks Online (Settings > Manage users > Accountant), then tell us here: ${i.url}`),
    };
  },

  onboardingQuickbooksReminder(i: { name: string; qbEmail: string; url: string }): Message {
    return {
      subject: "Reminder: invite Book Clarity to your QuickBooks",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `A quick reminder: we still need your QuickBooks Online invite. Please invite <strong>${esc(i.qbEmail)}</strong> as your accountant (Settings &rarr; Manage users &rarr; Accountant tab), then press the button below.`,
        ],
        { label: "I've sent the invite", url: i.url },
      ),
      sms: sms(`Book Clarity: a reminder to invite ${i.qbEmail} as your accountant in QuickBooks Online, then tell us here: ${i.url}`),
    };
  },

  quickbooksInviteSentStaff(i: { clientName: string; qbEmail: string; url: string }): { subject: string; html: string } {
    return {
      subject: `${i.clientName} says they invited us to QuickBooks`,
      html: html(
        [`${esc(i.clientName)} says they sent the QuickBooks accountant invite to <strong>${esc(i.qbEmail)}</strong>.`, "Please accept it in QuickBooks, then mark it accepted on their onboarding in the portal."],
        { label: "Open the onboarding pipeline", url: i.url },
      ),
    };
  },

  onboardingNudge(i: { name: string; step: string; url: string }): Message {
    return {
      subject: "Finish setting up with Book Clarity",
      html: html(
        [`Hi ${esc(firstName(i.name))},`, `You're part-way through getting set up with Book Clarity. Your next step is ${esc(i.step)}. It only takes a few minutes, and you can pick up right where you left off.`],
        { label: "Continue onboarding", url: i.url },
      ),
      sms: sms(`Book Clarity: you're almost set up! Next step: ${i.step}. Continue here: ${i.url}`),
    };
  },

  serviceSuspended(i: { name: string; amount: string; updateUrl: string }): Message {
    return {
      subject: "Your Book Clarity service is on hold",
      html: html(
        [
          `Hi ${esc(firstName(i.name))},`,
          `Because your payment of <strong>${esc(i.amount)}</strong> is still outstanding, we've put your Book Clarity service on hold.`,
          `As soon as the payment goes through, your service and monthly billing resume automatically. Paying by bank account (ACH) has no processing fee.`,
          `If you'd like to talk about it, just reply to this email.`,
        ],
        { label: "Update payment method", url: i.updateUrl },
      ),
      sms: sms(`Book Clarity: your service is on hold because your ${i.amount} payment is outstanding. Update your payment method to resume: ${i.updateUrl}`),
    };
  },

  staffClientSuspended(i: { clientName: string; amount: string; days: number; clientUrl: string }): Message {
    return {
      subject: `Suspended: ${i.clientName} (unpaid ${i.days} days)`,
      html: html(
        [`<strong>${esc(i.clientName)}</strong> has been suspended: ${esc(i.amount)} has been unpaid for ${i.days} days. Billing is paused; it resumes automatically when they pay, or an Owner can resume them from the client page.`],
        { label: "Open client", url: i.clientUrl },
      ),
      sms: sms(`${i.clientName} was suspended (unpaid ${i.days} days).`),
    };
  },
};
