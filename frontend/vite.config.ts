import { defineConfig, loadEnv } from "vite";
export default defineConfig(({ mode }) => {
  const target =
    loadEnv(mode, process.cwd(), "API_").API_TARGET || "http://127.0.0.1:8000";
  return {
    server: {
      host: "127.0.0.1",
      port: 5180,
      strictPort: true,
      proxy: {
        "^/(auth|fridge|products|categories|entries|batches|recipes|cookings|reports|write-offs|write-off-reasons|health|docs|redoc|openapi\\.json)(/|[?]|$)":
          target,
      },
    },
  };
});
