import "server-only";
import { eq } from "drizzle-orm";
import { ensureDatabaseSchema, getDatabase } from "@/db";
import { expressionAttempts, practiceItems, practiceSessions, vocabulary, waylineLesson, waylineLessonRequests } from "@/db/schema";
import { expressionKey } from "./expression-progress";
import { getLearningSnapshot } from "./learning";
import { checkLessonAnswer, lessonPlan, lessonPrompt, WAYLINE_PRACTICE, type LessonState } from "./wayline-lesson-domain";

type Control = "start" | "pause" | "resume" | "finish";
export type LessonRequest = { scope: string } & (
  { action: "status" }
  | { [Action in Control]: { action: Action; key: string } }[Control]
  | { action: "skip"; key: string; revision: number }
  | { action: "answer"; key: string; revision: number; answer: string; lastTutorTurn: string }
);

function snapshot(state: LessonState | null, revision: number, scope: string, feedback?: string) {
  const active = state?.status === "active" && state.scope === scope;
  const status = !state ? "idle" : active ? "active" : state.status === "finished" ? "finished" : "paused";
  const exercise = active ? state.exercises[state.position] : null;
  return {
    status, revision, position: state?.position ?? 0, total: state?.exercises.length ?? 0,
    prompt: exercise ? lessonPrompt(exercise) : null,
    ...(feedback && { feedback }),
  };
}

export async function waylineLessonAction(input: LessonRequest) {
  await ensureDatabaseSchema();
  const db = getDatabase();
  if (input.action === "status") {
    const [current] = await db.select().from(waylineLesson).where(eq(waylineLesson.id, 1));
    return snapshot(current?.state ?? null, current?.revision ?? 0, input.scope);
  }

  // Load a plan only when start could create a lesson, and before taking the singleton lock.
  const [before] = input.action === "start" ? await db.select().from(waylineLesson).where(eq(waylineLesson.id, 1)) : [];
  const plan = input.action === "start" && (!before?.state || before.state.status === "finished")
    ? await getLearningSnapshot() : null;
  const exercises = plan?.memoryReady ? lessonPlan(plan) : [];
  return db.transaction(async (tx) => {
    await tx.insert(waylineLesson).values({ id: 1 }).onConflictDoNothing();
    const [current] = await tx.select().from(waylineLesson).where(eq(waylineLesson.id, 1)).for("update");
    let state = current.state;
    const [previous] = await tx.select().from(waylineLessonRequests).where(eq(waylineLessonRequests.id, input.key));
    if (previous) {
      if (previous.scope !== input.scope || previous.action !== input.action) return { error: "Konflikt i lektionsanmodningen." };
      return { ...snapshot(state, current.revision, input.scope, previous.revision === current.revision ? previous.feedback ?? undefined : undefined), replay: true };
    }

    let feedback: string | undefined;
    if (input.action === "start" || input.action === "resume") {
      if (!state || state.status === "finished") {
        if (input.action === "resume") return { error: "Der er ingen uafsluttet finskøvelse. Sig «Lad os øve finsk» for at starte." };
        if (!exercises.length) return { error: "Der kunne ikke hentes en ny finskøvelse. Prøv at starte igen." };
        const [{ id }] = await tx.insert(practiceSessions).values({ kind: WAYLINE_PRACTICE }).returning({ id: practiceSessions.id });
        state = { sessionId: id, scope: input.scope, status: "active", exercises, position: 0, transcript: [], answers: 0 };
      } else {
        state = { ...state, status: "active", scope: input.scope };
      }
    } else {
      if (!state || state.status === "finished") return snapshot(state, current.revision, input.scope);
      if (input.action === "pause" || input.action === "finish") {
        state = { ...state, status: input.action === "pause" ? "paused" : "finished" };
      } else {
        if (state.status !== "active" || state.scope !== input.scope || current.revision !== input.revision) {
          return { ...snapshot(state, current.revision, input.scope), error: "Øvelsen har skiftet. Brug spørgsmålet fra den aktuelle øvelse." };
        }
        const exercise = state.exercises[state.position]!;
        if (input.action === "answer") {
          const result = checkLessonAnswer(exercise, input.answer, input.lastTutorTurn);
          if (result.status !== "accepted") {
            feedback = result.status === "try_again" ? "I couldn't verify the phrase. Try once more, or say “spring over”." : "Let's hear the exact question once more.";
            return snapshot(state, current.revision, input.scope, feedback);
          }
          const target = expressionKey(exercise.finnish);
          const answerIndex = state.transcript.length + 1;
          const values = { finnish: exercise.finnish, english: exercise.english, lastSeenAt: new Date() };
          await tx.insert(vocabulary).values(values).onConflictDoUpdate({ target: vocabulary.finnish, set: { lastSeenAt: values.lastSeenAt } });
          await tx.insert(expressionAttempts).values({ sessionId: state.sessionId, answerIndex,
            finnish: target, mode: result.attempt.mode, independent: result.attempt.independent ? 1 : 0,
            evidence: input.answer, promptEvidence: result.prompt, result: "correct", occurredAt: values.lastSeenAt }).onConflictDoNothing();
          await tx.insert(practiceItems).values({ sessionId: state.sessionId, segmentEnd: answerIndex + 1,
            finnish: target, evidence: input.answer, result: "correct", independent: result.attempt.independent ? 1 : 0 }).onConflictDoNothing();
          state = { ...state, answers: state.answers + 1,
            transcript: [...state.transcript, { speaker: "tutor", text: result.prompt }, { speaker: "dig", text: input.answer }] };
          feedback = result.attempt.independent ? "Correct. That's saved as independent recall." : "Correct. That's saved as repetition.";
        } else {
          feedback = `The phrase is “${exercise.finnish}”.`;
        }
        state = { ...state, position: state.position + 1, status: state.position + 1 >= state.exercises.length ? "finished" : "active" };
      }
    }

    const revision = current.revision + 1;
    const ended = state.status === "finished";
    await tx.update(practiceSessions).set({
      transcript: state.transcript.length ? state.transcript : null, progressCursor: state.transcript.length,
      status: ended ? state.answers ? "completed" : "discarded" : state.status === "paused" ? "paused" : "started",
      ...(ended && { endedAt: new Date(), summary: state.answers ? `Finskøvelse i Wayline. ${state.answers} svar gemt.` : null }),
    }).where(eq(practiceSessions.id, state.sessionId));
    await tx.update(waylineLesson).set({ state, revision }).where(eq(waylineLesson.id, 1));
    await tx.insert(waylineLessonRequests).values({ id: input.key, scope: input.scope, action: input.action, revision, feedback });
    return snapshot(state, revision, input.scope, feedback);
  });
}
