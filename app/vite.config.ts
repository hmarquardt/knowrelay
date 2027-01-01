import path from "node:path";
import { defineConfig } from "vite";
import { localDevStudioPlugin } from "./localDevPlugin";

export default defineConfig({
  plugins: [localDevStudioPlugin()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        home: path.resolve(__dirname, "index.html"),
        library: path.resolve(__dirname, "library/index.html"),
        explore: path.resolve(__dirname, "explore/index.html"),
        learn: path.resolve(__dirname, "learn/index.html"),
        create: path.resolve(__dirname, "create/index.html"),
        methodology: path.resolve(__dirname, "methodology/index.html"),
        about: path.resolve(__dirname, "about/index.html"),
        privacy: path.resolve(__dirname, "privacy/index.html"),
        terms: path.resolve(__dirname, "terms/index.html"),
        admin: path.resolve(__dirname, "admin/index.html"),
        notFound: path.resolve(__dirname, "404.html"),
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: true,
  },
});
