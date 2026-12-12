import "server-only";
import { eq } from "drizzle-orm";
import { ensureDatabaseSchema, getDatabase } from "@/db";
import { practiceSessions, waylineConversation, waylineLesson, waylineLessonRequests } from "@/db/schema";
import { extractIdeaCues } from "./idea-cue";
import { saveFeedbackNote } from "./feedback-notes";
import { getTutorInstructions } from "./learning";
import { getPracticeHistory } from "./practice-history-server";
import { parseHistoryQuery } from "./practice-history";
import { buildResumeInput } from "./session-continuity";
import { mergeTutorSegment, segmentDuration, type ConversationState, type TutorRequest } from "./wayline-conversation-domain";
import { lessonPrompt, WAYLINE_PRACTICE } from "./wayline-lesson-domain";
import type { TranscriptLine } from "./learning-types";

type Score = { sessionId: number; sealedCount: number; finished: boolean };
function receipt(scope: string, revision: number, state: ConversationState | null, turns: TranscriptLine[] = []) {
  const status = !state ? "idle" : state.status === "active" && state.segment?.scope !== scope ? "paused" : state.status;
  return { status, revision, segment: state?.segment ?? null, elapsedSeconds: Math.floor((state?.elapsedMs ?? 0) / 1000),
    context: status === "active" ? buildResumeInput(turns).filter(turn => turn.role !== "developer")
      .map((turn) => ({ role: turn.role, content: turn.content[0].text })) : [] };
}

async function tutorProfile() {
  const { instructions, backendInstructions, snapshot } = await getTutorInstructions();
  if (!snapshot.memoryReady) throw new Error("Learning snapshot unavailable");
  return { instructions, backendInstructions };
}

export async function waylineConversationAction(input: TutorRequest) {
  await ensureDatabaseSchema();
  const db = getDatabase();
  if (input.action === "status" || input.action === "history" || input.action === "feedback") {
    const [current] = await db.select().from(waylineConversation).where(eq(waylineConversation.id, 1));
    const state = current?.state ?? null;
    const active = state?.status === "active" && state.segment?.scope === input.scope;
    if (input.action === "status") {
      const [row] = state && (state.sealedCount || (active && input.profile))
        ? await db.select({ transcript: practiceSessions.transcript, progressCursor: practiceSessions.progressCursor,
          summary: practiceSessions.summary, lease: practiceSessions.waylineAnalysisUntil }).from(practiceSessions)
          .where(eq(practiceSessions.id, state.sessionId))
        : [];
      const score = state && row && (!row.lease || row.lease.getTime() <= Date.now()) &&
        (state.sealedCount > row.progressCursor || (state.sealedCount && state.status === "finished" && row.summary === null))
        ? { sessionId: state.sessionId, sealedCount: state.sealedCount, finished: state.status === "finished" }
        : undefined;
      return { result: { ...receipt(input.scope, current?.revision ?? 0, state, active && input.profile
        ? ((row?.transcript ?? []) as TranscriptLine[]).slice(0, state?.sealedCount ?? 0) : []),
        ...(active && input.profile && { profile: await tutorProfile() }) }, score };
    }
    if (!active) return { result: { error: "Finsksamtalen er sat på pause i denne samtale." } };
    if (input.action === "history") {
      const query = parseHistoryQuery(input.query);
      return { result: query ? await getPracticeHistory(query, undefined, state.sessionId) : { error: "Ugyldigt historikfilter." } };
    }
    const cue = extractIdeaCues(input.utterance).find((candidate) => candidate.explicit);
    if (!cue) return { result: { error: "Bed om at gemme noten med dine egne ord." } };
    const note = await saveFeedbackNote(state.sessionId, cue);
    return { result: note ? { saved: true, noteId: note.id, content: note.content } : { error: "Noten blev ikke bekræftet." } };
  }

  // Fetch the same instructions as the standalone Tutor before committing a mode switch.
  const profile = input.action === "switch" && (input.command === "start" || input.command === "resume")
    ? await tutorProfile() : null;
  return db.transaction(async (tx): Promise<{ result: object; score?: Score }> => {
    await tx.insert(waylineConversation).values({ id: 1 }).onConflictDoNothing();
    const [current] = await tx.select().from(waylineConversation).where(eq(waylineConversation.id, 1)).for("update");
    let state = current.state;
    const session = state ? (await tx.select().from(practiceSessions).where(eq(practiceSessions.id, state.sessionId)))[0] : null;
    let archive = (session?.transcript ?? []) as TranscriptLine[];
    if (input.action === "switch") {
      const [previous] = await tx.select().from(waylineLessonRequests).where(eq(waylineLessonRequests.id, input.key));
      if (previous) {
        if (previous.scope !== input.scope || previous.action !== input.command) return { result: { error: "Konflikt i lektionsanmodningen." } };
        return { result: { ...receipt(input.scope, current.revision, state, archive), ...(profile && { profile }), replay: true } };
      }
    }
    if (current.revision !== input.revision) {
      return { result: { ...receipt(input.scope, current.revision, state), error: "Finsksamtalen skiftede. Prøv kommandoen igen." } };
    }

    if (input.action === "checkpoint") {
      if (!session || state?.segment?.scope !== input.scope || state.status !== "active" || input.capturedAt <= state.capturedAt) {
        return { result: receipt(input.scope, current.revision, state) };
      }
      archive = mergeTutorSegment(archive, state.sealedCount, input.lines, session.startedAt);
      if (archive.reduce((size, line) => size + line.text.length, 0) > 400000) return { result: { error: "Afslut eller sæt den lange finsksamtale på pause." } };
      await tx.update(practiceSessions).set({ transcript: archive }).where(eq(practiceSessions.id, state.sessionId));
      await tx.update(waylineConversation).set({ state: { ...state, capturedAt: input.capturedAt } }).where(eq(waylineConversation.id, 1));
      return { result: receipt(input.scope, current.revision, state),
        ...(state.sealedCount > session.progressCursor && { score: { sessionId: state.sessionId, sealedCount: state.sealedCount, finished: false } }) };
    }

    let score: Score | undefined;
    let pendingLegacyPrompt: string | null = null;
    if (state?.segment && session) {
      if (input.lines) archive = mergeTutorSegment(archive, state.sealedCount, input.lines, session.startedAt);
      const elapsedMs = (state.elapsedMs ?? 0) + (state.segment.scope.startsWith("voice:") ? segmentDuration(archive, state.sealedCount) : 0);
      state = { ...state, segment: null, sealedCount: archive.length, elapsedMs };
      if (archive.length > session.progressCursor) score = { sessionId: state.sessionId, sealedCount: archive.length, finished: false };
    }

    if (input.command === "start" || input.command === "resume") {
      if (!state || state.status === "finished") {
        const [legacy] = !state ? await tx.select().from(waylineLesson).where(eq(waylineLesson.id, 1)).for("update") : [];
        if (legacy?.state && legacy.state.status !== "finished") {
          const old = legacy.state;
          archive = old.transcript;
          const pending = old.exercises[old.position];
          if (pending) pendingLegacyPrompt = lessonPrompt(pending);
          state = { sessionId: old.sessionId, status: "paused", segment: null, sealedCount: archive.length, capturedAt: 0 };
          await tx.update(waylineLesson).set({ state: { ...old, status: "finished" }, revision: legacy.revision + 1 }).where(eq(waylineLesson.id, 1));
        } else {
          if (input.command === "resume") return { result: { error: "Der er ingen samtale at fortsætte. Sig «Lad os øve finsk»." } };
          const [{ id }] = await tx.insert(practiceSessions).values({ kind: WAYLINE_PRACTICE }).returning({ id: practiceSessions.id });
          archive = [];
          state = { sessionId: id, status: "paused", segment: null, sealedCount: 0, capturedAt: 0 };
        }
      }
      state = { ...state, status: "active", segment: { scope: input.scope, from: input.from }, capturedAt: 0 };
    } else {
      if (!state || state.status === "finished") return { result: receipt(input.scope, current.revision, state) };
      state = { ...state, status: input.command === "pause" ? "paused" : "finished" };
      if (archive.length) score = { sessionId: state.sessionId, sealedCount: archive.length, finished: input.command === "finish" };
    }

    const revision = current.revision + 1;
    const ended = state.status === "finished";
    await tx.update(practiceSessions).set({ transcript: archive.length ? archive : null,
      status: ended ? archive.length ? "completed" : "discarded" : state.status === "paused" ? "paused" : "started",
      ...(ended && { endedAt: new Date() }) }).where(eq(practiceSessions.id, state.sessionId));
    await tx.update(waylineConversation).set({ state, revision }).where(eq(waylineConversation.id, 1));
    await tx.insert(waylineLessonRequests).values({ id: input.key, scope: input.scope, action: input.command, revision });
    const saved = receipt(input.scope, revision, state, archive);
    if (pendingLegacyPrompt) saved.context = [...saved.context.slice(-23), { role: "assistant", content: pendingLegacyPrompt }];
    return { result: { ...saved, ...(profile && { profile }) }, score };
  });
}
