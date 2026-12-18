import type { ArtisticStyle, VisualReferenceImage } from "../types";

export type AssetImagePurpose = "identity" | "costume" | "environment" | "style" | "sheet" | "general";
export interface LibraryImage { id: string; name: string; path: string; purpose: AssetImagePurpose; }
export interface SceneReferenceImage extends VisualReferenceImage {
  purpose?: AssetImagePurpose;
  originalPath?: string;
  origin?: "base" | "version";
}
export interface SceneAssetRef {
  id: string;
  mention: string;
  kind: LibraryKind;
  name: string;
  description: string;
  versionId?: string;
  versionName?: string;
  versionDescription?: string;
  sourceId?: string;
  sourceRevision?: string;
  referenceImages: SceneReferenceImage[];
  overrides: { instructions: string; referenceImages: SceneReferenceImage[] };
}

export type LibraryKind = "style" | "character" | "object" | "location";
export const LIBRARY_LABELS: Record<LibraryKind, string> = {
  style: "Estilos", character: "Personagens", object: "Objetos", location: "Cenários",
};
export interface LibraryVersion {
  id: string;
  name: string;
  description: string;
  keywords: string[];
  referenceImages?: LibraryImage[];
}
export interface LibraryEntry {
  id: string;
  kind: LibraryKind;
  name: string;
  description: string;
  keywords: string[];
  versions: LibraryVersion[];
  referenceImages?: LibraryImage[];
  defaultVersionId?: string;
}
export interface LibraryRevision {
  schemaVersion: 1 | 2;
  id: string;
  parentIds: string[];
  entry: LibraryEntry;
  author: string;
  createdAt: string;
}
export interface LocalLibraryEntry {
  entry: LibraryEntry;
  localRevision: string;
  base?: LibraryRevision;
}
export interface LibraryState {
  schemaVersion: 1 | 2;
  initialized: boolean;
  globalRoot: string;
  author: string;
  entries: LocalLibraryEntry[];
}
export interface LibraryChange {
  id: string;
  local?: LibraryEntry;
  global: LibraryRevision[];
  localChanged: boolean;
  globalChanged: boolean;
  blocked?: string;
}
export interface LibraryPreview {
  token: string;
  direction: "pull" | "push";
  changes: LibraryChange[];
  checkedAt: string;
}
export interface LibrarySettingsDraft {
  kind: LibraryKind;
  entry: LibraryEntry | null;
  localRevision: string | null;
  globalRoot: string;
  author: string;
  settingsDirty: boolean;
}
export function styleToLibraryEntry(style: ArtisticStyle): LibraryEntry {
  return { id: style.id, kind: "style", name: style.name, description: style.prompt,
    keywords: (style.autoDetectKeywords || "").split(",").map(v => v.trim()).filter(Boolean), versions: [] };
}
export function libraryStyles(state: LibraryState): ArtisticStyle[] {
  return state.entries.filter(v => v.entry.kind === "style").map(({ entry }) => ({
    id: entry.id, name: entry.name, prompt: entry.description, autoDetectKeywords: entry.keywords.join(", "),
  }));
}
export function sameLibraryEntry(a?: LibraryEntry, b?: LibraryEntry): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
