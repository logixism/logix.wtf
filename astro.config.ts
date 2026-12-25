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
    // The only bodies the site reads are the swarm's tiny position updates; anything bigger (a chunked body
    // has no Content-Length to check) is refused rather than buffered (the adapter's default is 1 GiB).
    bodySizeLimit: 4096,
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
  // The site serves its images as they are and never uses astro:assets, so Astro's /_image endpoint is
  // switched off: it would resize any of them on request, at any size and format, each a new URL no cache
  // absorbs (free CPU for anyone to burn). Using <Image> on demand would need this removed.
  image: { endpoint: { route: "/_image", entrypoint: "./src/server/no-image-endpoint.ts" } },
  security: {
    checkOrigin: true,
    // Coolify's proxy talks to the app over http; trusting its X-Forwarded-Host / -Proto for the public domain
    // makes Astro.url https://logix.wtf, so same-site POSTs (the visitor counter) pass checkOrigin.
    allowedDomains: [{ hostname: "logix.wtf", protocol: "https" }],
    csp: {
      directives: [
        "default-src 'none'",
        "connect-src 'self'",
        "media-src 'self'",
        "worker-src 'self'",
        "font-src 'self' https://fonts.gstatic.com",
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
