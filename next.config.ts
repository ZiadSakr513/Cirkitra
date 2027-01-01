import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Development Strict Mode double-invokes every render, which roughly halves
  // frame rate in this render-heavy canvas + live physics editor. Production
  // never double-renders; keep the interactive dev shell single-pass.
  reactStrictMode: false,
  // The API route's headless validation probe loads the MuJoCo Wasm loader at
  // runtime on Node. Keep it external so the loader resolves its sibling
  // mujoco.wasm file from node_modules instead of a server chunk directory.
  serverExternalPackages: ["@mujoco/mujoco", "occt-import-js", "brepjs", "occt-wasm"],
  turbopack: {
    resolveAlias: {
      // @mujoco/mujoco's Emscripten loader mentions Node builtins inside dead
      // Node-only branches. Map them to an empty browser module so the WASM
      // loader can be bundled for the Web Worker.
      module: { browser: "./lib/empty-browser-module.ts" },
      fs: { browser: "./lib/empty-browser-module.ts" },
      path: { browser: "./lib/empty-browser-module.ts" },
      url: { browser: "./lib/empty-browser-module.ts" },
      crypto: { browser: "./lib/empty-browser-module.ts" },
    },
  },
  async headers() {
    const headers = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
      { key: "X-DNS-Prefetch-Control", value: "off" },
      ...(process.env.NODE_ENV === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
    ];
    return [{ source: "/:path*", headers }];
  },
};

export default nextConfig;
