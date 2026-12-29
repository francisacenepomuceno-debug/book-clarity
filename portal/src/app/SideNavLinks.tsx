"use client";

import { usePathname } from "next/navigation";

export type NavGroup = { title: string; links: { href: string; label: string; badge?: number }[] };

/** Simple outline icons, one per page, drawn on a 24×24 grid. */
const ICONS: Record<string, React.ReactNode> = {
  "/": <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>,
  "/leads": <><path d="M3 4h18l-7 8v6l-4 2v-8z" /></>,
  "/onboarding": <><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="m9 14 2 2 4-4" /></>,
  "/offboarding": <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></>,
  "/ace": <><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 12 10 5 10-5" /><path d="m2 17 10 5 10-5" /></>,
  "/payments": <><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></>,
  "/payments/outside": <><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2" /><path d="M6 12h.01M18 12h.01" /></>,
  "/reports": <><path d="M3 3v18h18" /><path d="M7 16v-5M12 16V8M17 16v-8" /></>,
  "/commissions": <><path d="m19 5-14 14" /><circle cx="6.5" cy="6.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></>,
  "/settings/packages": <><path d="m7.5 4.27 9 5.15" /><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" /></>,
  "/messages": <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m22 7-10 6L2 7" /></>,
  "/audit": <><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></>,
  "/settings/users": <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
  "/settings/launch": <><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><path d="M4 22v-7" /></>,
};

/** The sidebar's links in groups, with the current page highlighted. */
export function SideNavLinks({ groups }: { groups: NavGroup[] }) {
  const path = usePathname() ?? "/";
  const all = groups.flatMap((g) => g.links);
  // The most specific link that matches the current page (so /payments/outside doesn't also light up Payments).
  const active = all
    .filter((l) => (l.href === "/" ? path === "/" || path.startsWith("/clients") || path === "/search" : path === l.href || path.startsWith(`${l.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <>
      {groups.map((g) => (
        <div key={g.title} className="side-group">
          <p className="side-group-title">{g.title}</p>
          <ul className="side-links">
            {g.links.map((l) => (
              <li key={l.href}>
                <a href={l.href} className={l.href === active ? "active" : undefined} aria-current={l.href === active ? "page" : undefined}>
                  <svg className="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[l.href]}</svg>
                  <span className="nav-label">{l.label}</span>
                  {l.badge ? <span className="side-badge" aria-label={`${l.badge} due`}>{l.badge}</span> : null}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
