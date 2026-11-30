import node from "@astrojs/node";
import { defineConfig } from "astro/config";
import { createHash } from "node:crypto";
import { INITIAL_THEME_SCRIPT } from "./src/shared/initial-theme";

const initialThemeScriptHash = `sha256-${createHash("sha256")
  .update(INITIAL_THEME_SCRIPT)
  .digest("base64")}` as `sha256-${string}`;

export default defineConfig({
  output: "server",
  adapter: node({
    mode: "standalone",
  }),
  build: {
    // The site stylesheet is small and contains the complete initial layout.
    // Keeping it in the HTML prevents a separate CSS request from racing the
    // eagerly discovered profile image.
    inlineStylesheets: "always",
  },
  vite: {
    ssr: {
      // Bundle this package so Vite resolves its internal ESM import during
      // the build instead of leaving it external for Node to resolve.
      noExternal: ["@material/material-color-utilities"],
    },
  },
  markdown: { syntaxHighlight: false },
  security: {
    checkOrigin: true,
    csp: {
      directives: [
        "default-src 'none'",
        "connect-src 'self'",
        "worker-src 'self'",
        "font-src https://fonts.gstatic.com",
        "img-src 'self' data: https://api.lanyard.rest https://cdn.discordapp.com https://lastfm.freetls.fastly.net https://lastfm-img.freetls.fastly.net https://images.igdb.com",
        "base-uri 'none'",
        "form-action 'none'",
        "object-src 'none'",
      ],
      styleDirective: {
        resources: ["'self'", "https://fonts.googleapis.com"],
      },
      scriptDirective: {
        // Astro does not automatically hash scripts marked `is:inline`.
        hashes: [initialThemeScriptHash],
      },
    },
  },
});
