import { timingSafeEqual } from "node:crypto";
import { isDatabaseConfigured } from "@/db";
import { waylineLessonAction, type LessonRequest } from "@/lib/wayline-lesson";
import { lessonKey } from "@/lib/wayline-lesson-domain";

function requestBody(body: unknown): LessonRequest | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const fields = body as Record<string, unknown>;
  const { action, scope, key, revision, answer, lastTutorTurn } = fields;
  if (typeof scope !== "string" || !lessonKey.test(scope)) return null;
  if (action === "status") return { action, scope };
  if (typeof key !== "string" || !lessonKey.test(key)) return null;
  if (action === "start" || action === "pause" || action === "resume" || action === "finish") return { action, scope, key };
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return null;
  if (action === "skip") return { action, scope, key, revision };
  if (action === "answer" && typeof answer === "string" && answer.trim() && answer.length <= 160
    && typeof lastTutorTurn === "string" && lastTutorTurn.trim() && lastTutorTurn.length <= 600) {
    return { action, scope, key, revision, answer: answer.trim(), lastTutorTurn: lastTutorTurn.trim() };
  }
  return null;
}

function result(value: object, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const secret = process.env.WAYLINE_FINNISH_LESSON_SECRET;
  const supplied = request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/u)?.[1];
  if (!secret || !lessonKey.test(secret) || !supplied || !timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
    return result({ error: "Adgang til finskøvelser blev afvist." }, 401);
  }
  if (!isDatabaseConfigured()) return result({ error: "Tutorens database er utilgængelig." }, 503);
  try {
    const raw = await request.text();
    const input = raw.length <= 3000 ? requestBody(JSON.parse(raw)) : null;
    if (!input) return result({ error: "Ugyldig lektionsanmodning." }, 400);
    return result(await waylineLessonAction(input));
  } catch (error) {
    if (error instanceof SyntaxError) return result({ error: "Ugyldig lektionsanmodning." }, 400);
    console.error("Could not save Wayline lesson state");
    return result({ error: "Tutorens lektionsstatus kunne ikke bekræftes." }, 503);
  }
}
