import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // A static site, so it can be served from GitHub Pages. Under a sub-path there, NEXT_PUBLIC_BASE_PATH says which.
  output: "export",
  trailingSlash: true,
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
  images: { unoptimized: true },
  // This app lives inside the Meridian repository, which has its own lockfile one level up.
  turbopack: { root: path.join(__dirname) },
};

export default nextConfig;
