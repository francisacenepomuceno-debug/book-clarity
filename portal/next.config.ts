import type { NextConfig } from "next";

/**
 * Browser protections on every response. The pages can only be framed by the portal itself (the Messages page
 * previews emails in a sandboxed same-origin frame); no other site can put them in a frame.
 */
export const securityHeaders = [
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  // The default package contracts are read from portal/contracts at runtime; the logo is embedded in PDFs.
  outputFileTracingIncludes: { "/**": ["./contracts/**", "./public/brand/**"] },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
