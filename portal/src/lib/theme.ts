export type Theme = "light" | "dark";
export const THEME_COOKIE = "bc_theme";

/** Light unless the visitor has chosen dark on this device. */
export function themeFromCookie(value: string | undefined | null): Theme {
  return value === "dark" ? "dark" : "light";
}
