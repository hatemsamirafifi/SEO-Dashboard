import { defineConfig } from "vitest/config";
import tsConfigPaths from "vite-tsconfig-paths";
import { agentsChatReactFix } from "./vite-plugin-agents-chat-fix";

export default defineConfig({
  plugins: [tsConfigPaths(), agentsChatReactFix()],
  test: {
    environment: "node",
    setupFiles: ["./scripts/vitest-provider-safety.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    restoreMocks: true,
    clearMocks: true,
    testTimeout: 15000,
  },
});
