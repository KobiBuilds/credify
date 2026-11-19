import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  transpilePackages: ["@credify/react-shared", "@credify/helpers"],
};

export default nextConfig;
