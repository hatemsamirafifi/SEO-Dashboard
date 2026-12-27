// Project-independent standalone SAM research sessions (SAM-3).
//
// Stored in Cloudflare KV per organization with a per-session lookup binding
// that is strictly validated against the caller's organization and user. No
// database rows (and no `projects` row) are created for standalone sessions.
// The in-memory Map fallback is available only in test runtimes.

import { z } from "zod";
import { resolveSamKvEnv, type SamKvNamespace } from "./samKvBinding";

export const STANDALONE_SESSION_ID_PREFIX = "standalone_";

export const standaloneSamSessionSchema = z.object({
  id: z.string().min(1).max(160).startsWith(STANDALONE_SESSION_ID_PREFIX),
  organizationId: z.string().min(1).max(160),
  userId: z.string().min(1).max(160),
  title: z.string().min(1).max(200),
  targetWebsite: z.string().max(2048).nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type StandaloneSamSession = z.infer<typeof standaloneSamSessionSchema>;

const standaloneSessionListSchema = z.array(z.unknown());

const standaloneLookupSchema = z.object({
  organizationId: z.string().min(1).max(160),
  userId: z.string().min(1).max(160),
});

const memoryBacking = new Map<string, string>();
const memoryKv: SamKvNamespace = {
  get: (key) => Promise.resolve(memoryBacking.get(key) ?? null),
  put: (key, value) => {
    memoryBacking.set(key, value);
    return Promise.resolve();
  },
  delete: (key) => {
    memoryBacking.delete(key);
    return Promise.resolve();
  },
};

export function resetStandaloneSessionMemoryStoreForTests(): void {
  memoryBacking.clear();
}

type StandaloneEnv = { KV?: unknown };

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" ||
    process.env.VITEST === "true" ||
    Boolean(process.env.VITEST_POOL_ID)
  );
}

async function resolveKv(env?: StandaloneEnv): Promise<SamKvNamespace> {
  const resolved = await resolveSamKvEnv(env);
  if (resolved?.KV) return resolved.KV;
  if (isTestRuntime()) return memoryKv;
  throw new Error("KV storage is unavailable for standalone SAM sessions.");
}

const sessionsKeyForOrg = (organizationId: string) =>
  `sam3:standalone_sessions:${organizationId}`;

const lookupKeyForSession = (sessionId: string) =>
  `sam3:standalone_lookup:${sessionId}`;

async function readOrgSessions(
  organizationId: string,
  kv: SamKvNamespace,
): Promise<StandaloneSamSession[]> {
  const raw = await kv.get(sessionsKeyForOrg(organizationId));
  if (!raw) return [];
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = standaloneSessionListSchema.safeParse(parsedJson);
  if (!list.success) return [];
  const sessions: StandaloneSamSession[] = [];
  for (const item of list.data) {
    const checked = standaloneSamSessionSchema.safeParse(item);
    if (
      checked.success &&
      checked.data.organizationId === organizationId
    ) {
      sessions.push(checked.data);
    }
  }
  return sessions;
}

async function writeOrgSessions(
  organizationId: string,
  sessions: StandaloneSamSession[],
  kv: SamKvNamespace,
): Promise<void> {
  await kv.put(sessionsKeyForOrg(organizationId), JSON.stringify(sessions));
}

async function readLookup(
  sessionId: string,
  kv: SamKvNamespace,
): Promise<{ organizationId: string; userId: string } | null> {
  const raw = await kv.get(lookupKeyForSession(sessionId));
  if (!raw) return null;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }
  const checked = standaloneLookupSchema.safeParse(parsedJson);
  return checked.success ? checked.data : null;
}

async function writeLookup(
  sessionId: string,
  lookup: { organizationId: string; userId: string },
  kv: SamKvNamespace,
): Promise<void> {
  await kv.put(lookupKeyForSession(sessionId), JSON.stringify(lookup));
}

function normalizeTargetWebsite(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString().slice(0, 2048);
  } catch {
    return null;
  }
}

function normalizeTitle(value: string | undefined | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.slice(0, 200);
}

export async function createStandaloneSamSession(input: {
  organizationId: string;
  userId: string;
  title?: string | null;
  targetWebsite?: string | null;
  env?: StandaloneEnv;
  now?: Date;
}): Promise<StandaloneSamSession> {
  const organizationId = input.organizationId.trim();
  const userId = input.userId.trim();
  if (!organizationId || !userId) {
    throw new Error("organizationId and userId are required.");
  }
  const kv = await resolveKv(input.env);
  const sessions = await readOrgSessions(organizationId, kv);
  const nowIso = (input.now ?? new Date()).toISOString();
  const targetWebsite = normalizeTargetWebsite(input.targetWebsite);
  const title =
    normalizeTitle(input.title) ??
    (targetWebsite
      ? `Standalone Web Research: ${targetWebsite}`.slice(0, 200)
      : "Standalone Web Research");
  const session: StandaloneSamSession = {
    id: `${STANDALONE_SESSION_ID_PREFIX}${crypto.randomUUID()}`,
    organizationId,
    userId,
    title,
    targetWebsite,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  sessions.push(session);
  await writeOrgSessions(organizationId, sessions, kv);
  await writeLookup(
    session.id,
    { organizationId, userId },
    kv,
  );
  return session;
}

export async function listStandaloneSamSessions(input: {
  organizationId: string;
  userId: string;
  env?: StandaloneEnv;
}): Promise<StandaloneSamSession[]> {
  const organizationId = input.organizationId.trim();
  const userId = input.userId.trim();
  if (!organizationId || !userId) return [];
  const kv = await resolveKv(input.env);
  const sessions = await readOrgSessions(organizationId, kv);
  return sessions
    .filter(
      (session) =>
        session.organizationId === organizationId &&
        session.userId === userId,
    )
    .toSorted((a, b) => {
      const byUpdated = b.updatedAt.localeCompare(a.updatedAt);
      return byUpdated !== 0 ? byUpdated : b.createdAt.localeCompare(a.createdAt);
    });
}

export async function getStandaloneSamSession(input: {
  organizationId?: string;
  userId?: string;
  sessionId: string;
  env?: StandaloneEnv;
}): Promise<StandaloneSamSession | null> {
  const sessionId = input.sessionId.trim();
  if (!sessionId.startsWith(STANDALONE_SESSION_ID_PREFIX)) return null;
  const kv = await resolveKv(input.env);
  const lookup = await readLookup(sessionId, kv);
  if (!lookup) return null;
  if (
    input.organizationId !== undefined &&
    lookup.organizationId !== input.organizationId.trim()
  ) {
    return null;
  }
  if (input.userId !== undefined && lookup.userId !== input.userId.trim()) {
    return null;
  }
  const sessions = await readOrgSessions(lookup.organizationId, kv);
  const found = sessions.find((session) => session.id === sessionId);
  if (
    !found ||
    found.organizationId !== lookup.organizationId ||
    found.userId !== lookup.userId
  ) {
    return null;
  }
  return found;
}

export async function touchStandaloneSamSession(input: {
  organizationId: string;
  userId: string;
  sessionId: string;
  title?: string | null;
  env?: StandaloneEnv;
  now?: Date;
}): Promise<StandaloneSamSession | null> {
  const organizationId = input.organizationId.trim();
  const userId = input.userId.trim();
  const sessionId = input.sessionId.trim();
  if (!organizationId || !userId) return null;
  if (!sessionId.startsWith(STANDALONE_SESSION_ID_PREFIX)) return null;
  const kv = await resolveKv(input.env);
  const lookup = await readLookup(sessionId, kv);
  if (
    !lookup ||
    lookup.organizationId !== organizationId ||
    lookup.userId !== userId
  ) {
    return null;
  }
  const sessions = await readOrgSessions(organizationId, kv);
  const index = sessions.findIndex(
    (session) =>
      session.id === sessionId &&
      session.organizationId === organizationId &&
      session.userId === userId,
  );
  if (index < 0) return null;
  const existing = sessions[index];
  if (!existing) return null;
  const nextTitle = normalizeTitle(input.title) ?? existing.title;
  const updated: StandaloneSamSession = {
    ...existing,
    title: nextTitle,
    updatedAt: (input.now ?? new Date()).toISOString(),
  };
  sessions[index] = updated;
  await writeOrgSessions(organizationId, sessions, kv);
  return updated;
}
