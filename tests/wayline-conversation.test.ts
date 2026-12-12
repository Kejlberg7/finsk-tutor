import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeTutorSegment, segmentDuration } from "../src/lib/wayline-conversation-domain";

test("A re-synced tutor segment replaces unsealed turns and keeps verified history", () => {
  const started = new Date("2026-12-12T10:00:00Z");
  const history = [
    { speaker: "tutor", text: "What do you do after work?", startMs: 2000, endMs: 4000 },
    { speaker: "dig", text: "Menen kauppaan.", startMs: 5000, endMs: 6000 },
    { speaker: "tutor", text: "Unsealed fragment", startMs: 32000, endMs: 34000 },
  ] as const;
  const newPart = [
    { speaker: "tutor", text: "Why did you use menen?", startMs: started.getTime() + 32000, endMs: started.getTime() + 34000 },
    { speaker: "dig", text: "Because I am talking about myself.", startMs: started.getTime() + 35000, endMs: started.getTime() + 37000 },
  ] as const;
  const joined = mergeTutorSegment([...history], 2, [...newPart], started);
  assert.deepEqual(joined.map(line => line.text), [history[0].text, history[1].text, newPart[0].text, newPart[1].text]);
  assert.equal(segmentDuration(joined, 2), 5000);
});
