import { useEffect, useRef, useState } from "react";
import { getCachedImage, setCachedImage, deleteCachedImage } from "./cacheStore";
import { getSceneGroupIds, resolveProjectConnectionGroups } from "./sceneConnections";

export interface DocumentLocation { id: string; root: string; fileName: string; name: string; revision: number }
export interface DocumentResult { location: DocumentLocation; data: any; updatedAt: string; warning?: string; cancelled?: boolean }
export interface RecoverySummary {
  state: any;
  baseRevision?: number;
  savedAt?: number;
  draftKey: string;
  draftProjectName: string;
  draftScenesCount: number;
  draftImagesCount: number;
  diskProjectName?: string;
  diskRevision?: number;
  diskUpdatedAt?: string;
  diskScenesCount?: number;
  diskImagesCount?: number;
}
const assetKeys = new Set(["url", "imageUrl", "generatedImageUrl", "visualInstructionImage", "scriptReferenceImage", "audioNarrationUrl", "audioUrl", "currentImageUrl", "baseImageUrl"]);

function normalizeAssetUrlForCompare(url: unknown): string {
  if (typeof url !== "string" || !url) return "";
  const clean = url.split("?")[0];
  if (clean.startsWith("asset://")) return clean.slice(8);
  const assetIdx = clean.indexOf("/assets/");
  if (assetIdx !== -1) return decodeURIComponent(clean.slice(assetIdx + 8));
  const imgMatch = /imagem_([a-f0-9]{64}\.[a-z0-9]+)$/i.exec(decodeURIComponent(url));
  if (imgMatch) return imgMatch[1].toLowerCase();
  return clean;
}

/** Computes a stable semantic signature of project state to avoid false-positive drafts on reload. */
export function snapshotContentSignature(state: any): string {
  if (!state || typeof state !== "object") return "";
  const scenes = Array.isArray(state.scenes)
    ? state.scenes.map((s: any) => ({
        id: s?.id || "",
        n: s?.sceneNumber || "",
        t: s?.text || "",
        d: s?.description || "",
        p: s?.prompt || "",
        g: s?.generationGuidelines || "",
        cg: getSceneGroupIds(s),
        ar: Array.isArray(s?.assetRefs) ? s.assetRefs.map((r: any) => ({ ...r,
          referenceImages: (r.referenceImages || []).map((image: any) => ({ ...image, url: normalizeAssetUrlForCompare(image.url) })),
          overrides: { ...r.overrides, referenceImages: (r.overrides?.referenceImages || []).map((image: any) => ({ ...image, url: normalizeAssetUrlForCompare(image.url) })) },
        })) : [],
        arm: s?.assetReferenceMode || "images",
        st: s?.startTime ?? null,
        et: s?.endTime ?? null,
        img: normalizeAssetUrlForCompare(s?.generatedImageUrl),
        ref: normalizeAssetUrlForCompare(s?.visualInstructionImage),
        vs: Array.isArray(s?.imageVersions)
          ? s.imageVersions.map((v: any) => `${v?.letter || ""}:${normalizeAssetUrlForCompare(v?.url)}:${normalizeAssetUrlForCompare(v?.baseImageUrl)}`)
          : [],
        md: s?.visualMarkerDraft
          ? {
              b: normalizeAssetUrlForCompare(s.visualMarkerDraft.baseImage?.url),
              pr: Boolean(s.visualMarkerDraft.preserveRest),
              gp: s.visualMarkerDraft.generalPrompt || "",
              gr: Array.isArray(s.visualMarkerDraft.generalReferences)
                ? s.visualMarkerDraft.generalReferences.map((r: any) => normalizeAssetUrlForCompare(r?.url))
                : [],
              c: normalizeAssetUrlForCompare(s.visualMarkerDraft.candidate?.url),
              oc: s.visualMarkerDraft.originCheckpoint
                ? normalizeAssetUrlForCompare(s.visualMarkerDraft.originCheckpoint.baseImage?.url)
                : "",
              ua: Array.isArray(s.visualMarkerDraft.unappliedAttempts)
                ? s.visualMarkerDraft.unappliedAttempts.map((u: any) => `${u?.id || ""}:${normalizeAssetUrlForCompare(u?.imageUrl)}`)
                : [],
              a: Array.isArray(s.visualMarkerDraft.annotations)
                ? s.visualMarkerDraft.annotations.map((ann: any) => ({
                    id: ann?.id || "",
                    k: ann?.kind || "",
                    i: ann?.intent || "",
                    t: ann?.text || "",
                    x: ann?.x ?? 0,
                    y: ann?.y ?? 0,
                    w: ann?.width ?? null,
                    h: ann?.height ?? null,
                    r: normalizeAssetUrlForCompare(ann?.referenceImage?.url),
                  }))
                : [],
            }
          : null,
      }))
    : [];
  return JSON.stringify({
    name: state.projectName || "",
    script: state.scriptText || "",
    date: state.diaryDate || "",
    audio: state.originalAudioPath || state.audioNarrationUrl || "",
    style: state.selectedStyle || state.stylePreference || "",
    groups: resolveProjectConnectionGroups(state.connectionGroups, state.scenes).map(g => ({
      id: g.id,
      name: g.name,
      color: g.color,
      description: g.description || "",
      instruction: g.instruction || "",
    })),
    scenes,
  });
}

function countScenesWithImages(state: any): number {
  if (!Array.isArray(state?.scenes)) return 0;
  return state.scenes.filter((s: any) => Boolean(s?.generatedImageUrl)).length;
}

export function isNetworkFetchError(err: any): boolean {
  if (!err) return false;
  if (err.isNetworkError) return true;
  const msg = String(err.message || err).toLowerCase();
  return (
    err instanceof TypeError ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("load failed") ||
    msg.includes("network request failed") ||
    msg.includes("servidor local desconectado")
  );
}

export class NetworkUnavailableError extends Error {
  public readonly isNetworkError = true;
  constructor(message = "Servidor local desconectado (http://localhost:3000). Suas alterações estão protegidas no rascunho local — reconectando automaticamente assim que o servidor voltar.") {
    super(message);
    this.name = "NetworkUnavailableError";
  }
}

export async function documentRequest(url: string, payload?: any, retryDelays: number[] = [400, 1000, 2000]) {
  let lastError: any;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      const response = await fetch(url, payload === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < retryDelays.length) {
        await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
        continue;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Falha ao salvar (HTTP ${response.status}).`);
      return data;
    } catch (err: any) {
      lastError = err;
      if (!isNetworkFetchError(err)) throw err;
      if (attempt < retryDelays.length) {
        await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
        continue;
      }
      throw new NetworkUnavailableError();
    }
  }
  throw lastError;
}

async function resolveBrowserMedia(value: any, key = ""): Promise<any> {
  if (typeof value === "string" && assetKeys.has(key)) {
    if (value.startsWith("idb://")) {
      const cached = await getCachedImage(value.slice(6));
      if (!cached) throw new Error("Uma imagem não foi encontrada no cache. Recupere a mídia antes de salvar.");
      return cached;
    }
    if (value.startsWith("blob:")) {
      const response = await fetch(value); if (!response.ok) throw new Error("Não foi possível ler uma mídia temporária.");
      const blob = await response.blob();
      return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob); });
    }
  }
  if (Array.isArray(value)) return Promise.all(value.map(item => resolveBrowserMedia(item)));
  if (value && typeof value === "object") return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await resolveBrowserMedia(v, k)])));
  return value;
}

export function useProjectPersistence(snapshot: any, enabled: boolean, legacyFolder: string) {
  const [location, setLocation] = useState<DocumentLocation | null>(null);
  const [status, setStatus] = useState("Alterações não salvas");
  const [failure, setFailure] = useState<string | null>(null);
  const [serverOffline, setServerOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const statusRef = useRef(status); statusRef.current = status;
  const serverOfflineRef = useRef(serverOffline); serverOfflineRef.current = serverOffline;
  const doc = useRef<DocumentLocation | null>(null);
  const latest = useRef(snapshot); latest.current = snapshot;
  const folder = useRef(legacyFolder); folder.current = legacyFolder;
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const tail = useRef<Promise<any>>(Promise.resolve());
  const sequence = useRef(0);
  const generation = useRef(0);
  const locked = useRef(false);
  const mounted = useRef(true);
  const migrationFolder = useRef<string | undefined>(undefined);
  const targetDirectory = useRef<string | undefined>(undefined);
  const draftTail = useRef<Promise<any>>(Promise.resolve());
  const lastCleanSignature = useRef<string | null>(null);
  const adopt = (result: DocumentResult) => {
    generation.current++; doc.current = result.location; setLocation(result.location);
    lastCleanSignature.current = snapshotContentSignature(result.data);
    setFailure(null); setServerOffline(false); setStatus(`Salvo às ${new Date(result.updatedAt).toLocaleTimeString()}`);
  };
  const draft = (state: any, baseRevision?: number) => {
    const key = `draft_document_${doc.current?.id || "unsaved"}`;
    const data = JSON.stringify({ state, baseRevision: baseRevision ?? doc.current?.revision ?? 0, savedAt: Date.now() });
    draftTail.current = draftTail.current.catch(() => {}).then(() => setCachedImage(key, data));
    return draftTail.current;
  };
  const save = (): Promise<DocumentResult> => {
    clearTimeout(timer.current);
    const state = latest.current; const version = sequence.current; const epoch = generation.current;
    const run = async () => {
      if (epoch !== generation.current) throw new Error("O documento ativo mudou. Salve novamente.");
      setStatus("Salvando…");
      try {
        await draft(state);
        const resolved = await resolveBrowserMedia(state);
        const current = doc.current;
        const result: DocumentResult = current
          ? await documentRequest(`/api/project-documents/${current.id}/save`, { state: resolved, baseRevision: current.revision, operationId: crypto.randomUUID() })
          : await documentRequest("/api/project-documents/create", { state: resolved, legacyFolder: migrationFolder.current ?? folder.current, targetDirectory: targetDirectory.current });
        if (epoch !== generation.current) return result;
        doc.current = result.location;
        const wasOffline = serverOfflineRef.current;
        if (mounted.current) { setLocation(result.location); setFailure(null); setServerOffline(false); }
        if (wasOffline && typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("diariomaker-server-reconnected"));
        }
        if (version === sequence.current) {
          lastCleanSignature.current = snapshotContentSignature(state);
          await draftTail.current;
          await deleteCachedImage(`draft_document_${current?.id || "unsaved"}`);
          if (result.location?.id && result.location.id !== current?.id) {
            await deleteCachedImage(`draft_document_${result.location.id}`);
          }
          if (mounted.current) setStatus(`Salvo às ${new Date(result.updatedAt).toLocaleTimeString()}`);
        } else {
          await draft(latest.current, result.location.revision);
          if (mounted.current) setStatus("Alterações não salvas");
        }
        return result;
      } catch (err: any) {
        const offline = isNetworkFetchError(err);
        if (mounted.current) {
          setServerOffline(offline);
          setFailure(err.message);
          setStatus(offline ? "Servidor desconectado — reconectando…" : "Falha ao salvar — alterações preservadas");
        }
        throw err;
      }
    };
    const result = tail.current.catch(() => {}).then(run); tail.current = result;
    return result;
  };
  const saveRef = useRef(save); saveRef.current = save;
  useEffect(() => {
    if (!enabled || locked.current) return;
    const currentSig = snapshotContentSignature(snapshot);
    // Avoid creating redundant drafts/revisions right after adopting or loading a clean project from disk
    if (lastCleanSignature.current !== null && currentSig === lastCleanSignature.current) {
      return;
    }
    sequence.current++; setStatus("Alterações não salvas");
    void draft(snapshot).catch(() => {});
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void saveRef.current().catch(() => {}); }, 1000);
    return () => clearTimeout(timer.current);
  }, [snapshot, enabled]);
  useEffect(() => {
    if (!serverOffline) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (res.ok && active && mounted.current) {
          setServerOffline(false);
          window.dispatchEvent(new CustomEvent("diariomaker-server-reconnected"));
          void saveRef.current().catch(() => {});
        }
      } catch {}
    };
    const id = setInterval(() => { void poll(); }, 3000);
    return () => { active = false; clearInterval(id); };
  }, [serverOffline]);
  useEffect(() => {
    mounted.current = true;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!statusRef.current.startsWith("Salvo às")) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => { mounted.current = false; clearTimeout(timer.current); window.removeEventListener("beforeunload", beforeUnload); };
  }, []);
  const exclusive = async <T,>(work: (result: DocumentResult) => Promise<T>): Promise<T> => {
    if (locked.current) throw new Error("Aguarde a operação atual.");
    locked.current = true; setBusy(true);
    try { const result = await save(); return await work(result); }
    finally { locked.current = false; setBusy(false); }
  };
  return {
    location, status, failure, serverOffline, busy, adopt, save,
    currentLocation: () => doc.current,
    async saveAs(name: string) {
      // Save As can preserve a conflicted local version without overwriting the original.
      if (locked.current) throw new Error("Aguarde a operação atual.");
      locked.current = true; setBusy(true); clearTimeout(timer.current);
      try {
        await tail.current.catch(() => {});
        if (!doc.current) await save();
        const result = await documentRequest(`/api/project-documents/${doc.current!.id}/save-as`, { name, state: await resolveBrowserMedia(latest.current) });
        adopt(result); return result as DocumentResult;
      } finally { locked.current = false; setBusy(false); }
    },
    transfer(mode: "move" | "copy") {
      return exclusive(async saved => {
        const destination = await documentRequest("/api/project-documents/choose-folder", {});
        if (destination.cancelled) return null;
        setStatus(mode === "move" ? "Movendo e verificando arquivos…" : "Copiando e verificando arquivos…");
        const result = await documentRequest(`/api/project-documents/${saved.location.id}/transfer`, { token: destination.token, mode });
        if (mode === "move") adopt(result);
        else setStatus(`Salvo às ${new Date(saved.updatedAt).toLocaleTimeString()}`);
        return result as DocumentResult;
      }).catch(err => { setFailure(err.message); setStatus("Transferência não concluída — confira a origem"); throw err; });
    },
    reveal() {
      if (doc.current) {
        return documentRequest(`/api/project-documents/${doc.current.id}/reveal`, {});
      }
      return exclusive(async saved => { await documentRequest(`/api/project-documents/${saved.location.id}/reveal`, {}); });
    },
    async open() {
      if (locked.current) throw new Error("Aguarde a operação atual.");
      locked.current = true; setBusy(true); clearTimeout(timer.current);
      try {
      if (enabled) await save();
      const result = await documentRequest("/api/project-documents/open", {});
      if (result.cancelled) return null;
      adopt(result); return result as DocumentResult;
      } finally { locked.current = false; setBusy(false); }
    },
    async startNew(newLocation?: DocumentLocation, newDoc?: DocumentResult, newFolder?: string, newTargetDirectory?: string) {
      if (enabled) await save();
      clearTimeout(timer.current); generation.current++; doc.current = null; setLocation(null);
      lastCleanSignature.current = null;
      migrationFolder.current = newFolder || "";
      targetDirectory.current = newTargetDirectory || "";
      setStatus("Alterações não salvas"); setFailure(null); setServerOffline(false);
    },
    async recoverDraft(state: any, draftKey?: string) {
      clearTimeout(timer.current);
      const original = doc.current?.id || "unsaved";
      const name = `${(doc.current?.name || state.projectName || "Projeto").slice(0, 65)} - recuperado ${Date.now()}`;
      const resolved = await resolveBrowserMedia(state);
      const result = doc.current
        ? await documentRequest(`/api/project-documents/${doc.current.id}/save-as`, { name, state: resolved })
        : await documentRequest("/api/project-documents/create", { state: { ...resolved, projectName: name } });
      await deleteCachedImage(draftKey || `draft_document_${original}`);
      adopt(result); return result as DocumentResult;
    },
    async discardDraft(draftKey?: string) { await deleteCachedImage(draftKey || `draft_document_${doc.current?.id || "unsaved"}`); },
    async recovery(id: string, diskDoc?: DocumentResult | null): Promise<RecoverySummary | null> {
      const diskSig = diskDoc?.data ? snapshotContentSignature(diskDoc.data) : null;
      const diskName = diskDoc?.location?.name || diskDoc?.data?.projectName || "";
      const keysToCheck = id === "unsaved"
        ? ["draft_document_unsaved"]
        : [`draft_document_${id}`, "draft_document_unsaved"];

      for (const draftKey of keysToCheck) {
        const raw = await getCachedImage(draftKey);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          const draftState = parsed?.state;
          if (!draftState || !Array.isArray(draftState.scenes) || draftState.scenes.length === 0) {
            await deleteCachedImage(draftKey);
            continue;
          }

          // Ignore unrelated old "unsaved" drafts when opening a different saved project
          const draftName = String(draftState.projectName || "").trim();
          if (draftKey === "draft_document_unsaved" && id !== "unsaved" && diskName && draftName && draftName !== diskName) {
            continue;
          }

          // Silently clean up redundant drafts that are identical to what is already saved on disk
          if (diskSig !== null && snapshotContentSignature(draftState) === diskSig) {
            await deleteCachedImage(draftKey);
            continue;
          }

          // Silently clean up stale drafts from an older revision when disk already has equal or newer state
          if (
            diskDoc?.location &&
            typeof parsed.baseRevision === "number" &&
            parsed.baseRevision < diskDoc.location.revision &&
            countScenesWithImages(draftState) <= countScenesWithImages(diskDoc.data) &&
            draftState.scenes.length <= (diskDoc.data?.scenes?.length || 0)
          ) {
            const diskTime = diskDoc.updatedAt ? Date.parse(diskDoc.updatedAt) : 0;
            if (diskTime && parsed.savedAt && parsed.savedAt <= diskTime) {
              await deleteCachedImage(draftKey);
              continue;
            }
          }

          return {
            ...parsed,
            draftKey,
            draftProjectName: draftName || diskName || "Projeto sem nome",
            draftScenesCount: draftState.scenes.length,
            draftImagesCount: countScenesWithImages(draftState),
            diskProjectName: diskName || undefined,
            diskRevision: diskDoc?.location?.revision,
            diskUpdatedAt: diskDoc?.updatedAt,
            diskScenesCount: Array.isArray(diskDoc?.data?.scenes) ? diskDoc!.data.scenes.length : undefined,
            diskImagesCount: diskDoc?.data ? countScenesWithImages(diskDoc.data) : undefined,
          };
        } catch {
          await deleteCachedImage(draftKey);
        }
      }
      return null;
    },
  };
}
