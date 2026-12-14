import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

// oxlint-disable-next-line import/first -- Cloudflare workers mock must precede server tool imports
import { registerOpenSeoMcpTools } from "./server";

describe("OpenSEO MCP tool registry", () => {
  it("registers every MCP tool uniquely against McpServer without duplicate names", () => {
    const server = new McpServer({
      name: "OpenSEO MCP Test",
      version: "0.0.1",
    });
    const registeredNames: string[] = [];
    const originalRegisterTool = server.registerTool.bind(server);
    vi.spyOn(server, "registerTool").mockImplementation(((
      name: string,
      ...rest: unknown[]
    ) => {
      registeredNames.push(name);
      return Reflect.apply(originalRegisterTool, server, [name, ...rest]);
    }) as typeof server.registerTool);

    expect(() => registerOpenSeoMcpTools(server)).not.toThrow();

    const uniqueNames = new Set(registeredNames);
    expect(registeredNames.length).toBeGreaterThan(30);
    expect(uniqueNames.size).toBe(registeredNames.length);
    expect(
      registeredNames.filter((name) => name === "get_keyword_gap"),
    ).toHaveLength(1);
    expect(
      registeredNames.filter((name) => name === "get_kgr_cached_intelligence"),
    ).toHaveLength(1);
    expect(uniqueNames.has("whoami")).toBe(true);
    expect(uniqueNames.has("list_projects")).toBe(true);
    expect(uniqueNames.has("research_keywords")).toBe(true);
    expect(uniqueNames.has("get_mangools_cached_intelligence")).toBe(true);
    expect(uniqueNames.has("get_serper_cached_keywords")).toBe(true);
    expect(uniqueNames.has("get_keyword_metrics")).toBe(true);
    expect(uniqueNames.has("get_search_console_performance")).toBe(true);
  });
});
