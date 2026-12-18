import type { AssetImagePurpose, LibraryEntry, LocalLibraryEntry, SceneAssetRef, SceneReferenceImage } from "./libraryTypes";
import { libraryImageRefs } from "./sceneAssets";

export interface ReferenceSelectionOptions {
  maxPerAsset?: number;
  fillSamePurpose?: boolean;
}

type Candidate = { image: SceneReferenceImage; extra: boolean; tier: "override" | "version" | "base" };

export function libraryCandidates(entry: LibraryEntry, versionId?: string): SceneReferenceImage[] {
  return libraryImageRefs(entry, versionId).map((image, i) => ({
    id: image.id, name: image.name, purpose: image.purpose, originalPath: image.path, url: image.path,
    origin: i < (entry.referenceImages?.length || 0) ? "base" : "version",
  }));
}

function dedupeByKey(list: Candidate[], seenKeys: Set<string>): Candidate[] {
  const out: Candidate[] = [];
  for (const item of list) {
    const key = item.image.originalPath || item.image.url;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    out.push(item);
  }
  return out;
}

function ranked(ref: SceneAssetRef, entries: LocalLibraryEntry[], options: ReferenceSelectionOptions = {}) {
  const maxPerAsset = Math.max(1, options.maxPerAsset ?? 3);
  const fillSamePurpose = Boolean(options.fillSamePurpose);

  // Older snapshots have no provenance. Only restore it from the exact saved revision.
  const source = entries.find(e => e.entry.id === ref.sourceId && e.localRevision === ref.sourceRevision);
  const originals = source ? libraryCandidates(source.entry, ref.versionId) : [];
  const images = ref.referenceImages.map((image, i) => {
    const original = originals[i];
    return !image.originalPath && original && original.id === image.id
      ? { ...image, originalPath: original.originalPath, origin: original.origin } : image;
  });

  const overrides: Candidate[] = ref.overrides.referenceImages.map(image => ({ image, extra: true, tier: "override" }));
  const version: Candidate[] = images.filter(i => i.origin === "version").map(image => ({ image, extra: false, tier: "version" }));

  // Base complementarity rules:
  // - Any purpose present in Version completely replaces Base for that purpose (enforced in tier resolution below).
  // - If Version has holistic views ("general" / "sheet"), Base cannot inject conflicting "identity", "costume", "general", or "sheet".
  // - If Version has explicit "identity" (without holistic views), Base cannot inject "general" or "sheet".
  // - If Version only has narrow modifiers (e.g. "costume" alone), Base retains "identity"/"sheet"/"general" so the character keeps its face.
  const versionHasHolistic = version.some(c => ["general", "sheet"].includes(c.image.purpose || "general"));
  const versionHasSubject = versionHasHolistic || version.some(c => (c.image.purpose || "general") === "identity");
  const base: Candidate[] = images
    .filter(i => {
      if (i.origin === "version") return false;
      if (!version.length) return true;
      const purpose = i.purpose || "general";
      if (versionHasHolistic) return !["identity", "costume", "general", "sheet"].includes(purpose);
      if (versionHasSubject) return !["general", "sheet"].includes(purpose);
      return true;
    })
    .map(image => ({ image, extra: false, tier: "base" }));

  // Strict per-purpose winning tier: Scene Override > Version > Base.
  // Secondary angles for a purpose can ONLY come from the winning tier of that purpose — never from a superseded lower tier.
  const allPurposes: AssetImagePurpose[] = ["identity", "costume", "sheet", "general", "environment", "style"];
  const byPurpose = new Map<AssetImagePurpose, Candidate[]>();
  const seenKeys = new Set<string>();

  for (const purpose of allPurposes) {
    const inOverrides = overrides.filter(c => (c.image.purpose || "general") === purpose);
    const inVersion = version.filter(c => (c.image.purpose || "general") === purpose);
    const inBase = base.filter(c => (c.image.purpose || "general") === purpose);
    const winning = inOverrides.length ? inOverrides : inVersion.length ? inVersion : inBase;
    const unique = dedupeByKey(winning, seenKeys);
    if (unique.length) byPurpose.set(purpose, unique);
  }

  // Primary subject priority (Rank 0 when slots are scarce): preserves character identity / location view ahead of accessories like costume.
  const subjectPriority: AssetImagePurpose[] = ref.kind === "location"
    ? ["environment", "sheet", "general"]
    : ["identity", "sheet", "general"];
  const purposePriority: AssetImagePurpose[] = ref.kind === "location"
    ? ["environment", "sheet", "general", "style", "identity", "costume"]
    : ["identity", "costume", "sheet", "general", "environment", "style"];

  const picks: Candidate[] = [];
  const usedCountByPurpose = new Map<AssetImagePurpose, number>();
  const takeNext = (purpose: AssetImagePurpose): boolean => {
    const list = byPurpose.get(purpose);
    const used = usedCountByPurpose.get(purpose) || 0;
    if (!list || used >= list.length || picks.length >= maxPerAsset) return false;
    picks.push(list[used]);
    usedCountByPurpose.set(purpose, used + 1);
    return true;
  };

  // 1. Rank 0: always secure the primary subject depiction first (identity > sheet > general for characters/objects).
  for (const purpose of subjectPriority) {
    if (takeNext(purpose)) break;
  }

  // 2. Honor explicit scene overrides next (first one per override purpose, then up to a second per override purpose).
  const overridePurposes = purposePriority.filter(p => byPurpose.get(p)?.[0]?.tier === "override");
  for (const purpose of overridePurposes) {
    if ((usedCountByPurpose.get(purpose) || 0) === 0) takeNext(purpose);
  }
  for (const purpose of overridePurposes) {
    if ((usedCountByPurpose.get(purpose) || 0) < 2) takeNext(purpose);
  }

  // 3. Fill remaining slots with distinct purposes from Version, then complementary Base.
  for (const tier of ["version", "base"] as const) {
    for (const purpose of purposePriority) {
      if (byPurpose.get(purpose)?.[0]?.tier !== tier) continue;
      if ((usedCountByPurpose.get(purpose) || 0) === 0) takeNext(purpose);
    }
  }

  // 4. Secondary angles — strictly from already-winning tiers only:
  // - Sheet generation mode (`fillSamePurpose`): fill remaining slots (up to maxPerAsset) with additional angles from winning tiers.
  // - Normal scene mode: if only one distinct purpose exists (picks.length === 1), allow a second angle from that same winning tier
  //   when the purpose is identity, environment, or general.
  if (fillSamePurpose) {
    let progressed = true;
    while (picks.length < maxPerAsset && progressed) {
      progressed = false;
      for (const purpose of purposePriority) {
        if (takeNext(purpose)) progressed = true;
      }
    }
  } else if (picks.length === 1) {
    const onlyPurpose = (picks[0].image.purpose || "general") as AssetImagePurpose;
    if (["general", "identity", "environment"].includes(onlyPurpose)) {
      takeNext(onlyPurpose);
    }
  }

  return picks.slice(0, maxPerAsset);
}

export function selectReferences(
  refs: SceneAssetRef[],
  entries: LocalLibraryEntry[] = [],
  reserved = 0,
  options: ReferenceSelectionOptions = {}
) {
  const cap = Math.max(1, options.maxPerAsset ?? 3);
  const groups = refs.filter(r => r.kind !== "style").map(ref => ({ ref, choices: ranked(ref, entries, options) }));
  let remaining = 16 - reserved;
  if (groups.filter(g => g.choices.length).length > remaining)
    throw new Error("Não há espaço para uma referência por elemento. Reduza os elementos ou as imagens do Estúdio, ou use somente texto.");
  const result = groups.map(({ ref }) => ({ ...ref, referenceImages: [] as SceneReferenceImage[],
    overrides: { ...ref.overrides, referenceImages: [] as SceneReferenceImage[] } }));
  // Give every element its first image before allocating secondary views.
  for (let rank = 0; rank < cap && remaining > 0; rank++) {
    for (const [i, group] of groups.entries()) {
      const choice = group.choices[rank];
      if (!choice || remaining <= 0) continue;
      (choice.extra ? result[i].overrides : result[i]).referenceImages.push(choice.image);
      remaining--;
    }
  }
  return result;
}
