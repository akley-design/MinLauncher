import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  publicDir: "../ui/public",
  build: {
    target: "es2022",
    minify: "oxc",
    sourcemap: false,
    chunkSizeWarningLimit: 300,
    // Keep the large vendor libraries out of the entry chunk: the site
    // only needs them after the visitor reaches the relevant page.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/three")) return "three";
          if (id.includes("node_modules/@supabase")) return "supabase";
          if (id.includes("node_modules/react-dom") || id.includes("node_modules/react/"))
            return "react";
          return undefined;
        },
      },
    },
  },
});
