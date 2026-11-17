import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createMorrowApiMiddleware, warmMorrowHost } from "./src/host/morrow-host.mjs";
import { createCreationApiMiddleware, warmCreationHost } from "./src/modules/creation-studio/host/creation-host.mjs";

function morrowApiPlugin() {
  return {
    name: "morrow-api",
    configureServer(server) {
      void warmMorrowHost();
      // Missing/unmounted Library is an expected fail-closed state. Keep the
      // shell alive so the user can open the sole top-level Library manager.
      void warmCreationHost().catch(() => {});
      const creationApi = createCreationApiMiddleware();
      server.middlewares.use(createMorrowApiMiddleware());
      server.middlewares.use(creationApi);
    },
  };
}

export default defineConfig({
  base: "./",
  server: { warmup: { clientFiles: ["./src/main.jsx"] } },
  plugins: [react(), morrowApiPlugin()],
});
