import { createHash } from "node:crypto";

/** Fields a client may leave empty. */
const OPTIONAL = new Set(["address2"]);

export type ContractMarks = {
  checks?: Record<string, boolean>;
  choices?: Record<string, number>;
  signatures?: Record<string, string>;
  signedAt?: Record<string, string>;
};

/** Short version id of a template: the first 12 hex chars of its SHA-256. */
export function contractVersion(template: string): string {
  return createHash("sha256").update(template).digest("hex").slice(0, 12);
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Pure: fills a contract template. Checks, choices and signatures show their chosen/signed state. */
export function renderContract(
  template: string,
  values: Record<string, string>,
  marks: ContractMarks = {},
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = template.replace(/\{\{([^}]+)\}\}/g, (_, raw: string) => {
    const [head, ...rest] = raw.split("|");
    const [kind, name] = head.includes(":") ? head.split(":") : ["field", head];
    if (kind === "check") return marks.checks?.[name] ? "[x]" : "[ ]";
    if (kind === "choice") return rest.map((opt, i) => `${marks.choices?.[name] === i ? "(•)" : "( )"} ${opt}`).join("\n");
    if (kind === "signature") {
      const who = marks.signatures?.[name];
      if (who) return `Signed electronically by ${who}${marks.signedAt?.[name] ? ` on ${marks.signedAt[name]}` : ""}`;
      return name === "provider" ? "Awaiting countersignature by Book Clarity, LLC" : "Not yet signed";
    }
    const v = values[name] ?? "";
    if (!v.trim() && !OPTIONAL.has(name) && !missing.includes(name)) missing.push(name);
    return v;
  });
  return { text, missing };
}

/** Which repo template a package uses, by name. */
export function contractFileFor(packageName: string): string | null {
  const n = packageName.toLowerCase();
  if (n.includes("custom")) return "enterprise-custom.txt";
  if (n.includes("enterprise")) return "enterprise.txt";
  if (n.includes("growth")) return "growth.txt";
  if (n.includes("essential")) return "essentials.txt";
  return null;
}

/**
 * Pure: a package contract reworded for a client whose onboarding fee was waived (approved by Book Clarity,
 * 2026-11-21): no fee, and the first month is charged at signup, then on that date each month.
 */
export function waivedFeeTemplate(template: string): string {
  return template
    .replace(
      "Your onboarding fee of {{onboarding_fee}} is charged when you sign up. Your first monthly retainer of {{monthly_amount}} is charged 14 days later, on your monthly billing date.",
      "Your onboarding fee has been waived. Your first monthly retainer of {{monthly_amount}} is charged when you sign up, and then on the same date each month (your monthly billing date).",
    )
    .replace(
      " for the onboarding fee invoice upon signing, in the amount of {{onboarding_fee}}, and to continue auto-debiting the amount of {{monthly_amount}} each month on my monthly billing date (14 days after the onboarding fee is paid) thereafter.",
      " in the amount of {{monthly_amount}} when I sign up and each month on my monthly billing date thereafter. The onboarding fee has been waived.",
    )
    .replaceAll("begins 14 days after the onboarding fee is paid", "begins when you sign up")
    .replaceAll(" (14 days after the onboarding fee is paid)", "");
}

/**
 * Pure: a package contract reworded for an ACE client (owner, 2026-11-23). ACE prepays the first 6 months including
 * onboarding, so nothing is charged at signup; billing starts only if the client agrees to continue after the ACE
 * period and sets up a payment method.
 */
export function aceTemplate(template: string): string {
  return template
    .replace(
      "Monthly billing for all Bookkeeping Retainers begins 14 days after the onboarding fee is paid and recurs on that same date each month (your monthly billing date).",
      "Your first 6 months of service, including onboarding, are prepaid through the ACE program, so nothing is billed to you during that time. Monthly billing begins only if you agree to continue after the ACE period ends and set up a payment method for auto-pay; it then recurs on that same date each month (your monthly billing date).",
    )
    .replace(
      "Your onboarding fee of {{onboarding_fee}} is charged when you sign up. Your first monthly retainer of {{monthly_amount}} is charged 14 days later, on your monthly billing date.",
      "There is no onboarding fee and nothing is charged when you sign up. If you choose to continue after the ACE period, your monthly retainer of {{monthly_amount}} is charged on your monthly billing date.",
    )
    .replace(
      "I {{signer_name}} authorize Book Clarity, LLC to electronically debit my bank account, credit card account or Stripe Link account used through the secure payment portal with Stripe for the onboarding fee invoice upon signing, in the amount of {{onboarding_fee}}, and to continue auto-debiting the amount of {{monthly_amount}} each month on my monthly billing date (14 days after the onboarding fee is paid) thereafter.",
      "I {{signer_name}} understand that my first 6 months of service are prepaid through the ACE program and that nothing will be charged to me now. If I agree to continue after the ACE period, I will set up a payment method through the secure payment portal with Stripe and authorize Book Clarity, LLC to auto-debit the amount of {{monthly_amount}} each month on my monthly billing date from then on.",
    );
}

/**
 * Pure: a package contract reworded for an ACE client who continues after their prepaid months. There is no onboarding
 * fee, no QuickBooks question (already answered at onboarding), and billing starts the day after the ACE period ends.
 * `startsOn` is a ready-to-read date such as "June 4, 2027".
 */
export function aceContinuationTemplate(template: string, o: { startsOn: string; packageName: string }): string {
  return template
    .replace("Contract Agreement\nDate: {{date}}", `Continuation Agreement (after your ACE-sponsored period)\nPackage: ${o.packageName}\nDate: {{date}}`)
    .replace(
      "Monthly billing for all Bookkeeping Retainers begins 14 days after the onboarding fee is paid and recurs on that same date each month (your monthly billing date).",
      `Your ACE-sponsored period ends the day before ${o.startsOn}. Monthly billing begins on ${o.startsOn} and recurs on that same date each month (your monthly billing date).`,
    )
    .replace(
      "Your onboarding fee of {{onboarding_fee}} is charged when you sign up. Your first monthly retainer of {{monthly_amount}} is charged 14 days later, on your monthly billing date.",
      `There is no onboarding fee. Your monthly retainer of {{monthly_amount}} is first charged on ${o.startsOn}, and then on your monthly billing date.`,
    )
    .replace(
      "I {{signer_name}} authorize Book Clarity, LLC to electronically debit my bank account, credit card account or Stripe Link account used through the secure payment portal with Stripe for the onboarding fee invoice upon signing, in the amount of {{onboarding_fee}}, and to continue auto-debiting the amount of {{monthly_amount}} each month on my monthly billing date (14 days after the onboarding fee is paid) thereafter.",
      `I {{signer_name}} authorize Book Clarity, LLC to electronically debit my bank account, credit card account or Stripe Link account used through the secure payment portal with Stripe in the amount of {{monthly_amount}} each month, starting on ${o.startsOn} and on my monthly billing date thereafter.`,
    )
    .replace(/\n\{\{choice:quickbooks\|[^}]*\}\}\n/, "\n");
}
