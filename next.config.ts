import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Avoids SegmentViewNode / corrupted client manifest 500s in dev
    devtoolSegmentExplorer: false,
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [{ key: "Cache-Control", value: "no-store, must-revalidate" }],
      },
    ];
  },
};

export default nextConfig;
