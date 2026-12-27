import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
const target = "http://127.0.0.1:" + (process.env.PORT || 3000);
export default defineConfig({
  define: {
    __PUBLIC_DEMO__: JSON.stringify(process.env.NODE_ENV === "production"),
  },
  plugins: [tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    cors: false,
    fs: {
      deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.browsers/**"],
    },
    watch: { ignored: ["**/.browsers/**"] },
    proxy: {
      "/api": { target, timeout: 0, proxyTimeout: 0 },
      "/ready": target,
      "/health": target,
    },
  },
  build: {
    rolldownOptions: {
      onwarn(warning, warn) {
        if (
          warning.code === "MODULE_LEVEL_DIRECTIVE" &&
          warning.message.includes("use client")
        )
          return;
        warn(warning);
      },
    },
  },
});
