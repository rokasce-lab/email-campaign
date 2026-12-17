import { defineConfig } from "vitest/config";
import fs from "node:fs";
import path from "node:path";

/**
 * `.env` and `.env.local` are loaded here because vitest, unlike `next dev`,
 * does not read them — and the live AI suite needs a real key. Config is
 * evaluated before the workers spawn, so what lands in `process.env` here is
 * inherited by the tests. Precedence matches Next: `.env.local` wins.
 */
for (const file of [".env", ".env.local"]) {
  const full = path.resolve(process.cwd(), file);
  if (fs.existsSync(full)) process.loadEnvFile(full);
}

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
  // tsconfig keeps JSX for Next to compile; components rendered in a test need React's own runtime.
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: { "@": path.resolve(process.cwd(), "src") },
  },
});
