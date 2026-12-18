import type { ConnectionGroup, StoryboardScene } from "../types";
import type { LocalLibraryEntry, SceneAssetRef } from "./libraryTypes";
import { assetMentionSlug, assetRefFromEntry, exactMentionOptions, mentionTokens, SceneMentionError, suggestSceneAssets, uniqueMention } from "./sceneAssets";
import { libraryCandidates } from "./referenceSelection";

/** High-contrast 8-color palette for dark UI (#161616 / #1a1a1a). */
export const CONNECTION_GROUP_PALETTE = [
  "#D4AF37", // Ouro
  "#3B82F6", // Azul
  "#10B981", // Esmeralda
  "#F43F5E", // Rosa/Coral
  "#A855F7", // Violeta
  "#06B6D4", // Ciano
  "#F97316", // Laranja
  "#84CC16", // Lima
] as const;

const GROUP_NAME_POOL = ["Alfa", "Beta", "Gama", "Delta", "Épsilon", "Zeta", "Eta", "Teta", "Iota", "Kappa", "Lambda"];

export function createDefaultConnectionGroups(): ConnectionGroup[] {
  return [
    { id: "group-1", name: "Grupo Alfa", color: "#D4AF37", description: "Consistência de personagens e estilo", instruction: "" },
    { id: "group-2", name: "Grupo Beta", color: "#3B82F6", description: "Continuidade de cenários secundários", instruction: "" },
    { id: "group-3", name: "Grupo Gama", color: "#10B981", description: "Esquema cromático complementar", instruction: "" },
  ];
}

/**
 * Resolves project-scoped groups:
 * - Legacy projects without a saved `connectionGroups` field (`undefined` / `null`) receive the 3 defaults.
 * - Explicit empty arrays (`[]`) stay empty (respecting deliberate deletion of all groups),
 *   EXCEPT when loading legacy `storyboard.json` files where the old server coerced missing groups to `[]`
 *   while scenes still reference legacy group IDs (e.g. `"group-1"`).
 */
export function resolveProjectConnectionGroups(
  raw: unknown,
  scenes?: Pick<StoryboardScene, "connectionGroupId" | "connectionGroupIds">[]
): ConnectionGroup[] {
  if (!Array.isArray(raw)) {
    return createDefaultConnectionGroups();
  }
  const normalized: ConnectionGroup[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const g = item as Partial<ConnectionGroup>;
    const id = typeof g.id === "string" && g.id.trim() ? g.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    normalized.push({
      id,
      name: typeof g.name === "string" && g.name.trim() ? g.name : `Grupo ${normalized.length + 1}`,
      color: typeof g.color === "string" && g.color.trim() ? g.color : CONNECTION_GROUP_PALETTE[normalized.length % CONNECTION_GROUP_PALETTE.length],
      description: typeof g.description === "string" ? g.description : "",
      instruction: typeof g.instruction === "string" ? g.instruction : "",
    });
  }
  if (normalized.length > 0) return normalized;
  if (raw.length > 0) return createDefaultConnectionGroups();

  if (Array.isArray(scenes) && scenes.length > 0) {
    const referencedIds = [...new Set(scenes.flatMap(s => getSceneGroupIds(s)))];
    if (referencedIds.length > 0) {
      const defaultsById = new Map(createDefaultConnectionGroups().map(g => [g.id, g]));
      const recovered: ConnectionGroup[] = [];
      for (const id of referencedIds) {
        const preset = defaultsById.get(id);
        if (preset) {
          recovered.push({ ...preset });
        } else {
          recovered.push({
            id,
            name: `Grupo ${recovered.length + 1}`,
            color: CONNECTION_GROUP_PALETTE[recovered.length % CONNECTION_GROUP_PALETTE.length],
            description: "",
            instruction: "",
          });
        }
      }
      return recovered;
    }
  }
  return [];
}

/** Backward-compatible reader: supports new `connectionGroupIds` and legacy `connectionGroupId`, removing duplicates and orphaned IDs. */
export function getSceneGroupIds(
  scene: Pick<StoryboardScene, "connectionGroupId" | "connectionGroupIds"> | undefined | null,
  groups?: Pick<ConnectionGroup, "id">[]
): string[] {
  if (!scene) return [];
  const raw = Array.isArray(scene.connectionGroupIds)
    ? scene.connectionGroupIds
    : scene.connectionGroupId
      ? [scene.connectionGroupId]
      : [];
  const validIds = groups ? new Set(groups.map(g => g.id)) : null;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const id of raw) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    if (validIds && !validIds.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** Writes both `connectionGroupIds` and legacy mirror `connectionGroupId = ids[0]` for full backward compatibility. */
export function withSceneGroupIds<T extends Pick<StoryboardScene, "connectionGroupId" | "connectionGroupIds">>(
  scene: T,
  ids: string[]
): T {
  const unique = [...new Set(ids.filter(Boolean))];
  return {
    ...scene,
    connectionGroupIds: unique.length > 0 ? unique : undefined,
    connectionGroupId: unique[0] || undefined,
  };
}

export function setSceneGroupMembership<T extends Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">>(
  scenes: T[],
  sceneId: string,
  groupId: string,
  inGroup: boolean,
  groups?: Pick<ConnectionGroup, "id">[]
): T[] {
  return scenes.map(scene => {
    if (scene.id !== sceneId) return scene;
    const current = getSceneGroupIds(scene, groups);
    const next = inGroup
      ? current.includes(groupId) ? current : [...current, groupId]
      : current.filter(id => id !== groupId);
    return withSceneGroupIds(scene, next);
  });
}

export function toggleSceneInGroup<T extends Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">>(
  scenes: T[],
  sceneId: string,
  groupId: string,
  groups?: Pick<ConnectionGroup, "id">[]
): T[] {
  const target = scenes.find(s => s.id === sceneId);
  if (!target) return scenes;
  const currentlyIn = getSceneGroupIds(target, groups).includes(groupId);
  return setSceneGroupMembership(scenes, sceneId, groupId, !currentlyIn, groups);
}

/** Shift+Click range operation: applies `targetState` to every scene between `fromIndex` and `toIndex` (inclusive). */
export function applyRangeToggle<T extends Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">>(
  scenes: T[],
  fromIndex: number,
  toIndex: number,
  groupId: string,
  targetState: boolean,
  groups?: Pick<ConnectionGroup, "id">[]
): T[] {
  if (!scenes.length || fromIndex < 0 || toIndex < 0 || fromIndex >= scenes.length || toIndex >= scenes.length) {
    return scenes;
  }
  const start = Math.min(fromIndex, toIndex);
  const end = Math.max(fromIndex, toIndex);
  const rangeIds = new Set(scenes.slice(start, end + 1).map(s => s.id));
  return scenes.map(scene => {
    if (!rangeIds.has(scene.id)) return scene;
    const current = getSceneGroupIds(scene, groups);
    const next = targetState
      ? current.includes(groupId) ? current : [...current, groupId]
      : current.filter(id => id !== groupId);
    return withSceneGroupIds(scene, next);
  });
}

export function removeGroupFromScene<T extends Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">>(
  scenes: T[],
  sceneId: string,
  groupId: string,
  groups?: Pick<ConnectionGroup, "id">[]
): T[] {
  return setSceneGroupMembership(scenes, sceneId, groupId, false, groups);
}

export function nextGroupColor(existingColors: string[]): string {
  const used = new Set(existingColors.map(c => c.toUpperCase()));
  return CONNECTION_GROUP_PALETTE.find(c => !used.has(c.toUpperCase())) || CONNECTION_GROUP_PALETTE[existingColors.length % CONNECTION_GROUP_PALETTE.length];
}

export function nextGroupName(existingNames: string[]): string {
  const used = new Set(existingNames.map(n => n.trim().replace(/^Grupo\s+/i, "").toLowerCase()));
  for (const label of GROUP_NAME_POOL) {
    if (!used.has(label.toLowerCase())) return `Grupo ${label}`;
  }
  let idx = existingNames.length + 1;
  while (used.has(String(idx))) idx++;
  return `Grupo ${idx}`;
}

export function createGroup(
  groups: ConnectionGroup[],
  name?: string,
  color?: string
): { groups: ConnectionGroup[]; created: ConnectionGroup } {
  const trimmed = (name || "").trim() || nextGroupName(groups.map(g => g.name));
  const chosenColor = (color || "").trim() || nextGroupColor(groups.map(g => g.color));
  const created: ConnectionGroup = {
    id: `group-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    color: chosenColor,
    description: "",
    instruction: "",
  };
  return { groups: [...groups, created], created };
}

export function updateGroup(
  groups: ConnectionGroup[],
  id: string,
  patch: Partial<Pick<ConnectionGroup, "name" | "color" | "description" | "instruction">>
): ConnectionGroup[] {
  return groups.map(group => (group.id === id ? { ...group, ...patch } : group));
}

export function deleteGroup<T extends Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">>(
  groups: ConnectionGroup[],
  scenes: T[],
  id: string
): { groups: ConnectionGroup[]; scenes: T[] } {
  const nextGroups = groups.filter(g => g.id !== id);
  const nextScenes = scenes.map(scene => {
    const current = getSceneGroupIds(scene);
    if (!current.includes(id)) return scene;
    return withSceneGroupIds(scene, current.filter(gid => gid !== id));
  });
  return { groups: nextGroups, scenes: nextScenes };
}

export function cloneConnectionGroupIds(
  scene: Pick<StoryboardScene, "connectionGroupId" | "connectionGroupIds">,
  groups?: Pick<ConnectionGroup, "id">[]
): { connectionGroupIds?: string[]; connectionGroupId?: string } {
  const ids = getSceneGroupIds(scene, groups);
  return {
    connectionGroupIds: ids.length > 0 ? [...ids] : undefined,
    connectionGroupId: ids[0] || undefined,
  };
}

export function mergeConnectionGroupIds(
  a: Pick<StoryboardScene, "connectionGroupId" | "connectionGroupIds">,
  b: Pick<StoryboardScene, "connectionGroupId" | "connectionGroupIds">,
  groups?: Pick<ConnectionGroup, "id">[]
): { connectionGroupIds?: string[]; connectionGroupId?: string } {
  const merged = [...new Set([...getSceneGroupIds(a, groups), ...getSceneGroupIds(b, groups)])];
  return {
    connectionGroupIds: merged.length > 0 ? merged : undefined,
    connectionGroupId: merged[0] || undefined,
  };
}

export interface ConnectedSceneLink<T = StoryboardScene> {
  scene: T;
  sharedGroups: ConnectionGroup[];
}

/**
 * Returns all other scenes sharing >= 1 group with `scene`, deduplicated by `scene.id`,
 * along with the list of shared groups in group-definition order.
 */
export function getConnectedScenesForScene<T extends Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">>(
  scene: T | undefined | null,
  allScenes: T[],
  groups: ConnectionGroup[]
): ConnectedSceneLink<T>[] {
  if (!scene) return [];
  const sceneGroupIds = getSceneGroupIds(scene, groups);
  if (sceneGroupIds.length === 0) return [];
  const sceneGroupSet = new Set(sceneGroupIds);
  const groupById = new Map(groups.map(g => [g.id, g]));
  const result: ConnectedSceneLink<T>[] = [];
  const seenScenes = new Set<string>();

  for (const candidate of allScenes) {
    if (candidate.id === scene.id || seenScenes.has(candidate.id)) continue;
    const candidateIds = getSceneGroupIds(candidate, groups);
    const shared = candidateIds
      .filter(id => sceneGroupSet.has(id))
      .map(id => groupById.get(id))
      .filter((g): g is ConnectionGroup => Boolean(g));
    if (shared.length > 0) {
      seenScenes.add(candidate.id);
      result.push({ scene: candidate, sharedGroups: shared });
    }
  }
  return result;
}

/** Collects the unique shared groups across all connected links for a scene (preserving group list order). */
export function getSharedGroupsForScene<T extends Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">>(
  scene: T | undefined | null,
  allScenes: T[],
  groups: ConnectionGroup[]
): ConnectionGroup[] {
  const links = getConnectedScenesForScene(scene, allScenes, groups);
  if (!links.length) return [];
  const sharedIds = new Set(links.flatMap(link => link.sharedGroups.map(g => g.id)));
  return groups.filter(g => sharedIds.has(g.id));
}

export interface GroupCharacterChip {
  mention: string;
  label: string;
}

/** Collects unique character/element `@mentions` present across the scenes of a group (bound refs, `@` tokens, and matched library entries). */
export function groupCharacters(
  groupId: string,
  scenes: Pick<StoryboardScene, "id" | "text" | "generationGuidelines" | "assetRefs" | "connectionGroupId" | "connectionGroupIds">[],
  groups?: Pick<ConnectionGroup, "id">[],
  libraryEntries: LocalLibraryEntry[] = []
): GroupCharacterChip[] {
  const inGroup = scenes.filter(s => getSceneGroupIds(s, groups).includes(groupId));
  const chips = new Map<string, GroupCharacterChip>();

  for (const scene of inGroup) {
    for (const ref of scene.assetRefs || []) {
      if (ref.kind === "style") continue;
      if (!chips.has(ref.mention)) {
        const label = ref.versionName ? `${ref.name || ref.mention} · ${ref.versionName}` : (ref.name || ref.mention);
        chips.set(ref.mention, { mention: ref.mention, label });
      }
    }
    for (const token of mentionTokens(scene.generationGuidelines || "")) {
      if (!chips.has(token)) {
        chips.set(token, { mention: token, label: token });
      }
    }
  }

  if (libraryEntries.length > 0 && inGroup.length > 0) {
    const combinedText = inGroup.map(s => `${s.text || ""}\n${s.generationGuidelines || ""}`).join("\n");
    const existingRefs = inGroup.flatMap(s => s.assetRefs || []);
    const suggestions = suggestSceneAssets(combinedText, libraryEntries, existingRefs);
    for (const item of suggestions) {
      if (item.record.entry.kind === "style") continue;
      const version = item.versionId && item.versionId !== "__base__"
        ? item.record.entry.versions.find(v => v.id === item.versionId)
        : undefined;
      const slug = assetMentionSlug(version ? `${item.record.entry.name} ${version.name}` : item.record.entry.name);
      if (slug && !chips.has(slug)) {
        const label = version ? `${item.record.entry.name} · ${version.name}` : item.record.entry.name;
        chips.set(slug, { mention: slug, label });
      }
    }
  }

  return Array.from(chips.values());
}

export interface GroupMentionOptionSuggestion {
  mention: string;
  label: string;
}

export interface GroupMentionDiagnosis {
  token: string;
  status: "resolved" | "ambiguous" | "missing" | "style" | "limit";
  /** Display label when unambiguously resolved (e.g. "São José · 28 anos"). */
  resolvedLabel?: string;
  /** Whether resolved from the local Acervo or from a scene inside the group. */
  source?: "library" | "scene";
  /** Candidate exact mentions when ambiguous (every option is verified distinct and unambiguous). */
  options?: GroupMentionOptionSuggestion[];
  /** Human-readable PT-BR diagnostic message for warnings and errors. */
  message?: string;
}

export interface GroupMentionIssue extends GroupMentionDiagnosis {
  status: "ambiguous" | "missing" | "style" | "limit";
  groupId: string;
  groupName: string;
}

export interface GroupInheritedAssetsResult {
  /** Individual card refs (highest priority) followed by dynamically inherited group refs (deduplicated). */
  effectiveAssetRefs: SceneAssetRef[];
  /** Only the refs inherited from the scene's shared connection group instructions. */
  inheritedAssetRefs: SceneAssetRef[];
  /** Group `@mentions` (lowercase) superseded because the individual card already binds that same asset (e.g. a different version or alias). */
  supersededGroupMentions: Map<string, string>;
  /** Unresolved, ambiguous, style, or cap-exceeded `@mentions` encountered in active shared groups (empty when all valid). */
  issues: GroupMentionIssue[];
}

function isLibraryStyleMention(entries: LocalLibraryEntry[], token: string): boolean {
  const slug = assetMentionSlug(token);
  if (!slug) return false;
  return entries.some(
    r =>
      r.entry.kind === "style" &&
      [r.entry.id, r.entry.name].some(name => assetMentionSlug(name) === slug)
  );
}

function sceneAssetIdentityKey(ref: SceneAssetRef): string {
  if (ref.sourceId) {
    return `src:${ref.sourceId}:${ref.versionId || "base"}`;
  }
  return `tmp:${ref.mention.toLowerCase()}:${ref.name.toLowerCase()}:${(ref.versionName || "").toLowerCase()}:${(ref.description || "").trim().toLowerCase()}`;
}

function findDistinctSceneMatches(refs: SceneAssetRef[], token: string): SceneAssetRef[] {
  const tokenKey = token.toLowerCase();
  const tokenSlug = assetMentionSlug(token);
  const exact = refs.filter(r => r.mention.toLowerCase() === tokenKey);
  const candidates = exact.length > 0
    ? exact
    : refs.filter(r => assetMentionSlug(r.versionName ? `${r.name} ${r.versionName}` : r.name) === tokenSlug);

  const unique: SceneAssetRef[] = [];
  const seenIdentity = new Set<string>();
  for (const ref of candidates) {
    const identityKey = sceneAssetIdentityKey(ref);
    if (seenIdentity.has(identityKey)) continue;
    seenIdentity.add(identityKey);
    unique.push(ref);
  }
  return unique;
}

type ResolvedGroupMentionTarget =
  | {
      status: "resolved";
      source: "library";
      libraryOption: ReturnType<typeof exactMentionOptions>[number];
      resolvedLabel: string;
    }
  | {
      status: "resolved";
      source: "scene";
      sceneRef: SceneAssetRef;
      resolvedLabel: string;
    }
  | {
      status: "ambiguous";
      source: "library";
      libraryOptions: ReturnType<typeof exactMentionOptions>;
      options: GroupMentionOptionSuggestion[];
      message: string;
    }
  | {
      status: "ambiguous";
      source: "scene";
      sceneRefs: SceneAssetRef[];
      options: GroupMentionOptionSuggestion[];
      message: string;
    }
  | {
      status: "style";
      message: string;
    }
  | {
      status: "missing";
      message: string;
    };

/**
 * Single source of truth for resolving a `@token` inside a group's instruction against the
 * local Acervo and ALL scenes belonging to that group. Shared by both the Group Editor UI
 * (`inspectGroupInstructionMentions`) and runtime generation (`resolveGroupInheritedAssetRefs`),
 * guaranteeing that any mention shown as resolved (green) in the Grid resolves identically at runtime.
 */
function resolveGroupMentionTarget(
  token: string,
  groupRefs: SceneAssetRef[],
  libraryEntries: LocalLibraryEntry[],
  includeSuggestions = true
): ResolvedGroupMentionTarget {
  const options = libraryEntries.length > 0 ? exactMentionOptions(libraryEntries, token) : [];
  if (options.length === 1) {
    const opt = options[0];
    const entry = opt.record.entry;
    const version = entry.versions.find(v => v.id === (opt.versionId || entry.defaultVersionId));
    return {
      status: "resolved",
      source: "library",
      libraryOption: opt,
      resolvedLabel: version ? `${entry.name} · ${version.name}` : entry.name,
    };
  }

  if (options.length > 1) {
    const suggestions: GroupMentionOptionSuggestion[] = [];
    if (includeSuggestions) {
      const seenSlugs = new Set<string>([token.toLowerCase()]);
      for (const opt of options) {
        const entry = opt.record.entry;
        const version = opt.versionId ? entry.versions.find(v => v.id === opt.versionId) : undefined;
        const label = version ? `${entry.name} · ${version.name}` : entry.name;
        const candidateSlugs = [
          assetMentionSlug(version ? `${entry.name} ${version.name}` : entry.name),
          assetMentionSlug(version ? `${entry.id} ${version.id}` : entry.id),
        ];
        const chosen = candidateSlugs.find(slug => {
          if (!slug || seenSlugs.has(slug.toLowerCase())) return false;
          const verified = resolveGroupMentionTarget(slug, groupRefs, libraryEntries, false);
          return (
            verified.status === "resolved" &&
            verified.source === "library" &&
            verified.libraryOption.record.entry.id === entry.id &&
            (verified.libraryOption.versionId || undefined) === (opt.versionId || undefined)
          );
        });
        if (chosen) {
          seenSlugs.add(chosen.toLowerCase());
          suggestions.push({ mention: chosen, label });
        }
      }
    }
    const labels = options
      .map(opt => {
        const entry = opt.record.entry;
        const version = opt.versionId ? entry.versions.find(v => v.id === opt.versionId) : undefined;
        return version ? `${entry.name} · ${version.name}` : entry.name;
      })
      .join(", ");
    const message = suggestions.length > 0
      ? `@${token} corresponde a mais de um cadastro ou versão (${labels}). Escolha a opção exata.`
      : `@${token} corresponde a mais de um cadastro ou versão (${labels}). Ajuste os nomes no Acervo para desambiguar.`;
    return { status: "ambiguous", source: "library", libraryOptions: options, options: suggestions, message };
  }

  const sceneMatches = findDistinctSceneMatches(groupRefs, token);
  if (sceneMatches.length === 1) {
    const match = sceneMatches[0];
    return {
      status: "resolved",
      source: "scene",
      sceneRef: match,
      resolvedLabel: match.versionName ? `${match.name} · ${match.versionName}` : match.name,
    };
  }

  if (sceneMatches.length > 1) {
    const suggestions: GroupMentionOptionSuggestion[] = [];
    if (includeSuggestions) {
      const seenSlugs = new Set<string>([token.toLowerCase()]);
      for (const match of sceneMatches) {
        const label = match.versionName ? `${match.name} · ${match.versionName}` : match.name;
        const targetKey = sceneAssetIdentityKey(match);
        const candidateSlugs = [
          assetMentionSlug(match.versionName ? `${match.name} ${match.versionName}` : match.name),
          match.mention,
        ];
        const chosen = candidateSlugs.find(slug => {
          if (!slug || seenSlugs.has(slug.toLowerCase())) return false;
          const verified = resolveGroupMentionTarget(slug, groupRefs, libraryEntries, false);
          return (
            verified.status === "resolved" &&
            verified.source === "scene" &&
            sceneAssetIdentityKey(verified.sceneRef) === targetKey
          );
        });
        if (chosen) {
          seenSlugs.add(chosen.toLowerCase());
          suggestions.push({ mention: chosen, label });
        }
      }
    }
    const labels = sceneMatches
      .map(m => (m.versionName ? `${m.name} · ${m.versionName}` : m.name))
      .join(", ");
    const message = suggestions.length > 0
      ? `@${token} corresponde a múltiplos elementos nas cenas deste grupo (${labels}). Escolha a opção exata.`
      : `@${token} corresponde a múltiplos elementos nas cenas deste grupo com o mesmo nome e menção (${labels}). Diferencie o nome ou a menção em uma das cartelas (ou cadastre no Acervo).`;
    return { status: "ambiguous", source: "scene", sceneRefs: sceneMatches, options: suggestions, message };
  }

  if (isLibraryStyleMention(libraryEntries, token)) {
    return {
      status: "style",
      message: `Escolha o estilo no campo Estilo de imagem e remova @${token} da instrução do grupo.`,
    };
  }

  return {
    status: "missing",
    message: `Não encontrei @${token} no acervo local nem nas cenas deste grupo.`,
  };
}

/** Replaces exact occurrences of `@oldToken` in a group instruction with `@newMention`. */
export function replaceGroupMentionToken(instruction: string, oldToken: string, newMention: string): string {
  const escaped = oldToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return instruction.replace(
    new RegExp(`(^|[^\\p{L}\\p{N}_@])@${escaped}(?![\\p{L}\\p{N}_-])`, "gu"),
    `$1@${newMention}`
  );
}

/**
 * Inspects every unique `@mention` inside a group's instruction against the local Acervo
 * and ALL scenes currently in that group, using the same unified resolver as runtime generation.
 */
export function inspectGroupInstructionMentions(
  group: Pick<ConnectionGroup, "id" | "name" | "instruction"> | undefined | null,
  scenes: Pick<StoryboardScene, "id" | "assetRefs" | "connectionGroupId" | "connectionGroupIds">[],
  groups?: Pick<ConnectionGroup, "id">[],
  libraryEntries: LocalLibraryEntry[] = []
): GroupMentionDiagnosis[] {
  if (!group) return [];
  const instruction = (group.instruction || "").trim();
  if (!instruction) return [];

  const tokens = [...new Set(mentionTokens(instruction))];
  if (tokens.length === 0) return [];

  const groupRefs = scenes
    .filter(s => getSceneGroupIds(s, groups).includes(group.id))
    .flatMap(s => (s.assetRefs || []).filter(r => r.kind !== "style"));

  return tokens.map(token => {
    const target = resolveGroupMentionTarget(token, groupRefs, libraryEntries, true);
    if (target.status === "resolved") {
      return {
        token,
        status: "resolved",
        source: target.source,
        resolvedLabel: target.resolvedLabel,
      };
    }
    if (target.status === "ambiguous") {
      return {
        token,
        status: "ambiguous",
        options: target.options,
        message: target.message,
      };
    }
    return {
      token,
      status: target.status,
      message: target.message,
    };
  });
}

function formatGroupMentionIssuesError(issues: GroupMentionIssue[], cap: number): string {
  const byGroup = new Map<
    string,
    { groupName: string; styles: GroupMentionIssue[]; ambiguous: GroupMentionIssue[]; missing: GroupMentionIssue[]; limit: GroupMentionIssue[] }
  >();
  for (const issue of issues) {
    let bucket = byGroup.get(issue.groupId);
    if (!bucket) {
      bucket = { groupName: issue.groupName, styles: [], ambiguous: [], missing: [], limit: [] };
      byGroup.set(issue.groupId, bucket);
    }
    if (issue.status === "style") bucket.styles.push(issue);
    else if (issue.status === "ambiguous") bucket.ambiguous.push(issue);
    else if (issue.status === "limit") bucket.limit.push(issue);
    else bucket.missing.push(issue);
  }

  const parts: string[] = [];
  for (const bucket of byGroup.values()) {
    if (bucket.styles.length > 0) {
      const list = bucket.styles.map(i => `@${i.token}`).join(", ");
      parts.push(`No grupo "${bucket.groupName}": escolha o estilo no campo Estilo de imagem e remova ${list} da instrução do grupo.`);
    }
    if (bucket.ambiguous.length > 0) {
      const details = bucket.ambiguous.map(i => {
        const opts = i.options?.length ? ` (${i.options.map(o => `@${o.mention}`).join(" ou ")})` : "";
        return `@${i.token}${opts}`;
      }).join(", ");
      parts.push(`No grupo "${bucket.groupName}": ${details} corresponde a mais de um cadastro ou versão. Especifique a opção exata na instrução do grupo antes de gerar.`);
    }
    if (bucket.missing.length > 0) {
      const list = bucket.missing.map(i => `@${i.token}`).join(", ");
      parts.push(`No grupo "${bucket.groupName}": não encontrei ${list} no acervo local nem nas cenas deste grupo. Corrija a menção no editor do grupo antes de gerar.`);
    }
    if (bucket.limit.length > 0) {
      const list = bucket.limit.map(i => `@${i.token}`).join(", ");
      parts.push(`No grupo "${bucket.groupName}": a cena atingiu o limite de ${cap} elementos e não pode herdar ${list}. Remova um elemento da cartela ou da instrução do grupo antes de gerar.`);
    }
  }
  return parts.join(" ");
}

/**
 * Dynamically inherits `@personagem` / `@elemento` descriptions and visual references mentioned in
 * the instructions of the scene's SHARED connection groups (>= 2 scenes in the group), WITHOUT mutating `scene.assetRefs`:
 * - Uses the exact same unified resolver (`resolveGroupMentionTarget`) as `inspectGroupInstructionMentions`,
 *   searching ALL scenes in the group (including the current scene itself).
 * - Requires at least 1 other scene in the same group (matching `buildGroupContinuityContext` and the UI notice).
 * - Individual card bindings ALWAYS prevail over group bindings (matched by `sourceId`, `id`, identity key, or `mention`).
 * - Duplicate `@mentions` or same-asset references across card + multiple groups are included ONCE.
 * - Library entries are resolved synchronously via `libraryCandidates`, so downstream `selectReferences`
 *   and WebP `/api/library/generation` compaction apply automatically with zero IndexedDB bloat.
 * - Temporary or portable-project elements missing from the local library inherit from group scenes,
 *   stripping scene-specific `overrides`.
 * - When `strict: true` (used before AI generation), throws `SceneMentionError` if any active shared group
 *   contains an unresolved, ambiguous, style, or cap-exceeded (`> maxElements`) `@mention` instead of silently ignoring it.
 */
export function resolveGroupInheritedAssetRefs(params: {
  scene: Pick<StoryboardScene, "id" | "assetRefs" | "connectionGroupId" | "connectionGroupIds"> | undefined | null;
  allScenes?: Pick<StoryboardScene, "id" | "assetRefs" | "connectionGroupId" | "connectionGroupIds">[];
  groups: ConnectionGroup[];
  libraryEntries?: LocalLibraryEntry[];
  maxElements?: number;
  strict?: boolean;
}): GroupInheritedAssetsResult {
  const cap = Math.max(1, params.maxElements ?? 24);
  const cardRefs = (params.scene?.assetRefs || []).filter(r => r.kind !== "style");
  const effectiveAssetRefs: SceneAssetRef[] = [...cardRefs];
  const inheritedAssetRefs: SceneAssetRef[] = [];
  const supersededGroupMentions = new Map<string, string>();
  const issues: GroupMentionIssue[] = [];

  if (!params.scene) {
    return { effectiveAssetRefs, inheritedAssetRefs, supersededGroupMentions, issues };
  }

  const allScenes = params.allScenes || [];
  // Require the exact same condition as textual group continuity: only groups shared with >= 1 other scene.
  const sharedGroups = getSharedGroupsForScene(params.scene, allScenes, params.groups);
  if (sharedGroups.length === 0) {
    return { effectiveAssetRefs, inheritedAssetRefs, supersededGroupMentions, issues };
  }

  const libraryEntries = params.libraryEntries || [];
  // Always include the current scene alongside sibling scenes so resolution matches `inspectGroupInstructionMentions` identically.
  const scenesWithSelf = [params.scene, ...allScenes.filter(s => s.id !== params.scene!.id)];

  const ownedMentions = new Set<string>();
  const ownedBySourceId = new Map<string, SceneAssetRef>();
  const ownedById = new Map<string, SceneAssetRef>();
  const ownedByIdentity = new Map<string, SceneAssetRef>();
  const registerOwned = (ref: SceneAssetRef, aliasToken?: string) => {
    if (aliasToken) ownedMentions.add(aliasToken.toLowerCase());
    if (ref.mention) ownedMentions.add(ref.mention.toLowerCase());
    if (ref.sourceId && !ownedBySourceId.has(ref.sourceId)) ownedBySourceId.set(ref.sourceId, ref);
    if (ref.id && !ownedById.has(ref.id)) ownedById.set(ref.id, ref);
    const idKey = sceneAssetIdentityKey(ref);
    if (!ownedByIdentity.has(idKey)) ownedByIdentity.set(idKey, ref);
  };
  for (const ref of cardRefs) registerOwned(ref);

  const seenIssues = new Set<string>();
  const recordIssue = (issue: GroupMentionIssue) => {
    const key = `${issue.groupId}:${issue.token.toLowerCase()}`;
    if (seenIssues.has(key)) return;
    seenIssues.add(key);
    issues.push(issue);
  };

  for (const group of sharedGroups) {
    const instruction = (group.instruction || "").trim();
    if (!instruction) continue;
    const tokens = mentionTokens(instruction);
    if (tokens.length === 0) continue;

    const groupRefs = scenesWithSelf
      .filter(s => getSceneGroupIds(s, params.groups).includes(group.id))
      .flatMap(s => (s.assetRefs || []).filter(r => r.kind !== "style"));

    for (const token of tokens) {
      const tokenKey = token.toLowerCase();
      if (ownedMentions.has(tokenKey)) continue;

      const target = resolveGroupMentionTarget(token, groupRefs, libraryEntries, true);

      if (target.status === "resolved" && target.source === "library") {
        const option = target.libraryOption;
        const existingOwner = ownedBySourceId.get(option.record.entry.id);
        if (existingOwner) {
          supersededGroupMentions.set(tokenKey, existingOwner.name || option.record.entry.name);
          continue;
        }
        if (effectiveAssetRefs.length >= cap) {
          recordIssue({
            groupId: group.id,
            groupName: group.name,
            token,
            status: "limit",
            message: `A cena atingiu o limite de ${cap} elementos e não pode herdar @${token} do grupo "${group.name}".`,
          });
          continue;
        }
        const baseRef = assetRefFromEntry(option.record, option.versionId, effectiveAssetRefs);
        const ref: SceneAssetRef = {
          ...baseRef,
          id: `group-inherited:${group.id}:${option.record.entry.id}:${baseRef.versionId || "base"}`,
          mention: uniqueMention(token, effectiveAssetRefs),
          referenceImages: libraryCandidates(option.record.entry, baseRef.versionId),
        };
        registerOwned(ref, tokenKey);
        effectiveAssetRefs.push(ref);
        inheritedAssetRefs.push(ref);
        continue;
      }

      if (target.status === "resolved" && target.source === "scene") {
        const match = target.sceneRef;
        const existingOwner =
          (match.sourceId ? ownedBySourceId.get(match.sourceId) : undefined) ||
          ownedById.get(match.id) ||
          ownedByIdentity.get(sceneAssetIdentityKey(match));
        if (existingOwner) {
          supersededGroupMentions.set(tokenKey, existingOwner.name);
          continue;
        }
        if (effectiveAssetRefs.length >= cap) {
          recordIssue({
            groupId: group.id,
            groupName: group.name,
            token,
            status: "limit",
            message: `A cena atingiu o limite de ${cap} elementos e não pode herdar @${token} do grupo "${group.name}".`,
          });
          continue;
        }
        const cloned: SceneAssetRef = {
          ...match,
          id: `group-inherited:${group.id}:${match.id}`,
          mention: uniqueMention(token, effectiveAssetRefs),
          referenceImages: (match.referenceImages || []).map(img => ({ ...img })),
          overrides: { instructions: "", referenceImages: [] },
        };
        registerOwned(cloned, tokenKey);
        effectiveAssetRefs.push(cloned);
        inheritedAssetRefs.push(cloned);
        continue;
      }

      if (target.status === "ambiguous") {
        if (target.source === "library") {
          const uniqueEntryIds = [...new Set(target.libraryOptions.map(o => o.record.entry.id))];
          if (uniqueEntryIds.length === 1 && ownedBySourceId.has(uniqueEntryIds[0])) {
            supersededGroupMentions.set(tokenKey, ownedBySourceId.get(uniqueEntryIds[0])!.name);
            continue;
          }
        } else {
          const uniqueSourceIds = [...new Set(target.sceneRefs.map(m => m.sourceId).filter((id): id is string => Boolean(id)))];
          if (uniqueSourceIds.length === 1 && target.sceneRefs.every(m => m.sourceId === uniqueSourceIds[0]) && ownedBySourceId.has(uniqueSourceIds[0])) {
            supersededGroupMentions.set(tokenKey, ownedBySourceId.get(uniqueSourceIds[0])!.name);
            continue;
          }
        }
        recordIssue({
          groupId: group.id,
          groupName: group.name,
          token,
          status: "ambiguous",
          options: target.options,
          message: target.message,
        });
        continue;
      }

      recordIssue({
        groupId: group.id,
        groupName: group.name,
        token,
        status: target.status,
        message: target.message,
      });
    }
  }

  if (params.strict && issues.length > 0) {
    throw new SceneMentionError(formatGroupMentionIssuesError(issues, cap));
  }

  return { effectiveAssetRefs, inheritedAssetRefs, supersededGroupMentions, issues };
}

function isEmbeddableHistoryUrl(url: string | undefined): boolean {
  if (!url) return false;
  return (
    url.startsWith("idb://") ||
    url.startsWith("data:") ||
    url.startsWith("/api/") ||
    url.startsWith("asset://")
  );
}

/**
 * Prepares `assetRefsUsed` for version history persistence:
 * preserves card-owned refs verbatim and strips raw library-relative paths (`"images/..."`)
 * from ephemeral group-inherited refs so `.dmproj` transfer validation never rejects unembedded paths.
 */
export function sanitizeAssetRefsForHistory(
  effectiveRefs: SceneAssetRef[],
  cardRefs: SceneAssetRef[] = []
): SceneAssetRef[] {
  const cardIds = new Set(cardRefs.map(r => r.id));
  return effectiveRefs.map(ref => {
    if (cardIds.has(ref.id)) return structuredClone(ref);
    return {
      ...structuredClone(ref),
      referenceImages: (ref.referenceImages || [])
        .filter(img => isEmbeddableHistoryUrl(img.url))
        .map(img => ({ ...img })),
      overrides: {
        instructions: ref.overrides?.instructions || "",
        referenceImages: (ref.overrides?.referenceImages || [])
          .filter(img => isEmbeddableHistoryUrl(img.url))
          .map(img => ({ ...img })),
      },
    };
  });
}

/**
 * Strips `@` from any `@mention` inside a group instruction that already appears in `alreadyMentioned`
 * (individual scene guidelines or an earlier group instruction), replacing it with its clean display name
 * so the sentence remains natural and no `@personagem` chip is sent twice in the same prompt.
 */
export function deduplicateGroupInstructionText(
  instruction: string,
  alreadyMentioned: Set<string>,
  assetRefs: Pick<SceneAssetRef, "mention" | "name">[] = [],
  supersededMentions?: Map<string, string> | Record<string, string>
): string {
  const nameByMention = new Map<string, string>();
  for (const ref of assetRefs) {
    if (ref.mention) nameByMention.set(ref.mention.toLowerCase(), ref.name || ref.mention);
  }
  const supersededMap =
    supersededMentions instanceof Map
      ? supersededMentions
      : supersededMentions && typeof supersededMentions === "object"
        ? new Map(Object.entries(supersededMentions).map(([k, v]) => [k.toLowerCase(), String(v)]))
        : null;

  return instruction.replace(/(^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu, (whole, prefix: string, token: string) => {
    const key = token.toLowerCase();
    if (supersededMap?.has(key)) {
      return `${prefix}${supersededMap.get(key) || nameByMention.get(key) || token}`;
    }
    if (alreadyMentioned.has(key)) {
      return `${prefix}${nameByMention.get(key) || token}`;
    }
    alreadyMentioned.add(key);
    return whole;
  });
}

/** Deduplicates `SceneAssetRef` items by mention so `appendAssetContinuity` never describes the same asset twice. */
export function deduplicateAssetRefsByMention(refs: SceneAssetRef[] = []): SceneAssetRef[] {
  const seen = new Set<string>();
  const out: SceneAssetRef[] = [];
  for (const ref of refs) {
    const key = (ref.mention || "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

export interface ConnectedScenePayloadItem {
  sceneNumber?: string;
  text?: string;
  description?: string;
  prompt?: string;
  generatedImageUrl?: string;
  visualInstructionImage?: string;
  sharedGroups?: Array<{ id?: string; name: string; instruction?: string; description?: string }>;
}

export interface ConnectedGroupInstructionPayload {
  id?: string;
  name: string;
  instruction?: string;
  description?: string;
}

/**
 * Builds the `CRITICAL VISUAL CONTINUITY` block shared by client clipboard copy,
 * `/api/storyboard/regenerate-scene`, and `/api/storyboard/chat-edit`.
 * - Lists each connected scene once (deduplicated) with its shared group names.
 * - Injects each shared group's general instruction ONCE (falling back to `description` for legacy projects).
 * - Guarantees no `@mention` chip already present in `individualGuidelines` (or an earlier group) is duplicated.
 */
export function buildGroupContinuityContext(params: {
  connectedScenes?: ConnectedScenePayloadItem[];
  connectedGroups?: ConnectedGroupInstructionPayload[];
  individualGuidelines?: string;
  assetRefs?: Pick<SceneAssetRef, "mention" | "name">[];
  supersededMentions?: Map<string, string> | Record<string, string>;
}): string {
  const scenes = Array.isArray(params.connectedScenes) ? params.connectedScenes : [];
  if (scenes.length === 0) return "";

  // Collect shared groups once (explicit `connectedGroups` or derived from `connectedScenes[].sharedGroups`).
  const groupList: ConnectedGroupInstructionPayload[] = [];
  const seenGroups = new Set<string>();
  const pushGroup = (g?: ConnectedGroupInstructionPayload) => {
    if (!g || !g.name) return;
    const key = g.id || g.name;
    if (seenGroups.has(key)) return;
    seenGroups.add(key);
    groupList.push(g);
  };
  for (const g of params.connectedGroups || []) pushGroup(g);
  for (const s of scenes) {
    for (const g of s.sharedGroups || []) pushGroup(g);
  }

  // Track `@mentions` already present in individual scene instructions (highest priority),
  // ignoring any already-appended `[ACERVO_CONTINUITY_START]...[ACERVO_CONTINUITY_END]` block.
  const cleanIndividualGuidelines = (params.individualGuidelines || "")
    .replace(/\[ACERVO_CONTINUITY_START\][\s\S]*?\[ACERVO_CONTINUITY_END\]/g, "")
    .trim();
  const seenMentions = new Set(mentionTokens(cleanIndividualGuidelines).map(t => t.toLowerCase()));

  const groupInstructionBlocks: string[] = [];
  for (const group of groupList) {
    const rawDirective = (group.instruction || "").trim() || (group.description || "").trim();
    if (!rawDirective) continue;
    const dedupedDirective = deduplicateGroupInstructionText(
      rawDirective,
      seenMentions,
      params.assetRefs || [],
      params.supersededMentions
    );
    groupInstructionBlocks.push(
      `GROUP CONTINUITY INSTRUCTION (applies to this scene's group "${group.name}"):\n"${dedupedDirective}"`
    );
  }

  const groupHeader = groupInstructionBlocks.length > 0 ? `\n\n${groupInstructionBlocks.join("\n\n")}` : "";

  const sceneList = scenes
    .map((s, i) => {
      const groupTag = Array.isArray(s.sharedGroups) && s.sharedGroups.length > 0
        ? ` [${s.sharedGroups.map(g => g.name).join(", ")}]`
        : "";
      return `- Connected Scene #${s.sceneNumber || i + 1}${groupTag}:
  Narration: "${s.text || ""}"
  Visual Description: "${s.description || ""}"
  Image Prompt: "${s.prompt || ""}"`;
    })
    .join("\n");

  return `${groupHeader}\n\nCRITICAL VISUAL CONTINUITY & NARRATIVE CONSISTENCY CONSTRAINTS (SAME GROUP CONTEXT):
This scene belongs to a group of connected scenes designed to share character designs, lighting setups, location assets, and visual styles to guarantee aesthetic continuity.
Ensure the clothing style, hair, skin features, props, facial structures, color palette, and location details are aligned with these scenes:
${sceneList}`;
}

export interface ConnectionDraftSnapshot {
  groups: ConnectionGroup[];
  scenes: Array<{ id: string; connectionGroupIds?: string[]; connectionGroupId?: string }>;
}

/** Captures a lightweight baseline snapshot when entering Grid Mode so Cancel (Esc) restores exact prior state. */
export function captureConnectionSnapshot(
  groups: ConnectionGroup[],
  scenes: Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">[]
): ConnectionDraftSnapshot {
  return {
    groups: groups.map(g => ({ ...g })),
    scenes: scenes.map(s => ({
      id: s.id,
      ...cloneConnectionGroupIds(s),
    })),
  };
}

/** Restores a baseline snapshot back onto live scenes (preserving any unrelated scene fields modified concurrently). */
export function restoreConnectionSnapshot<T extends StoryboardScene>(
  snapshot: ConnectionDraftSnapshot,
  liveScenes: T[]
): { groups: ConnectionGroup[]; scenes: T[] } {
  const byId = new Map(snapshot.scenes.map(s => [s.id, s]));
  return {
    groups: snapshot.groups.map(g => ({ ...g })),
    scenes: liveScenes.map(scene => {
      const saved = byId.get(scene.id);
      if (!saved) return scene;
      return withSceneGroupIds(scene, saved.connectionGroupIds || (saved.connectionGroupId ? [saved.connectionGroupId] : []));
    }),
  };
}

/** Returns true if any group definition or scene group assignment changed relative to the session baseline. */
export function hasConnectionDraftChanges(
  baseline: ConnectionDraftSnapshot,
  draftGroups: ConnectionGroup[],
  draftScenes: Pick<StoryboardScene, "id" | "connectionGroupId" | "connectionGroupIds">[]
): boolean {
  if (baseline.groups.length !== draftGroups.length) return true;
  for (let i = 0; i < baseline.groups.length; i++) {
    const a = baseline.groups[i];
    const b = draftGroups[i];
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.color !== b.color ||
      (a.instruction || "") !== (b.instruction || "") ||
      (a.description || "") !== (b.description || "")
    ) {
      return true;
    }
  }
  const byId = new Map(baseline.scenes.map(s => [s.id, getSceneGroupIds(s)]));
  for (const scene of draftScenes) {
    const prev = byId.get(scene.id) || [];
    const next = getSceneGroupIds(scene, draftGroups);
    if (prev.length !== next.length || prev.some((id, idx) => id !== next[idx])) {
      return true;
    }
  }
  return false;
}
