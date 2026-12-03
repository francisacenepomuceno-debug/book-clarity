import type { Role } from "@prisma/client";
import { logoutAction } from "@/auth/actions";
import { can } from "@/auth/permissions";
import { outsideDueCount } from "@/billing/outsideDue";
import { ThemeToggle } from "@/app/ThemeToggle";
import { SideNavLinks, type NavGroup } from "@/app/SideNavLinks";

const TZ = process.env.BUSINESS_TZ ?? "America/New_York";
const ROLE_LABEL: Record<Role, string> = { SUPER_ADMIN: "Super Admin", OWNER: "Owner", ADMIN: "Admin" };

/** Staff navigation: a sidebar down the left (a "Menu" button on phones). */
export async function PortalHeader(p: { viewerName: string; role: Role; livemode?: boolean; fetchedAt?: Date; refreshHref?: string }) {
  // In-app reminder: outside-Stripe bills due within 7 days or overdue.
  const outsideDue = can(p.role, "discounts.apply") ? await outsideDueCount() : 0;
  type L = { href: string; label: string; badge?: number };
  const pick = (...l: (L | false)[]) => l.filter(Boolean) as L[];
  const groups: NavGroup[] = [
    {
      title: "Clients",
      links: pick(
        { href: "/", label: "Clients" },
        can(p.role, "onboarding.view") && { href: "/onboarding", label: "Onboarding" },
        can(p.role, "ace.manage") && { href: "/ace", label: "ACE" },
      ),
    },
    {
      title: "Money",
      links: pick(
        can(p.role, "payments.view") && { href: "/payments", label: "Payments" },
        can(p.role, "discounts.apply") && { href: "/payments/outside", label: "Outside payments", badge: outsideDue },
        can(p.role, "reports.view") && { href: "/reports", label: "Reports" },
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
      <form action="/search" method="get" className="topsearch" role="search">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
        <input name="q" type="search" placeholder="Search clients by company, contact or email…" aria-label="Search clients" autoComplete="off" />
      </form>
      <div className="who">
        <ThemeToggle />
        <span className="avatar" aria-hidden="true">{initials}</span>
        <a href="/account" className="who-text" style={{ textDecoration: "none", color: "inherit" }}><strong>{p.viewerName}</strong><small>{ROLE_LABEL[p.role]}</small></a>
      </div>
    </div>
    </>
  );
}
