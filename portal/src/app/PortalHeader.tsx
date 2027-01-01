import type { Role } from "@prisma/client";
import { logoutAction } from "@/auth/actions";
import { can } from "@/auth/permissions";
import { outsideDueCount } from "@/billing/outsideDue";
import { ghlTokenProblem } from "@/notify/ghlHealth";
import { fmtDate } from "@/lib/format";
import { TopSearch } from "@/app/TopSearch";
import { ThemeToggle } from "@/app/ThemeToggle";
import { ROLE_LABEL } from "@/users/roles";
import { SideNavLinks, type NavGroup } from "@/app/SideNavLinks";

const TZ = process.env.BUSINESS_TZ ?? "America/New_York";

/** Staff navigation: a sidebar down the left (a "Menu" button on phones). */
export async function PortalHeader(p: { viewerName: string; role: Role; livemode?: boolean; fetchedAt?: Date; refreshHref?: string }) {
  // In-app reminder: outside-Stripe bills due within 7 days or overdue.
  const outsideDue = can(p.role, "discounts.apply") ? await outsideDueCount() : 0;
  // GHL refusing the portal's token means no client notice, receipt or sign-in email is going out.
  const ghlProblem = can(p.role, "audit.view") ? await ghlTokenProblem() : null;
  type L = { href: string; label: string; badge?: number };
  const pick = (...l: (L | false)[]) => l.filter(Boolean) as L[];
  const groups: NavGroup[] = [
    {
      title: "Clients",
      links: pick(
        { href: "/", label: "Clients" },
        can(p.role, "leads.view") && { href: "/leads", label: "Leads" },
        can(p.role, "onboarding.view") && { href: "/onboarding", label: "Onboarding" },
        can(p.role, "onboarding.view") && { href: "/offboarding", label: "Offboarding" },
        can(p.role, "ace.manage") && { href: "/ace", label: "ACE" },
      ),
    },
    {
      title: "Money",
      links: pick(
        can(p.role, "payments.view") && { href: "/payments", label: "Payments" },
        can(p.role, "discounts.apply") && { href: "/payments/outside", label: "Outside payments", badge: outsideDue },
        can(p.role, "reports.view") && { href: "/reports", label: "Reports" },
        can(p.role, "reports.view") && { href: "/reports/biweekly", label: "Bi-weekly report" },
        can(p.role, "commissions.view") && { href: "/commissions", label: "Commissions" },
      ),
    },
    {
      title: "Setup",
      links: pick(
        can(p.role, "ace.manage") && { href: "/settings/packages", label: "Packages" },
        can(p.role, "audit.view") && { href: "/messages", label: "Messages" },
        can(p.role, "audit.view") && { href: "/audit", label: "Audit" },
        can(p.role, "users.manage") && { href: "/settings/users", label: "Users" },
        can(p.role, "settings.manage") && { href: "/settings/launch", label: "Launch" },
      ),
    },
  ].filter((g) => g.links.length > 0);
  const initials = p.viewerName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "BC";
  return (
    <>
    <header className="sidebar">
      <h1 className="brand">
        <a href="/" aria-label="Book Clarity client portal: home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/book-clarity-logo.png" alt="Book Clarity" width={148} height={40} />
          <span className="brand-sub">Client Portal</span>
        </a>
      </h1>
      {/* Phones: the Menu button opens the panel (no script needed). */}
      <input type="checkbox" id="side-toggle" className="side-toggle" aria-label="Open the menu" />
      <label htmlFor="side-toggle" className="side-toggle-btn">Menu{outsideDue ? <span className="side-badge">{outsideDue}</span> : null}</label>
      <div className="side-panel">
        <nav aria-label="Main">
          <SideNavLinks groups={groups} />
        </nav>
        <div className="side-foot">
          {p.fetchedAt && (
            <p className="side-data">
              {p.livemode ? "Live Stripe data" : "Stripe TEST data"}
              <br />
              updated {p.fetchedAt.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" })}
              {p.refreshHref && <> · <a href={p.refreshHref}>Refresh</a></>}
            </p>
          )}
          <p className="side-user"><a href="/account">{p.viewerName}</a> <small>· My account</small></p>
          <form action={logoutAction}>
            <button className="linklike">Sign out</button>
          </form>
        </div>
      </div>
    </header>
    <div className="topbar">
      <TopSearch />
      <div className="who">
        <ThemeToggle />
        <span className="avatar" aria-hidden="true">{initials}</span>
        <a href="/account" className="who-text" style={{ textDecoration: "none", color: "inherit" }}><strong>{p.viewerName}</strong><small>{ROLE_LABEL[p.role]}</small></a>
      </div>
    </div>
    {ghlProblem && (
      <div className="ghl-banner" role="alert">
        <strong>Messages are not going out.</strong> GoHighLevel is refusing the portal&apos;s token ({ghlProblem.failed} failed since {fmtDate(ghlProblem.since)}). Receipts, notices, reminders and sign-in codes are not being delivered. Replace <code>GHL_API_TOKEN</code> in Vercel with a current token and redeploy, then resend what failed on the <a href="/messages?status=FAILED">Messages page</a>. This message clears itself once one message goes out.
      </div>
    )}
    </>
  );
}
