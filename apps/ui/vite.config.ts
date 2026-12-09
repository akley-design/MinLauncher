import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The dev server has to listen on a fixed port: the Tauri shell points at
// it by that address, and the port must not move when another project
// happens to use 1420.
export default defineConfig({
  plugins: [react()],

  // Tauri serves the frontend from a custom protocol, so the assets have
  // to be relative to the root of the document.
  base: "./",

  server: {
    port: 1420,
    strictPort: true,
    host: "localhost",
  },

  build: {
    // The launcher has to start fast, so the bundle is kept small and the
    // code is split per route.
    target: "es2022",
    // Vite 8 builds with rolldown, and the minifier that ships with it
    // is the one written in Rust. The esbuild one is not bundled and
    // would have to be installed on its own.
    minify: "oxc",
    sourcemap: false,
    chunkSizeWarningLimit: 300,
    // Keep the shared libraries in stable vendor chunks so that the entry
    // bundle does not have to reparse them on every route change.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (/node_modules[/\\](react|react-dom|scheduler|react-is)[/\\]/.test(id))
            return "vendor-react";
          if (/node_modules[/\\]@tanstack[/\\]/.test(id)) return "vendor-tanstack";
          if (/node_modules[/\\]@supabase[/\\]/.test(id)) return "vendor-supabase";
          if (/node_modules[/\\]three[/\\]/.test(id)) return "vendor-three";
          return;
        },
      },
    },
  },
});
