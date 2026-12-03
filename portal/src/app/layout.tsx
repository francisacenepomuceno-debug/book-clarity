import type { ReactNode } from "react";
import { cookies } from "next/headers";
import "./globals.css";
import { ThemeToggle } from "@/app/ThemeToggle";
import { THEME_COOKIE, themeFromCookie } from "@/lib/theme";

export const metadata = { title: "Book Clarity Portal" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = themeFromCookie((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="en" data-theme={theme} suppressHydrationWarning>
      <body>
        {children}
        {/* Shown only on the sign-in and client pages; staff pages have it in the top bar. */}
        <ThemeToggle className="theme-float" />
      </body>
    </html>
  );
}
