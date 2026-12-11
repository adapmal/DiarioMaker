import test from "node:test";
import assert from "node:assert/strict";
import { collectStudioVersions, changeStudioBackground, studioVersionOrigin } from "../src/lib/studioVersions";
import { createCleanMarkerDraft, upsertUnappliedAttempt } from "../src/lib/visualAnnotations";
import { instructionSegments } from "../src/lib/instructionEditor";
import type { SceneAssetRef } from "../src/lib/libraryTypes";

test("only exactly bound mentions receive the blue highlight, preserving all original text", () => {
  const refs = [{ mention: "jose", kind: "character" }, { mention: "pintura", kind: "style" }] as SceneAssetRef[];
  const text = "@jose encontra @maria, @jose_2 e @jose.\ncontato@jose.com @@jose @pintura";
  const segments = instructionSegments(text, refs);
  assert.equal(segments.map(p => p.text).join(""), text);
  assert.deepEqual(segments.filter(p => p.linked).map(p => p.text), ["@jose", "@jose"]);
  assert.equal(instructionSegments(text, []).some(p => p.linked), false);
});

test("Studio recovers originals and all derived generations from scene versions, rounds, attempts and the archive", () => {
  const draft = createCleanMarkerDraft("/img/second.png");
  draft.candidate = { id: "third", url: "/img/third.png", baseImageUrl: "/img/second.png", timestamp: "12:03" };
  draft.unappliedAttempts = [{ id: "second", imageUrl: "/img/second.png", baseImageUrl: "/img/first.png", timestamp: "12:02" }];
  const versions = collectStudioVersions({ id: "s", generatedImageUrl: "/img/original.png", visualMarkerDraft: draft,
    imageVersions: [{ id: "first", url: "/img/first.png", timestamp: "12:01", letter: "B", chatHistory: [{ id: "round", role: "assistant", text: "", imageUrl: "/img/first.png", baseImageUrl: "/img/original.png", timestamp: "12:01" }] }] },
    [{ id: "orig", url: "/img/original.png", sceneId: "s", letter: "A", timestamp: "12:00", originalSceneNumber: "1", prompt: "Original", text: "" },
     { id: "other", url: "/img/other-scene.png", sceneId: "other", timestamp: "", originalSceneNumber: "2", prompt: "", text: "" }]);
  assert.equal(versions.length, 4);
  assert.equal(new Set(versions.map(v => v.url)).size, 4);
  assert.equal(versions.find(v => v.url === "/img/original.png")?.letter, "A");
  assert.equal(studioVersionOrigin(versions.find(v => v.url === "/img/third.png")!, versions).generation, 3);
  assert.equal(studioVersionOrigin(versions.find(v => v.url === "/img/second.png")!, versions).parent, "B");
  assert.deepEqual(collectStudioVersions({ imageVersions: versions }).map(v => v.url), versions.map(v => v.url), "collection is stable on reopen");
});

test("all intermediate attempts remain recoverable beyond twenty results", () => {
  let attempts = [];
  for (let i = 0; i < 35; i++) attempts = upsertUnappliedAttempt(attempts, { id: `a${i}`, imageUrl: `/img/${i}.png`, baseImageUrl: i ? `/img/${i - 1}.png` : undefined, timestamp: "" });
  assert.equal(attempts.length, 35);
  const versions = collectStudioVersions({ visualMarkerDraft: { ...createCleanMarkerDraft("/img/0.png"), unappliedAttempts: attempts } });
  assert.equal(versions.length, 35);
  assert.equal(studioVersionOrigin(versions.find(v => v.url === "/img/34.png")!, versions).generation, 34);
});

test("reopening on the active image preserves pending notes, positions, references and unapproved derivatives", () => {
  const draft = createCleanMarkerDraft("/img/working.png");
  draft.annotations = [{ id: "pending", kind: "point", x: .3, y: .4, intent: "change", text: "Ajuste ainda não gerado" }];
  draft.generalPrompt = "Pedido pendente";
  draft.generalReferences = [{ id: "ref", url: "/img/ref.png" }];
  draft.candidate = { id: "candidate", url: "/img/result.png", baseImageUrl: "/img/original.png", timestamp: "12:00" };
  const selected = changeStudioBackground(draft, "/img/active.png");
  assert.equal(selected.baseImage.url, "/img/active.png");
  assert.deepEqual(selected.annotations, draft.annotations);
  assert.notEqual(selected.annotations, draft.annotations);
  assert.equal(selected.generalPrompt, "Pedido pendente");
  assert.deepEqual(selected.generalReferences, draft.generalReferences);
  assert.equal(selected.candidate, undefined);
  assert.equal(selected.unappliedAttempts?.[0].imageUrl, "/img/result.png");
  assert.equal(selected.unappliedAttempts?.[0].baseImageUrl, "/img/original.png");
  const backToOriginal = changeStudioBackground(selected, "/img/original.png");
  assert.deepEqual(backToOriginal.annotations, draft.annotations);
  assert.equal(draft.baseImage.url, "/img/working.png");
});
