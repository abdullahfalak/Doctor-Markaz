import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), fullscreen=(self), display-capture=(self)",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
