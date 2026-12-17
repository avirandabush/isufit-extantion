import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        importer: "index.html",
        "isufit-content": "src/isufit-content.ts",
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "isufit-content"
            ? "isufit-content.js"
            : "assets/[name]-[hash].js",
      },
    },
  },
});
