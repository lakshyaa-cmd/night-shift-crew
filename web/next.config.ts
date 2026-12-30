import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  output: "export",
  // The site reads ../runs at build time, so the repo is the root.
  turbopack: { root: path.join(import.meta.dirname, "..") },
};

export default config;
