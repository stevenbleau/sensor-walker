import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// base "./" makes every asset path relative, so the same build works at the root of a domain and
// under a subpath such as https://<user>.github.io/<repo>/. Routes are in the URL hash (src/hooks.ts),
// so a reload under the subpath always asks for index.html.
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: { port: 5173, strictPort: true },
});
