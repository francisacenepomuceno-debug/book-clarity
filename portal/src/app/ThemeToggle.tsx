"use client";

import { THEME_COOKIE } from "@/lib/theme";

/**
 * Switches the portal between light and dark. The choice is kept in a cookie on this device (so the server can render
 * the right theme on the next page with no flash). Both icons are drawn and CSS shows the one that applies.
 */
export function ThemeToggle({ className = "" }: { className?: string }) {
  function toggle() {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try {
      document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=31536000; SameSite=Lax`;
    } catch {
      // Cookies blocked: the theme still changes for this page.
    }
  }
  return (
    <button type="button" className={`theme-toggle ${className}`.trim()} onClick={toggle} aria-label="Switch between light and dark theme" title="Switch between light and dark theme">
      <svg className="ico-moon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
      <svg className="ico-sun" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
      <span className="theme-label"><span className="to-dark">Dark</span><span className="to-light">Light</span></span>
    </button>
  );
}
