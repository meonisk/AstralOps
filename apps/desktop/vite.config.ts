import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "./",
  plugins: [
    vue({
      template: {
        compilerOptions: {
          isCustomElement: (tag) => tag === "astral-appearance",
        },
      },
    }),
    react(),
    tailwindcss(),
  ],
  build: {
    rollupOptions: { input: { desktop: "index.html", vps: "vps.html" } },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
  },
});
