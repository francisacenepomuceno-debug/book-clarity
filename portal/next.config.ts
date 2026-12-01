import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The default package contracts are read from portal/contracts at runtime; the logo is embedded in PDFs.
  outputFileTracingIncludes: { "/**": ["./contracts/**", "./public/brand/**"] },
};
export default nextConfig;
