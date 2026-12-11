import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Old per-role links from earlier builds still open: they land on the matching new page.
  async redirects() {
    return [
      { source: "/owner", destination: "/", permanent: true },
      { source: "/family", destination: "/#family", permanent: true },
      { source: "/karthik", destination: "/#trades", permanent: true },
      { source: "/karthik/holdings", destination: "/#holdings", permanent: true },
      { source: "/karthik/news", destination: "/#news", permanent: true },
      { source: "/karthik/intelligence", destination: "/#news", permanent: true },
      { source: "/karthik/rules", destination: "/#rules", permanent: true },
      { source: "/karthik/governance", destination: "/#rules", permanent: true },
      { source: "/karthik/costs", destination: "/#costs", permanent: true },
      { source: "/karthik/operations", destination: "/#costs", permanent: true },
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
