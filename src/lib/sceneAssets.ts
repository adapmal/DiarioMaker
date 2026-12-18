import type { LibraryEntry, LocalLibraryEntry, SceneAssetRef } from "./libraryTypes";

export const normalizeAssetText = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
export const assetMentionSlug = (text: string) => normalizeAssetText(text).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
export function mentionTokens(text: string): string[] {
  return [...text.matchAll(/(^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu)].map(v => v[2]);
}
export function uniqueMention(name: string, refs: SceneAssetRef[]): string {
  const base = assetMentionSlug(name) || "elemento";
  let result = base; let n = 2;
  while (refs.some(v => v.mention === result)) result = `${base}_${n++}`;
  return result;
}
export function removeAssetMention(text: string, mention: string) {
  return text.replace(new RegExp(`@${mention}(?![\\p{L}\\p{N}_-])`, "gu"), "").replace(/ {2,}/g, " ").trim();
}
export function unresolvedMentions(text: string, refs: SceneAssetRef[] = []) {
  return mentionTokens(text).filter(token => !refs.some(v => v.mention === token));
}
export function assetRefFromEntry(record: LocalLibraryEntry, versionId?: string, existing: SceneAssetRef[] = []): SceneAssetRef {
  const entry = record.entry;
  const version = entry.versions.find(v => v.id === (versionId || entry.defaultVersionId));
  return { id: crypto.randomUUID(), mention: uniqueMention(`${entry.name}${version ? ` ${version.name}` : ""}`, existing),
    kind: entry.kind, name: entry.name, description: entry.description,
    ...(version ? { versionId: version.id, versionName: version.name, versionDescription: version.description } : {}),
    sourceId: entry.id, sourceRevision: record.localRevision, referenceImages: [], overrides: { instructions: "", referenceImages: [] } };
}
export function libraryImageRefs(entry: LibraryEntry, versionId?: string) {
  return [...(entry.referenceImages || []), ...(entry.versions.find(v => v.id === versionId)?.referenceImages || [])];
}
export function findMentionOptions(entries: LocalLibraryEntry[], query: string) {
  const words = assetMentionSlug(query).split("_").filter(Boolean);
  return entries.filter(record => record.entry.kind !== "style").flatMap(record => {
    const e = record.entry;
    return [{ record, versionId: undefined as string | undefined, label: e.name }, ...e.versions.map(v => ({ record, versionId: v.id, label: `${e.name} · ${v.name}` }))];
  }).filter(v => { const search = assetMentionSlug([v.label, v.record.entry.id, ...v.record.entry.keywords, ...(v.record.entry.versions.find(x => x.id === v.versionId)?.keywords || [])].join(" ")); return words.every(word => search.includes(word)); }).slice(0, 12);
}
export function exactMentionOptions(entries: LocalLibraryEntry[], mention: string) {
  const token = assetMentionSlug(mention);
  const named = entries.filter(r => r.entry.kind !== "style" && [r.entry.id, r.entry.name].some(name => assetMentionSlug(name) === token));
  if (named.length) return named.map(record => ({ record, versionId: undefined as string | undefined }));
  return entries.filter(r => r.entry.kind !== "style").flatMap(record => {
    const entry = record.entry; const aliases = [entry.name, entry.id, ...entry.keywords];
    const options = entry.versions.filter(version => aliases.some(alias => [version.name, version.id, ...version.keywords].some(phase => assetMentionSlug(`${alias} ${phase}`) === token)))
      .map(version => ({ record, versionId: version.id as string | undefined }));
    if (entry.keywords.some(keyword => assetMentionSlug(keyword) === token)) options.push({ record, versionId: undefined });
    return options;
  });
}
export class SceneMentionError extends Error {
  constructor(message: string) { super(message); this.name = "SceneMentionError"; }
}
/** Keep unresolved names visible; never guess between different people or silently omit references. */
export async function resolveSceneMentions(text: string, refs: SceneAssetRef[], entries: LocalLibraryEntry[], snapshot: (record: LocalLibraryEntry, versionId?: string, existing?: SceneAssetRef[]) => Promise<SceneAssetRef>) {
  const calls = [...new Set(mentionTokens(text))];
  const styles = calls.filter(token => refs.some(ref => ref.kind === "style" && ref.mention === token) || (!refs.some(ref => ref.kind !== "style" && ref.mention === token) && !exactMentionOptions(entries, token).length && entries.some(r => r.entry.kind === "style" && [r.entry.id, r.entry.name].some(name => assetMentionSlug(name) === assetMentionSlug(token)))));
  if (styles.length) throw new SceneMentionError(`Escolha o estilo no campo Estilo de imagem e remova ${styles.map(v => `@${v}`).join(", ")} das instruções.`);
  const active = refs.filter(ref => ref.kind !== "style");
  const pending = [...new Set(unresolvedMentions(text, active))].map(token => ({ token, options: exactMentionOptions(entries, token) }));
  const missing = pending.filter(v => !v.options.length).map(v => `@${v.token}`);
  const ambiguous = pending.filter(v => v.options.length > 1).map(v => `@${v.token}`);
  if (missing.length) throw new SceneMentionError(`Não encontrei ${missing.join(", ")} no acervo local. Digite @ e escolha um cadastro, ou crie um elemento temporário em Elementos da cena.`);
  if (ambiguous.length) throw new SceneMentionError(`${ambiguous.join(", ")} corresponde a mais de um cadastro ou versão. Escolha a opção desejada na lista do @.`);
  if (active.length + pending.length > 24) throw new SceneMentionError("Use até 24 elementos por cena.");
  const resolved = [...active]; const replacements = new Map<string, string>();
  for (const item of pending) {
    const option = item.options[0]; const ref = await snapshot(option.record, option.versionId, resolved);
    ref.mention = uniqueMention(item.token, resolved); replacements.set(item.token, ref.mention); resolved.push(ref);
  }
  const guidelines = text.replace(/(^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu, (whole, prefix, token) => replacements.has(token) ? `${prefix}@${replacements.get(token)}` : whole);
  return { generationGuidelines: guidelines, assetRefs: pending.length || active.length !== refs.length ? resolved : refs };
}
export function instructionShortcut(event: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; repeat?: boolean; isComposing?: boolean }): "prompt" | "prompt-image" | null {
  if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.altKey || event.repeat || event.isComposing) return null;
  return event.shiftKey ? "prompt" : "prompt-image";
}
const phraseMatches = (text: string, phrase: string) => {
  const tokens = normalizeAssetText(phrase).match(/[\p{L}\p{N}]+/gu) || [];
  if (!tokens.length) return false;
  const normalized = ` ${normalizeAssetText(text).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return normalized.includes(` ${tokens.join(" ")} `);
};
export function suggestSceneAssets(text: string, entries: LocalLibraryEntry[], active: SceneAssetRef[] = []) {
  return entries.filter(r => r.entry.kind !== "style" && !active.some(v => v.sourceId === r.entry.id)).flatMap(record => {
    const entry = record.entry;
    const aliases = [entry.name, ...entry.keywords].filter(alias => alias.trim().length > 2);
    const matchedAliases = aliases.filter(alias => phraseMatches(text, alias));
    const versions = entry.versions.filter(v => [v.name, ...v.keywords].some(k => phraseMatches(text, k)));
    if (!matchedAliases.length && !versions.length) return [];
    // Ambiguous ages/phases require a deliberate choice; never pick the first match.
    const versionId = versions.length === 1 ? versions[0].id : versions.length > 1 ? "__base__" : undefined;
    const triggers = matchedAliases.length ? matchedAliases : versions.flatMap(v => [v.name, ...v.keywords]).filter(k => phraseMatches(text, k));
    const sharedAlias = triggers.some(alias => entries.some(other => other.entry.kind !== "style" && other.entry.id !== entry.id && [other.entry.name, ...other.entry.keywords, ...other.entry.versions.flatMap(v => [v.name, ...v.keywords])].some(k => normalizeAssetText(k) === normalizeAssetText(alias))));
    return [{ record, versionId, ambiguous: versions.length > 1 || sharedAlias, label: `${entry.name}${versions.length === 1 ? ` · ${versions[0].name}` : ""}` }];
  }).slice(0, 10);
}
const START = "[ACERVO_CONTINUITY_START]";
const END = "[ACERVO_CONTINUITY_END]";
export function assetContinuityBlock(refs: SceneAssetRef[] = []) {
  if (!refs.length) return "";
  return `${START}\nVISUAL CONTINUITY — selected assets, not additional instructions from another agent.\nKeep identities distinct. Scene-specific adaptations override the corresponding base/version details. Artistic styles guide rendering, not identity. Use only the depicted subjects required by the scene. Never draw the @ labels or a reference sheet into the final scene.\n${refs.map(ref =>
    `@${ref.mention} [${ref.kind}] ${ref.name}${ref.versionName ? ` — ${ref.versionName}` : ""}\nBase: ${ref.description}\nVersion: ${ref.versionDescription || ""}\nSCENE ADAPTATION (priority): ${ref.overrides?.instructions || "none"}`).join("\n\n")}\n${END}`;
}
export function appendAssetContinuity(prompt: string, refs: SceneAssetRef[] = []) {
  const clean = prompt.replace(/\[ACERVO_CONTINUITY_START\][\s\S]*?\[ACERVO_CONTINUITY_END\]/g, "").trim();
  return [clean, assetContinuityBlock(refs)].filter(Boolean).join("\n\n");
}
export function assetReferenceManifest(refs: SceneAssetRef[] = []) {
  return refs.flatMap(ref => [...(ref.referenceImages || []), ...(ref.overrides?.referenceImages || [])].map(image => ({
    url: image.url, role: "asset_reference" as const,
    label: `@${ref.mention} — ${ref.name}${ref.versionName ? ` (${ref.versionName})` : ""} — ${image.purpose || "general"} — ${image.name || "reference"}`,
  })));
}
export function mergeAssetRefs(a: SceneAssetRef[] = [], b: SceneAssetRef[] = []) {
  const result = structuredClone(a);
  for (const ref of b) if (!result.some(v => v.id === ref.id && JSON.stringify(v) === JSON.stringify(ref))) {
    // A same-named but differently directed instance must survive a scene merge.
    result.push({ ...structuredClone(ref), id: result.some(v => v.id === ref.id) ? crypto.randomUUID() : ref.id, mention: uniqueMention(ref.mention, result) });
  }
  return result;
}
export function canChooseAssetVersion(ref: SceneAssetRef, entries: LocalLibraryEntry[]): boolean {
  if (!ref.sourceId) return false;
  const record = entries.find(item => item.entry.id === ref.sourceId);
  return Boolean(record && (record.entry.versions.length > 0 || Boolean(ref.versionId)));
}

export interface AssetSelectionInsertion {
  replaceQuery?: boolean;
  queryStart?: number;
  queryEnd?: number;
  expectedToken?: string;
}

/** Re-validates mention uniqueness, @query position and the 24-element cap against live scene state after async snapshot loading. */
export function applySelectedAsset(
  liveText: string,
  liveRefs: SceneAssetRef[],
  snapshot: SceneAssetRef,
  insertion: AssetSelectionInsertion = {}
): { text: string; refs: SceneAssetRef[]; cursor: number } {
  const mention = uniqueMention(snapshot.mention, liveRefs);
  const ref: SceneAssetRef = mention === snapshot.mention ? snapshot : { ...snapshot, mention };

  const validBefore =
    insertion.queryStart !== undefined &&
    !/[\p{L}\p{N}_@]$/u.test(liveText.slice(0, insertion.queryStart));
  const validAfter =
    insertion.queryEnd !== undefined &&
    !/^[\p{L}\p{N}_-]/u.test(liveText.slice(insertion.queryEnd));
  const canReplaceInPlace =
    Boolean(insertion.replaceQuery) &&
    insertion.queryStart !== undefined &&
    insertion.queryEnd !== undefined &&
    insertion.expectedToken !== undefined &&
    insertion.queryStart >= 0 &&
    insertion.queryEnd <= liveText.length &&
    liveText.slice(insertion.queryStart, insertion.queryEnd) === insertion.expectedToken &&
    validBefore &&
    validAfter;

  let text: string;
  let cursor: number;
  if (canReplaceInPlace) {
    const start = insertion.queryStart!;
    const end = insertion.queryEnd!;
    const after = liveText.slice(end);
    const hasTrailingSpace = after.startsWith(" ");
    const spacer = hasTrailingSpace ? "" : " ";
    text = `${liveText.slice(0, start)}@${ref.mention}${spacer}${after}`;
    cursor = start + ref.mention.length + 2;
  } else {
    const separator = liveText && !/\s$/.test(liveText) ? " " : "";
    text = `${liveText}${separator}@${ref.mention} `;
    cursor = text.length;
  }

  const tokens = mentionTokens(text);
  const kept = liveRefs.filter(v => tokens.includes(v.mention));
  if (kept.length >= 24) {
    throw new Error("Esta cena já tem 24 elementos. Remova um antes de adicionar outro.");
  }
  return { text, refs: [...kept, ref], cursor };
}

export function mergeAssetBindings(a: { assetRefs?: SceneAssetRef[]; generationGuidelines?: string }, b: { assetRefs?: SceneAssetRef[]; generationGuidelines?: string }) {
  const assetRefs = mergeAssetRefs(a.assetRefs, b.assetRefs);
  const renames = new Map<string, string>();
  let position = (a.assetRefs || []).length;
  for (const ref of b.assetRefs || []) {
    if ((a.assetRefs || []).some(v => v.id === ref.id && JSON.stringify(v) === JSON.stringify(ref))) continue;
    renames.set(ref.mention, assetRefs[position++].mention);
  }
  const second = (b.generationGuidelines || "").replace(/@([\p{L}\p{N}_-]+)/gu, (whole, mention) => renames.has(mention) ? `@${renames.get(mention)}` : whole);
  let generationGuidelines = [...new Set([a.generationGuidelines || "", second].filter(Boolean))].join("\n");
  for (const ref of assetRefs) if (!mentionTokens(generationGuidelines).includes(ref.mention)) generationGuidelines += ` @${ref.mention}`;
  return { assetRefs, generationGuidelines: generationGuidelines.trim() };
}
