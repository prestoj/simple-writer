import { defineConfig } from "vite";

// Tauri expects a fixed dev port and quiet output.
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    // es2022 so top-level await (used to lazy-load the Tauri APIs) is allowed.
    // The app only ever runs in a modern Tauri webview, so this is safe.
    target: "es2022",
    minify: "esbuild",
    sourcemap: false,
  },
});
