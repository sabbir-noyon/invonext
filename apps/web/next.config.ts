import type { NextConfig } from "next";

function apiOrigin(): string {
  const value = process.env.INVONEXT_API_ORIGIN ?? "http://127.0.0.1:3321";
  const configError = "INVONEXT_API_ORIGIN must be an HTTP or HTTPS origin.";
  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    throw new Error(configError);
  }

  if (
    (origin.protocol !== "http:" && origin.protocol !== "https:") ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(configError);
  }

  return origin.origin;
}

const config: NextConfig = {
  poweredByHeader: false,
  experimental: { cpus: 1 },
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${apiOrigin()}/api/v1/:path*`,
      },
    ];
  },
};

export default config;
