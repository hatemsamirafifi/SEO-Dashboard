import { expect, test } from "@playwright/test";
import type { UIMessageChunk } from "ai";
import { z } from "zod";

test.use({ locale: "en-US" });

const requestFrame = z.object({
  type: z.literal("cf_agent_use_chat_request"),
  id: z.string(),
  init: z.object({ body: z.string() }),
});

const session = "sam-3-autonomous-fixture";

test("SAM-3 execution profiles, standalone external mode, progress/cancel, and skills tab", async ({
  page,
}) => {
  await page.route(`**/agents/sam-chat/${session}/get-messages*`, (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route(`**/agents/sam-chat/${session}/trace`, (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.route(`**/agents/sam-chat/${session}/task`, (route) =>
    route.fulfill({ json: null }),
  );
  let cancelCalled = false;
  await page.route(`**/agents/sam-chat/${session}/task/cancel`, (route) => {
    cancelCalled = true;
    return route.fulfill({
      json: {
        taskId: "task_1",
        generationId: "gen_1",
        researchMode: "external_website",
        targetWebsite: "https://example.org",
        executionProfile: "unlimited",
        state: "cancelled",
        stageKey: "researching_keywords",
        completedStepsCount: 1,
        outstandingStepsCount: 2,
        completedToolsCount: 3,
        evidenceCount: 1,
        activeSkills: [{ slug: "human-first-seo-writer", version: "1.0.0" }],
        segmentIndex: 1,
        progressCounters: {
          totalSteps: 10,
          totalToolCalls: 3,
          totalInputTokens: 1000,
          totalOutputTokens: 500,
          elapsedMs: 12000,
          datasetRetrieved: 50,
          datasetTotal: 282,
        },
        partialOutputChars: 120,
        canResume: false,
        canCancel: false,
        blockReason: null,
        pauseReason: null,
        updatedAt: new Date().toISOString(),
      },
    });
  });

  const capturedBodies: Array<Record<string, unknown>> = [];
  await page.routeWebSocket(`**/agents/sam-chat/${session}*`, (socket) => {
    socket.onMessage((data) => {
      const frame = requestFrame.safeParse(JSON.parse(data.toString()));
      if (!frame.success) return;
      capturedBodies.push(
        JSON.parse(frame.data.init.body) as Record<string, unknown>,
      );
      const send = (chunk: UIMessageChunk, done = false) =>
        socket.send(
          JSON.stringify({
            type: "cf_agent_use_chat_response",
            id: frame.data.id,
            body: JSON.stringify(chunk),
            done,
          }),
        );
      socket.send(
        JSON.stringify({
          type: "sam_trace",
          turnId: "turn_sam3",
          ai: { provider: "Ollama Cloud", model: "glm-5.3" },
          events: [],
          task: {
            taskId: "task_1",
            generationId: "gen_1",
            researchMode: "external_website",
            targetWebsite: "https://example.org",
            executionProfile: "unlimited",
            state: "researching",
            stageKey: "researching_keywords",
            completedStepsCount: 1,
            outstandingStepsCount: 2,
            completedToolsCount: 3,
            evidenceCount: 1,
            activeSkills: [
              { slug: "human-first-seo-writer", version: "1.0.0" },
            ],
            segmentIndex: 1,
            progressCounters: {
              totalSteps: 10,
              totalToolCalls: 3,
              totalInputTokens: 1000,
              totalOutputTokens: 500,
              elapsedMs: 12000,
              datasetRetrieved: 50,
              datasetTotal: 282,
            },
            partialOutputChars: 120,
            canResume: false,
            canCancel: true,
            blockReason: null,
            pauseReason: null,
            updatedAt: new Date().toISOString(),
          },
        }),
      );
      send({ type: "start", messageId: "sam3-msg-1" });
      send({ type: "text-start", id: "t1" });
      send({ type: "text-delta", id: "t1", delta: "Analyzing example.org..." });
      send({ type: "text-end", id: "t1" });
    });
  });

  await page.goto("/");
  await page.waitForURL(/\/p\/[^/]+\/?$/, { timeout: 30_000 });
  const projectPath = new URL(page.url()).pathname.replace(/\/$/, "");
  await page.goto(`${projectPath}/sam?s=${session}`);

  // Default profile is Unlimited
  const profileSelect = page.getByLabel("Execution profile");
  await expect(profileSelect).toHaveValue("unlimited");
  await expect(page.getByText(/No task deadline/)).toBeVisible();

  // Switch to standalone External Website mode
  await page.getByLabel("Research mode").selectOption("external_website");
  await page.getByLabel("Target website URL").fill("https://example.org");

  // Send message and verify execution settings forwarded + progress UI visible
  const composer = page.getByRole("textbox", { name: /Ask SAM/i });
  await composer.fill("Research long-tail keywords for example.org");
  await composer.press("Enter");

  await expect(page.getByTestId("sam-research-progress")).toBeVisible();
  await expect(page.getByText("50/282 rows")).toBeVisible();
  await expect(page.getByText("Segment 2")).toBeVisible();

  const sentSettings = capturedBodies[0]?.samExecutionSettings as Record<
    string,
    unknown
  >;
  expect(sentSettings?.profile).toBe("unlimited");
  expect(sentSettings?.researchMode).toBe("external_website");
  expect(sentSettings?.targetWebsite).toBe("https://example.org");

  // Cancel task
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.poll(() => cancelCalled).toBe(true);

  // Visit Skills & MCP tab and verify built-in human-first-seo-writer
  await page.getByRole("button", { name: "Skills & MCP", exact: true }).click();
  await expect(
    page.getByTestId("sam-skill-human-first-seo-writer"),
  ).toBeVisible();
  await expect(page.getByText("External MCP Servers")).toBeVisible();
});

test("SAM-3 standalone /sam route renders without any project selected", async ({
  page,
}) => {
  const standaloneId = "standalone_e2e_fixture";
  await page.route(
    `**/agents/sam-chat/${standaloneId}/get-messages*`,
    (route) => route.fulfill({ json: [] }),
  );
  await page.route(`**/agents/sam-chat/${standaloneId}/trace`, (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.route(`**/agents/sam-chat/${standaloneId}/task`, (route) =>
    route.fulfill({ json: null }),
  );
  await page.routeWebSocket(`**/agents/sam-chat/${standaloneId}*`, () => {
    // Keep socket open without dispatching live LLM inference.
  });

  await page.goto(`/sam?s=${standaloneId}`);
  expect(new URL(page.url()).pathname).toBe("/sam");
  await expect(
    page.getByRole("heading", { name: "Standalone Web Research" }),
  ).toBeVisible();
  await expect(page.getByLabel("Target website")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New Standalone Chat" }),
  ).toBeVisible();
  await expect(page.getByLabel("Execution profile")).toHaveValue("unlimited");

  await page.getByRole("button", { name: "Skills & MCP", exact: true }).click();
  await expect(
    page.getByTestId("sam-skill-human-first-seo-writer"),
  ).toBeVisible();
  await expect(page.getByText("External MCP Servers")).toBeVisible();
});
