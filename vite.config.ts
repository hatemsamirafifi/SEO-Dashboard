import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { defineConfig, loadEnv } from "vite";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { devtools } from "@tanstack/devtools-vite";
import { leanWorkerBundle } from "./vite-plugin-lean-worker-bundle";
import { agentsChatReactFix } from "./vite-plugin-agents-chat-fix";
import { assertIsolatedE2ePersistPath } from "./scripts/e2e-isolation-guard.mjs";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const port = process.env.PORT
    ? Number(process.env.PORT)
    : env.PORT
      ? Number(env.PORT)
      : 3001;
  const showDevtools = env.VITE_SHOW_DEVTOOLS !== "false";
  const allowedHosts = [
    "open-seo-dev",
    env.ALLOWED_HOST,
    process.env.ALLOWED_HOST,
    env.BETTER_AUTH_URL ? new URL(env.BETTER_AUTH_URL).hostname : undefined,
  ].filter((host): host is string => Boolean(host));
  const emitSourcemaps = env.POSTHOG_SOURCEMAPS === "true";

  // E2E must never touch the active `.wrangler/state/v3` D1/R2 data. The
  // isolated server runner sets this to a disposable temp directory; fail
  // closed if it is missing or points anywhere near the active state.
  const e2ePersistDir =
    mode === "e2e"
      ? (() => {
          const requested =
            process.env.OPENSEO_E2E_PERSIST_DIR ?? env.OPENSEO_E2E_PERSIST_DIR;
          if (!requested) {
            throw new Error(
              "[e2e-isolation] OPENSEO_E2E_PERSIST_DIR must be set when running Vite in e2e mode. Use `node scripts/e2e-isolated-server.mjs`.",
            );
          }
          return assertIsolatedE2ePersistPath(requested, process.cwd())
            .persistPath;
        })()
      : null;

  return {
    envPrefix: [
      "VITE_",
      "AUTH_MODE",
      "BYPASS_EMAIL_VERIFICATION",
      "POSTHOG_PUBLIC_KEY",
      "POSTHOG_HOST",
      "TURNSTILE_SITE_KEY",
    ],
    server: {
      allowedHosts,
      host: true,
      port,
      hmr: {
        overlay: false,
      },
      watch: {
        ignored: [
          "**/.git/**",
          "**/.wrangler/**",
          "**/.agents/**",
          "**/dist/**",
          "**/coverage/**",
          "**/.logs/**",
          "**/docs/**",
          "**/release-notes/**",
          "**/specs/**",
          "**/badseo/**",
          "**/web/**",
          "**/.pnpm-store/**",
          "**/.claude/**",
          "**/.codex/**",
          "**/.opencode/**",
          "**/.specify/**",
          "**/.vscode/**",
          "**/e2e/**",
          "**/planning/**",
          "**/drizzle/**",
          "**/drizzle-pg/**",
          "**/scripts/**",
          "**/*.md",
          "**/*.mdx",
          "**/*.log",
          "**/*.test.*",
          "**/*.spec.*",
        ],
      },
    },
    preview: {
      allowedHosts,
      host: true,
      port,
    },
    build: {
      sourcemap: emitSourcemaps,
      outDir: emitSourcemaps ? "dist-sourcemaps" : "dist",
    },
    esbuild: {
      // Emit every chunk as pure ASCII: esbuild rewrites each non-ASCII
      // character in string, regex, and identifier tokens as a \uXXXX escape.
      // V8 stores files containing characters outside Latin-1 at 2 bytes per char,
      // which doubles the worker chunk memory from 7.8MB to 15.5MB in the 128MB isolate heap.
      charset: "ascii",
    },
    plugins: [
      leanWorkerBundle(),
      agentsChatReactFix(),
      showDevtools
        ? devtools({
            consolePiping: {
              enabled: false,
            },
          })
        : null,
      cloudflare({
        configPath: "./wrangler.jsonc",
        viteEnvironment: { name: "ssr" },
        ...(e2ePersistDir
          ? {
              persistState: { path: e2ePersistDir },
              remoteBindings: false,
              config: (userConfig) => ({
                vars: {
                  ...userConfig.vars,
                  ...(process.env.SAM_MCP_CREDENTIALS_ENCRYPTION_KEY
                    ? {
                        SAM_MCP_CREDENTIALS_ENCRYPTION_KEY:
                          process.env.SAM_MCP_CREDENTIALS_ENCRYPTION_KEY,
                      }
                    : {}),
                  ...(process.env.OPENSEO_E2E_WP_FIXTURE === "1"
                    ? {
                        SAM_EXTERNAL_MCP_ENABLED:
                          process.env.SAM_EXTERNAL_MCP_ENABLED ?? "false",
                        SAM_EXTERNAL_MCP_EGRESS_MODE:
                          process.env.SAM_EXTERNAL_MCP_EGRESS_MODE ??
                          "disabled",
                        SAM_MCP_GATEWAY_URL:
                          process.env.SAM_MCP_GATEWAY_URL ?? "",
                        SAM_MCP_GATEWAY_TOKEN:
                          process.env.SAM_MCP_GATEWAY_TOKEN ?? "",
                        SAM_MCP_GATEWAY_CALLER:
                          process.env.SAM_MCP_GATEWAY_CALLER ?? "",
                      }
                    : {}),
                },
              }),
            }
          : {}),
      }),
      tanstackStart(),
      tailwindcss(),
      viteReact(),
      tsConfigPaths(),
    ],
  };
});
