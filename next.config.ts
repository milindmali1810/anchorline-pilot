import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Old per-role links from earlier builds still open: they land on the matching new page.
  async redirects() {
    return [
      { source: "/owner", destination: "/", permanent: true },
      { source: "/karthik/intelligence", destination: "/karthik/news", permanent: true },
      { source: "/karthik/governance", destination: "/karthik/rules", permanent: true },
      { source: "/karthik/operations", destination: "/karthik/costs", permanent: true },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
