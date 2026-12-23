import { defineConfig } from "vitest/config";
import path from "node:path";
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  test: { testTimeout: 30000, hookTimeout: 30000, environment: "node" },
});
