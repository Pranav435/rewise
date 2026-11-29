import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";
import basicSsl from "@vitejs/plugin-basic-ssl";

export default defineConfig({
  resolve: {
    alias: { "@shared": fileURLToPath(new URL("./src/shared", import.meta.url)) },
  },
  plugins: [
    react(),
    // Mock builds (e2e: FORCE_MOCK=1) never call Workers AI, so they need no Cloudflare login.
    cloudflare({ remoteBindings: process.env.FORCE_MOCK !== "1" }),
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: {
        id: "/",
        name: "Rewise",
        short_name: "Rewise",
        description: "Study out loud. Rewise listens, then shows what you know and where the gaps are.",
        start_url: "/?source=pwa",
        scope: "/",
        display: "standalone",
        orientation: "portrait",
        lang: "en",
        categories: ["education"],
        background_color: "#f2f1ee",
        theme_color: "#f2f1ee",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        shortcuts: [
          {
            name: "Start session",
            short_name: "Start",
            url: "/?start=1",
            icons: [{ src: "/icons/shortcut-start-96.png", sizes: "96x96", type: "image/png" }],
          },
        ],
      },
      workbox: {
        // Shell, lazy chunks (report, resources, bundled sample data) and the icons. The mock-speech
        // golden fixtures g02..g15 are dev/demo data fetched on demand, so they stay out of the precache.
        globPatterns: ["**/*.{html,js,css,png,svg,webmanifest}", "**/*-latin-*.woff2"],
        // The recap's neural voice (worker, ONNX Runtime, espeak-ng) loads on first use and caches itself
        // (src/client/audio/piper), so installing the app does not download it.
        globIgnores: ["**/assets/g0[2-9]-*.js", "**/assets/g1[0-9]-*.js", "**/assets/piper.worker-*.js"],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        // The server is never a cache: reports live in IndexedDB. No runtimeCaching on purpose.
        cleanupOutdatedCaches: true,
        clientsClaim: true,
      },
    }),
    ...(process.env.HTTPS === "1" ? [basicSsl()] : []),
  ],
});
