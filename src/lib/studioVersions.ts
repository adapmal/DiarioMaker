import type { ArchivedImage, ImageVersion, StoryboardScene, StudioChatMessage, VisualMarkerDraft } from "../types";
import { getCanonicalImageKey, isSameImage } from "./imageUtils";
import { cloneAnnotations, cloneReferenceImages, createCleanMarkerDraft, dismissStudioDraftWithoutApproval } from "./visualAnnotations";

/** Gather legacy and current images without dropping roots, intermediate results or their parent links. */
export function collectStudioVersions(scene: Partial<StoryboardScene>, archive: ArchivedImage[] = []): ImageVersion[] {
  const versions = new Map<string, ImageVersion>();
  const add = (version: Partial<ImageVersion> & { url: string }) => {
    if (!version.url) return;
    const key = getCanonicalImageKey(version.url);
    const previous = versions.get(key);
    const defined = Object.fromEntries(Object.entries(version).filter(([, value]) => value !== undefined));
    versions.set(key, { id: `version-${versions.size}`, timestamp: "", ...previous, ...defined } as ImageVersion);
  };
  const addMessage = (msg: StudioChatMessage) => {
    if (msg.baseImageUrl) add({ url: msg.baseImageUrl });
    if (msg.imageUrl) add({ id: msg.id, url: msg.imageUrl, baseImageUrl: msg.baseImageUrl,
      prompt: msg.promptUsed, description: msg.descriptionUsed, model: msg.model,
      timestamp: msg.timestamp, assetRefsUsed: msg.assetRefsUsed });
  };
  for (const image of archive) if (image.sceneId === scene.id) add(image);
  for (const version of [...(scene.imageVersions || [])].reverse()) add(version);
  for (const version of scene.imageVersions || []) for (const msg of version.chatHistory || []) addMessage(msg);
  for (const msg of scene.chatHistory || []) addMessage(msg);
  const draft = scene.visualMarkerDraft;
  if (draft?.originCheckpoint?.baseImage.url) add({ url: draft.originCheckpoint.baseImage.url });
  for (const attempt of [...(draft?.unappliedAttempts || [])].reverse()) addMessage({ ...attempt, role: "assistant", text: "" });
  if (draft?.baseImage.url) add({ url: draft.baseImage.url });
  if (draft?.candidate?.url) {
    const candidate = draft.candidate;
    add({ id: candidate.id, url: candidate.url, baseImageUrl: candidate.baseImageUrl || draft.baseImage.url,
      prompt: candidate.promptUsed, description: candidate.descriptionUsed, timestamp: candidate.timestamp,
      model: candidate.model, engineName: candidate.engineName, assetRefsUsed: candidate.assetRefsUsed });
  }
  if (scene.generatedImageUrl) add({ url: scene.generatedImageUrl });
  // Keep the real generation metadata from imageVersions, enriched with recovered parent links.
  for (const version of scene.imageVersions || []) add(version);
  for (const version of [...versions.values()]) if (version.baseImageUrl) add({ url: version.baseImageUrl });
  const usedLetters = new Set([...versions.values()].map(v => v.letter).filter(Boolean));
  let letterIndex = 0;
  const nextLetter = () => {
    let label: string;
    do {
      let n = letterIndex++; label = "";
      do { label = String.fromCharCode(65 + n % 26) + label; n = Math.floor(n / 26) - 1; } while (n >= 0);
    } while (usedLetters.has(label));
    usedLetters.add(label); return label;
  };
  return [...versions.values()].map(v => v.letter ? v : { ...v, letter: nextLetter() }).reverse();
}

export function studioVersionOrigin(version: ImageVersion, versions: ImageVersion[]) {
  const seen = new Set<string>();
  let current = version; let generation = 0;
  while (current.baseImageUrl) {
    const key = getCanonicalImageKey(current.url);
    if (seen.has(key)) return { generation: null, parent: undefined };
    seen.add(key); generation++;
    const parent = versions.find(v => isSameImage(v.url, current.baseImageUrl));
    if (!parent) break;
    current = parent;
  }
  const parent = versions.find(v => isSameImage(v.url, version.baseImageUrl));
  return { generation, parent: parent?.letter };
}

/** Background selection and reopening keep the user's pending directions, independently of the active image. */
export function changeStudioBackground(draft: VisualMarkerDraft | undefined, url: string): VisualMarkerDraft {
  if (!draft) return createCleanMarkerDraft(url);
  const archived = dismissStudioDraftWithoutApproval(draft);
  return { ...draft, baseImage: isSameImage(draft.baseImage?.url, url) ? { ...draft.baseImage } : { url },
    annotations: cloneAnnotations(draft.annotations || []), generalPrompt: draft.generalPrompt || "",
    generalReferences: cloneReferenceImages(draft.generalReferences), candidate: undefined,
    originCheckpoint: undefined, activeAttemptId: undefined, unappliedAttempts: archived.unappliedAttempts,
    updatedAt: new Date().toISOString() };
}
