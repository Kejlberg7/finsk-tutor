import type { TranscriptLine } from "./learning-types";

export const scopePattern = /^(?:voice|text):[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export type Segment = { scope: string; from: number };
export type ConversationState = {
  status: "active" | "paused" | "finished";
  sessionId: number;
  segment: Segment | null;
  sealedCount: number;
  capturedAt: number;
  elapsedMs?: number;
};
export type TutorRequest =
  | { action: "status"; scope: string; profile: boolean }
  | { action: "history"; scope: string; query: unknown }
  | { action: "feedback"; scope: string; utterance: string; kind: "idea" | "correction"; content: string }
  | { action: "checkpoint"; scope: string; revision: number; capturedAt: number; lines: TranscriptLine[] }
  | { action: "switch"; command: "start" | "pause" | "resume" | "finish"; scope: string; key: string;
      revision: number; from: number; lines: TranscriptLine[] | null };

export function mergeTutorSegment(archive: TranscriptLine[], sealedCount: number, incoming: TranscriptLine[], startedAt: Date) {
  const relative = (position?: number) => position === undefined ? undefined : Math.max(0, position - startedAt.getTime());
  return [...archive.slice(0, sealedCount), ...incoming.map(({ speaker, text, startMs, endMs }) => ({
    speaker, text, startMs: relative(startMs), endMs: relative(endMs),
  }))];
}

export function segmentDuration(lines: TranscriptLine[], from: number) {
  const part = lines.slice(from);
  if (!part.length || part[0].startMs === undefined) return 0;
  return Math.max(0, Math.max(...part.map((line) => line.endMs ?? line.startMs ?? 0)) - part[0].startMs);
}
