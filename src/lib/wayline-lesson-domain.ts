import { expressionKey, verifyAttempt } from "./expression-progress";
import { chooseNewTargets } from "./learning-plan";
import type { LearningSnapshot, TranscriptLine } from "./learning-types";

export const WAYLINE_PRACTICE = "wayline_practice";
export const lessonKey = /^[a-f0-9]{64}$/u;

export type LessonExercise = { finnish: string; english: string; mode: "production" | "repeat" };
type LessonTarget = Pick<LessonExercise, "finnish" | "english">;
export type LessonState = {
  status: "active" | "paused" | "finished";
  scope: string;
  sessionId: number;
  exercises: LessonExercise[];
  position: number;
  transcript: TranscriptLine[];
  answers: number;
};

export function lessonPlan(snapshot: Pick<LearningSnapshot, "dueWords" | "wordProgress" | "reviewOnlyPlanned">): LessonExercise[] {
  const hasTranslation = ({ english, finnish }: LessonTarget) => Boolean(english?.trim() && finnish.trim() && english.length <= 160 && finnish.length <= 100);
  const review = snapshot.dueWords.filter(hasTranslation).slice(0, 2);
  if (!review.length && snapshot.reviewOnlyPlanned) {
    review.push(...snapshot.wordProgress.filter(hasTranslation).slice(0, 2).map((word) => ({
      finnish: word.finnish, english: word.english, mastery: word.mastery, status: "",
    })));
  }
  const drill: LessonExercise[] = review.map(({ finnish, english }) => ({ finnish, english, mode: "production" }));
  if (!snapshot.reviewOnlyPlanned || !drill.length) {
    const [target] = chooseNewTargets(snapshot.wordProgress);
    if (target) drill.push({ ...target, mode: "repeat" });
  }
  return drill;
}

export function lessonPrompt(exercise: LessonExercise) {
  return exercise.mode === "production"
    ? `How do you say “${exercise.english}” in Finnish?`
    : `In Finnish, “${exercise.english}” is “${exercise.finnish}”. Please repeat: “${exercise.finnish}”.`;
}

export function checkLessonAnswer(exercise: LessonExercise, answer: string, lastTutorTurn: string) {
  if (!expressionKey(answer) || expressionKey(answer) !== expressionKey(exercise.finnish)) return { status: "try_again" } as const;
  const prompt = lessonPrompt(exercise);
  const transcript: TranscriptLine[] = [{ speaker: "tutor", text: lastTutorTurn }, { speaker: "dig", text: answer }];
  const attempt = verifyAttempt(exercise.finnish, { answerIndex: 1, promptIndex: 0, evidence: answer,
    promptEvidence: prompt, mode: exercise.mode, result: "correct", independent: exercise.mode === "production" }, transcript);
  if (!attempt) return { status: "repeat_prompt" } as const;
  return { status: "accepted", attempt, prompt } as const;
}

export function practiceDurationSeconds(row: { kind: string; voiceSeconds: number; startedAt: Date; endedAt: Date | null }) {
  // The host bills the shared call. Do not treat time between lesson commands as tutor audio.
  if (row.voiceSeconds > 0 || row.kind === WAYLINE_PRACTICE) return row.voiceSeconds;
  return Math.max(0, Math.floor(((row.endedAt?.getTime() ?? Date.now()) - row.startedAt.getTime()) / 1000));
}
