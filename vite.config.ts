import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => {
  const isFirefox = mode === "firefox";
  const manifest = readFileSync(
    new URL(`./manifests/${isFirefox ? "firefox" : "chrome"}.json`, import.meta.url),
    "utf8",
  );

  return {
    base: "./",
    publicDir: false,
    plugins: [
      {
        name: "extension-manifest",
        generateBundle() {
          this.emitFile({
            type: "asset",
            fileName: "manifest.json",
            source: manifest,
          });
        },
      },
    ],
    build: {
      outDir: isFirefox ? "dist-firefox" : "dist",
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
  };
});
