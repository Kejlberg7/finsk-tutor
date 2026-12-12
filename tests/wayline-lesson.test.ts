import assert from "node:assert/strict";
import { test } from "node:test";
import { checkLessonAnswer, lessonPlan, lessonPrompt, practiceDurationSeconds } from "../src/lib/wayline-lesson-domain";

test("A Wayline exercise uses due words and distinguishes recall from repetition", () => {
  const [recall, repeat] = lessonPlan({
    dueWords: [{ finnish: "kiitos", english: "thank you", mastery: 1, status: "" }],
    wordProgress: [], reviewOnlyPlanned: false,
  });
  assert.equal(lessonPrompt(recall), "How do you say “thank you” in Finnish?");
  const answer = checkLessonAnswer(recall, "Kiitos!", lessonPrompt(recall));
  assert.equal(answer.status, "accepted");
  if (answer.status === "accepted") assert.equal(answer.attempt.independent, true);
  assert.equal(checkLessonAnswer(recall, "Hvad kom der i kalenderen?", lessonPrompt(recall)).status, "try_again");
  assert.equal(checkLessonAnswer(recall, "Kiitos", "What did you do today?").status, "repeat_prompt");
  const supplied = checkLessonAnswer(recall, "Kiitos", lessonPrompt(recall) + " It's kiitos.");
  assert.equal(supplied.status, "accepted");
  if (supplied.status === "accepted") assert.equal(supplied.attempt.independent, false);
  assert.equal(repeat.mode, "repeat");
  const echo = checkLessonAnswer(repeat, repeat.finnish, lessonPrompt(repeat));
  assert.equal(echo.status, "accepted");
  if (echo.status === "accepted") assert.equal(echo.attempt.mode, "repeat");
});

test("Wall time between Wayline lesson turns is not added to Tutor voice usage", () => {
  const row = { voiceSeconds: 0, startedAt: new Date(0), endedAt: new Date(3600000) };
  assert.equal(practiceDurationSeconds({ ...row, kind: "wayline_practice" }), 0);
  assert.equal(practiceDurationSeconds({ ...row, kind: "practice" }), 3600);
});
