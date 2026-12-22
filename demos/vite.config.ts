import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // One HTML file per page, so a demo loads only its own code.
  build: { rollupOptions: { input: ["index.html", "ticket-router/index.html"] } },
});
