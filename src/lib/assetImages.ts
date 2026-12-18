import { getCachedImage, setCachedImage } from "./cacheStore";
import { libraryRequest } from "./useLibrary";
import { assetRefFromEntry, resolveSceneMentions } from "./sceneAssets";
import { libraryCandidates, selectReferences, type ReferenceSelectionOptions } from "./referenceSelection";
import type { LibraryImage, LocalLibraryEntry, SceneAssetRef, SceneReferenceImage } from "./libraryTypes";

export async function imageDataUrl(url: string): Promise<string> {
  if (url.startsWith("idb://")) {
    const data = await getCachedImage(url.slice(6));
    if (!data) throw new Error("Uma referência não está mais no cache. Reabra o projeto salvo para recuperá-la.");
    return data;
  }
  if (url.startsWith("data:image/")) return url;
  const response = await fetch(url);
  if (!response.ok) throw new Error("Não foi possível carregar a imagem de referência.");
  return fileDataUrl(await response.blob());
}
export function fileDataUrl(file: Blob): Promise<string> {
  if (file.size > 12 * 1024 * 1024) return Promise.reject(new Error("Use imagens de até 12 MB."));
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return Promise.reject(new Error("Use PNG, JPEG ou WebP."));
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("Falha ao ler imagem.")); reader.readAsDataURL(file); });
}
export async function cacheAssetImage(dataUrl: string) {
  const key = `asset-ref-${crypto.randomUUID()}`;
  await setCachedImage(key, dataUrl); return `idb://${key}`;
}
export async function libraryImageData(image: Pick<LibraryImage, "path">) {
  return (await libraryRequest<{ dataUrl: string }>(`/images/${encodeURIComponent(image.path.split("/").pop()!)}`)).dataUrl;
}
export async function snapshotAsset(record: LocalLibraryEntry, versionId?: string, refs: SceneAssetRef[] = []) {
  const result = assetRefFromEntry(record, versionId, refs);
  result.referenceImages = await Promise.all(libraryCandidates(record.entry, result.versionId).map(async image => ({
    ...image, url: await cacheAssetImage(await libraryImageData({ path: image.originalPath! })),
  })));
  return result;
}
// Project-only images and portable snapshots must work even without the source library.
async function compactSnapshot(url: string) {
  const data = await imageDataUrl(url);
  const img = new Image();
  img.src = data;
  await img.decode();
  const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale === 1 && data.length < 180000) return data;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return data;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const compact = canvas.toDataURL("image/webp", 0.86);
  return compact.length < data.length ? compact : data;
}
export async function deliveryData(id: string | undefined, image: SceneReferenceImage) {
  if (id && image.originalPath) {
    try {
      return (await libraryRequest<{ dataUrl: string }>(`/generation/${encodeURIComponent(id)}/${encodeURIComponent(image.originalPath.split("/").pop()!)}`)).dataUrl;
    } catch {
      if (image.url === image.originalPath) return compactSnapshot(await libraryImageData({ path: image.originalPath }));
    }
  }
  return compactSnapshot(image.url);
}
export async function requestAssetRefs(refs: SceneAssetRef[] = [], includeImages = true, entries: LocalLibraryEntry[] = [], reserved = 0, options?: ReferenceSelectionOptions): Promise<SceneAssetRef[]> {
  if (!includeImages) return refs.filter(r => r.kind !== "style").map(ref => ({
    ...ref, referenceImages: [], overrides: { ...ref.overrides, referenceImages: [] },
  }));
  const selected = selectReferences(refs, entries, reserved, options);
  // Limit simultaneous full-size decodes when a portable project has no local cache.
  const jobs = selected.flatMap(ref => [ref, ref.overrides].flatMap(group =>
    group.referenceImages.map((image, i) => async () => {
      group.referenceImages[i] = { ...image, url: await deliveryData(ref.sourceId, image) };
    })));
  for (let i = 0; i < jobs.length; i += 3) await Promise.all(jobs.slice(i, i + 3).map(run => run()));
  return selected;
}
export const prepareSceneAssets = (text: string, refs: SceneAssetRef[] = [], entries: LocalLibraryEntry[] = []) => resolveSceneMentions(text, refs, entries, snapshotAsset);
