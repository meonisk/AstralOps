import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  build: { rollupOptions: { input: { desktop: "index.html", vps: "vps.html" } } },
  server: {
    host: "127.0.0.1",
    port: 5173,
  },
});
