import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  // Read only PORT; never bundle or expose the Upstox token to Vite's frontend.
  const env = loadEnv(mode, process.cwd(), "PORT");
  const apiPort = Number(env.PORT || 3001);
  return {
    plugins: [react()],
    server: {
      host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${apiPort}` },
    },
  };
});
