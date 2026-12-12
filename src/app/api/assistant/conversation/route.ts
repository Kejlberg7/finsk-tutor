import { timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { isDatabaseConfigured } from "@/db";
import { scoreWaylineConversation } from "@/lib/learning";
import { cleanFragments } from "@/lib/transcript";
import { waylineConversationAction } from "@/lib/wayline-conversation";
import { scopePattern, type TutorRequest } from "@/lib/wayline-conversation-domain";
import { lessonKey } from "@/lib/wayline-lesson-domain";

export const maxDuration = 60;

function parse(input: unknown): TutorRequest | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { action, scope, profile, query, utterance, content, kind, key, revision, from, lines, command, capturedAt } = input as Record<string, unknown>;
  if (typeof scope !== "string" || !scopePattern.test(scope)) return null;
  if (action === "status") return { action, scope, profile: profile === true };
  if (action === "history") return { action, scope, query };
  if (action === "feedback" && typeof utterance === "string" && utterance.length <= 2000 &&
      typeof content === "string" && content.length <= 1500 && (kind === "idea" || kind === "correction")) {
    return { action, scope, utterance, content, kind };
  }
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) return null;
  if (action === "switch" && typeof key === "string" && lessonKey.test(key) &&
      typeof from === "number" && Number.isSafeInteger(from) && from >= 0 &&
      (command === "start" || command === "pause" || command === "resume" || command === "finish")) {
    return { action, scope, key, revision, command, from, lines: lines === null ? null : cleanFragments(lines) };
  }
  if (action === "checkpoint" && typeof capturedAt === "number" && Number.isSafeInteger(capturedAt) && capturedAt > 0) {
    return { action, scope, revision, capturedAt, lines: cleanFragments(lines) };
  }
  return null;
}

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const secret = process.env.WAYLINE_FINNISH_CONVERSATION_SECRET;
  const supplied = request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/u)?.[1];
  if (!secret || !lessonKey.test(secret) || !supplied || !timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
    return json({ error: "Adgang til finsksamtaler blev afvist." }, 401);
  }
  if (!isDatabaseConfigured()) return json({ error: "Tutorens database er utilgængelig." }, 503);
  let input;
  try {
    const raw = await request.text();
    input = raw.length <= 1_000_000 ? parse(JSON.parse(raw)) : null;
  } catch { input = null; }
  if (!input) return json({ error: "Ugyldig anmodning om finsksamtale." }, 400);
  try {
    const { result, score } = await waylineConversationAction(input);
    if (score) after(async () => {
      try { await scoreWaylineConversation(score.sessionId, score.sealedCount, score.finished); }
      catch { console.error("Could not score the saved Finnish conversation"); }
    });
    return json(result);
  } catch {
    console.error("Could not load or save the Wayline Finnish conversation");
    return json({ error: "Tutorens samtale kunne ikke bekræftes." }, 503);
  }
}
