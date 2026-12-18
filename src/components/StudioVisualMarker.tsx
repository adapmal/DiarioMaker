import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Crosshair,
  Download,
  Edit3,
  FolderOpen,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  Paperclip,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Send,
  Shield,
  Square,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  ImageVersion,
  StudioChatMessage,
  VisualAnnotation,
  VisualAnnotationIntent,
  VisualMarkerDraft,
  VisualReferenceImage,
  VisualStudioAttempt,
} from "../types";
import { getCachedImage } from "../lib/cacheStore";
import { isSameImage } from "../lib/imageUtils";
import { changeStudioBackground, collectStudioVersions, studioVersionOrigin } from "../lib/studioVersions";
import { resizeAndCompressImage } from "../utils";
import { formatModelDisplayLabel } from "../lib/modelLabel";
import {
  MarkerHistoryState,
  buildVisualDirectionPrompt,
  clamp01,
  clientPointToNormalized,
  cloneAnnotations,
  cloneReferenceImages,
  createCleanMarkerDraft,
  createMarkerHistory,
  detectAnnotationConflicts,
  detectStudioContradictions,
  dismissStudioDraftWithoutApproval,
  formatAnnotationCoords,
  getIncompleteChangeAnnotations,
  isDragExceedingThreshold,
  isEditableTextElement,
  isMarkerImageModelSupported,
  normalizeAreaFromDrag,
  pushMarkerHistory,
  recoverUnappliedAttempt,
  redoMarkerHistory,
  renderAnnotatedImageToDataUrl,
  shouldTriggerStudioGenerateShortcut,
  undoMarkerHistory,
} from "../lib/visualAnnotations";
import BeforeAfterSlider from "./BeforeAfterSlider";

export interface UnifiedStudioGeneratePayload {
  baseImageUrl?: string;
  annotatedMapDataUrl?: string;
  prompt: string;
  generalPrompt: string;
  generalReferences: VisualReferenceImage[];
  model: string;
  promptModel: string; // "direct" or enabled LLM prompt model id
  annotations: VisualAnnotation[];
  preserveRest: boolean;
}

interface StudioVisualMarkerProps {
  sceneId: string;
  activeSceneImageUrl?: string;
  imageVersions?: ImageVersion[];
  sceneText?: string;
  sceneDescription?: string;
  scenePrompt?: string;
  draft?: VisualMarkerDraft;
  chatHistory: StudioChatMessage[];
  isGenerating: boolean;
  generationError?: string;
  selectedImageModel: string;
  enabledImageModels: string[];
  selectedPromptModel: string;
  enabledPromptModels: string[];
  openAiKey?: string;
  openAiModel?: string;
  openAiDalleModel?: string;
  onSelectImageModel: (model: string) => void;
  onSelectPromptModel: (model: string) => void;
  onChangeDraft: (nextDraft: VisualMarkerDraft) => void;
  onGenerateCorrection: (payload: UnifiedStudioGeneratePayload) => Promise<void> | void;
  onApplyCandidateToScene: (explicitAttempt?: VisualStudioAttempt, latestDraft?: VisualMarkerDraft) => void;
  onApplyHistoryImageToScene?: (msg: StudioChatMessage) => void;
  onContinueEditingCandidate: () => void;
  onDismissWithoutApproval?: (latestDraft: VisualMarkerDraft) => void;
  onZoomImage?: (url: string) => void;
  flushRef?: React.MutableRefObject<(() => VisualMarkerDraft | undefined) | null>;
}

type PasteTarget = { kind: "general" } | { kind: "marker"; markerId: string } | null;

type DragSession =
  | {
      mode: "draw-area";
      startNormX: number;
      startNormY: number;
      startClientX: number;
      startClientY: number;
      didMove: boolean;
    }
  | {
      mode: "move-point";
      id: string;
      startClientX: number;
      startClientY: number;
      didMove: boolean;
      currentX: number;
      currentY: number;
    }
  | {
      mode: "move-area";
      id: string;
      offsetX: number;
      offsetY: number;
      startClientX: number;
      startClientY: number;
      didMove: boolean;
      currentX: number;
      currentY: number;
    };

type SpacePanSession = {
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
  didMove: boolean;
};

function useResolvedImage(url?: string): string | null {
  const [resolved, setResolved] = useState<string | null>(url && url.startsWith("idb://") ? null : url || null);
  useEffect(() => {
    let mounted = true;
    if (url && url.startsWith("idb://")) {
      getCachedImage(url.slice(6)).then((real) => {
        if (mounted) setResolved(real);
      });
    } else {
      setResolved(url || null);
    }
    return () => {
      mounted = false;
    };
  }, [url]);
  return resolved;
}

const ReferenceThumbnail = React.memo(function ReferenceThumbnail({
  url,
  alt,
  className,
}: {
  url: string;
  alt: string;
  className?: string;
}) {
  const resolved = useResolvedImage(url);
  if (!resolved) {
    return (
      <div className={`bg-zinc-900 flex items-center justify-center text-zinc-600 ${className || ""}`}>
        <ImageIcon size={12} />
      </div>
    );
  }
  return <img src={resolved} alt={alt} className={className} loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} />;
});

function buildInitialDraft(draft: VisualMarkerDraft | undefined, activeSceneImageUrl: string | undefined): VisualMarkerDraft {
  if (draft) {
    return {
      ...draft,
      annotations: cloneAnnotations(draft.annotations || []),
      generalPrompt: draft.generalPrompt ?? "",
      generalReferences: cloneReferenceImages(draft.generalReferences),
      unappliedAttempts: (draft.unappliedAttempts || []).map((a) => ({ ...a })),
    };
  }
  return createCleanMarkerDraft(activeSceneImageUrl || "", true);
}

const PARENT_SYNC_DEBOUNCE_MS = 380;
const TEXT_UNDO_DEBOUNCE_MS = 700;

export default function StudioVisualMarker({
  sceneId,
  activeSceneImageUrl,
  imageVersions = [],
  scenePrompt,
  draft,
  chatHistory,
  isGenerating,
  generationError,
  selectedImageModel,
  enabledImageModels,
  selectedPromptModel,
  enabledPromptModels,
  openAiKey,
  openAiModel,
  openAiDalleModel,
  onSelectImageModel,
  onSelectPromptModel,
  onChangeDraft,
  onGenerateCorrection,
  onApplyCandidateToScene,
  onApplyHistoryImageToScene,
  onContinueEditingCandidate,
  onDismissWithoutApproval,
  onZoomImage,
  flushRef,
}: StudioVisualMarkerProps) {
  // Local immediate state prevents typing lag and drag save storms (synced to parent via debounce or explicit flush)
  const [localDraft, setLocalDraft] = useState<VisualMarkerDraft>(() =>
    buildInitialDraft(changeStudioBackground(draft, activeSceneImageUrl || ""), activeSceneImageUrl)
  );
  const localDraftRef = useRef<VisualMarkerDraft>(localDraft);
  const isDirtyRef = useRef(false);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSyncedUpdatedAtRef = useRef<string>(draft?.updatedAt || "");
  const onChangeDraftRef = useRef(onChangeDraft);
  onChangeDraftRef.current = onChangeDraft;

  // Local undo/redo action stack strictly for visual annotation operations
  const [markerHistory, setMarkerHistory] = useState<MarkerHistoryState>(() =>
    createMarkerHistory(localDraft.annotations)
  );
  const markerHistoryRef = useRef<MarkerHistoryState>(markerHistory);
  markerHistoryRef.current = markerHistory;

  const [tool, setTool] = useState<"point" | "area">("point");
  const [defaultIntent, setDefaultIntent] = useState<VisualAnnotationIntent>("change");
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [subView, setSubView] = useState<"marker" | "compare">("marker");
  const [showVersions, setShowVersions] = useState(true);
  const [rightPanelTab, setRightPanelTab] = useState<"markers" | "history">("markers");
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [dismissedMismatchForBase, setDismissedMismatchForBase] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [stageBoxPx, setStageBoxPx] = useState<{ width: number; height: number; fitWidth: number } | null>(null);
  const [dragAreaPreview, setDragAreaPreview] = useState<{ x: number; y: number; width: number; height: number } | null>(
    null
  );
  const [dragMoveOverride, setDragMoveOverride] = useState<{ id: string; x: number; y: number } | null>(null);

  // Selected square for Ctrl+V image pasting (never intercepts text paste while typing in inputs!)
  const [pasteTarget, setPasteTarget] = useState<PasteTarget>(null);
  const pasteTargetRef = useRef<PasteTarget>(null);
  pasteTargetRef.current = pasteTarget;

  // Popovers for compact squares: General References gallery & Unapplied Attempts list
  const [showGeneralRefsPopover, setShowGeneralRefsPopover] = useState(false);
  const [showUnappliedPopover, setShowUnappliedPopover] = useState(false);

  // Space + drag pan state for zoomed marker stage
  const [isSpaceHeld, setIsSpaceHeld] = useState(false);
  const [isSpaceDragging, setIsSpaceDragging] = useState(false);
  const isSpaceHeldRef = useRef(false);
  const spacePanRef = useRef<SpacePanSession | null>(null);
  const pendingZoomScrollAnchorRef = useRef<{ ratioX: number; ratioY: number } | null>(null);

  // Immediate synchronous re-entrancy lock so rapid clicks / Ctrl+Enter repeat never duplicate dispatches
  const isPreparingRef = useRef(false);
  const [isPreparing, setIsPreparing] = useState(false);

  // Drag-and-drop highlight states
  const [isDraggingGeneralRef, setIsDraggingGeneralRef] = useState(false);
  const [dragOverMarkerId, setDragOverMarkerId] = useState<string | null>(null);

  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const suppressNextStageClickRef = useRef(false);
  const commentRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const generalRefInputRef = useRef<HTMLInputElement>(null);
  const markerRefInputsRef = useRef<Record<string, HTMLInputElement | null>>({});

  const baseUrl = localDraft.baseImage?.url || activeSceneImageUrl || "";
  const resolvedBaseUrl = useResolvedImage(baseUrl);
  const candidate = localDraft.candidate;
  const unappliedAttempts = localDraft.unappliedAttempts || [];
  const candidateIdentity = candidate ? candidate.id || `${candidate.url}::${candidate.timestamp}` : null;
  const prevCandidateIdentityRef = useRef<string | null>(candidateIdentity);
  const studioVersions = useMemo(() => collectStudioVersions({ id: sceneId, generatedImageUrl: activeSceneImageUrl, imageVersions, chatHistory, visualMarkerDraft: localDraft }), [sceneId, activeSceneImageUrl, imageVersions, chatHistory, localDraft]);

  // Helper: immediately flush any unsaved local text edits to parent App state and return latest draft
  const flushPendingDraft = (): VisualMarkerDraft => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (textUndoTimerRef.current) {
      clearTimeout(textUndoTimerRef.current);
      textUndoTimerRef.current = null;
      setMarkerHistory((h) => pushMarkerHistory(h, localDraftRef.current.annotations));
    }
    if (!isDirtyRef.current) return localDraftRef.current;
    isDirtyRef.current = false;
    const stamped: VisualMarkerDraft = {
      ...localDraftRef.current,
      updatedAt: new Date().toISOString(),
    };
    localDraftRef.current = stamped;
    lastSyncedUpdatedAtRef.current = stamped.updatedAt;
    onChangeDraftRef.current(stamped);
    return stamped;
  };

  // Expose synchronous flush to parent modal (Fechar × / Escape)
  useEffect(() => {
    if (flushRef) {
      flushRef.current = flushPendingDraft;
      return () => {
        if (flushRef.current === flushPendingDraft) {
          flushRef.current = null;
        }
      };
    }
  }, [flushRef]);

  // Flush pending local edits before switching scene or unmounting Estúdio AI
  useEffect(() => {
    return () => {
      flushPendingDraft();
    };
  }, [sceneId]);

  // Re-initialize cleanly when sceneId changes
  useEffect(() => {
    const initial = buildInitialDraft(changeStudioBackground(draft, activeSceneImageUrl || ""), activeSceneImageUrl);
    localDraftRef.current = initial;
    isDirtyRef.current = false;
    lastSyncedUpdatedAtRef.current = draft?.updatedAt || "";
    setLocalDraft(initial);
    setMarkerHistory(createMarkerHistory(initial.annotations));
    setDismissedMismatchForBase(null);
    setZoom(1);
    setActiveAnnotationId(null);
    setDragMoveOverride(null);
    setDragAreaPreview(null);
    setPasteTarget(null);
    setShowGeneralRefsPopover(false);
    setShowUnappliedPopover(false);
    setSubView(initial.candidate?.url ? "compare" : "marker");
  }, [sceneId]);

  // Sync external draft updates (e.g. background candidate arrives, Continue Editing clicked, or active scene image added)
  useEffect(() => {
    if (!draft) {
      if (activeSceneImageUrl && !localDraftRef.current.baseImage?.url) {
        const next: VisualMarkerDraft = {
          ...localDraftRef.current,
          baseImage: { url: activeSceneImageUrl },
        };
        localDraftRef.current = next;
        setLocalDraft(next);
      }
      return;
    }
    if (draft.updatedAt && draft.updatedAt === lastSyncedUpdatedAtRef.current) {
      return;
    }

    lastSyncedUpdatedAtRef.current = draft.updatedAt || "";
    if (isDirtyRef.current) {
      // User is mid-typing while a background candidate arrived: merge candidate & attempts without clobbering local text!
      const merged: VisualMarkerDraft = {
        ...localDraftRef.current,
        candidate: draft.candidate,
        unappliedAttempts: draft.unappliedAttempts || localDraftRef.current.unappliedAttempts,
        ...(draft.baseImage?.url && !localDraftRef.current.baseImage?.url ? { baseImage: draft.baseImage } : {}),
      };
      localDraftRef.current = merged;
      setLocalDraft(merged);
    } else {
      const next = buildInitialDraft(draft, activeSceneImageUrl);
      localDraftRef.current = next;
      setLocalDraft(next);
      setMarkerHistory(createMarkerHistory(next.annotations));
    }
  }, [
    draft?.updatedAt,
    draft?.candidate?.url,
    draft?.candidate?.id,
    draft?.baseImage?.url,
    draft?.unappliedAttempts?.length,
    activeSceneImageUrl,
  ]);

  // Automatically open Before/After comparator whenever a genuinely NEW candidate arrives
  useEffect(() => {
    if (candidateIdentity && candidateIdentity !== prevCandidateIdentityRef.current) {
      setSubView("compare");
    } else if (!candidateIdentity && subView === "compare") {
      setSubView("marker");
    }
    prevCandidateIdentityRef.current = candidateIdentity;
  }, [candidateIdentity]);

  // Compute exact unshrunk stage width & height so zoom genuinely enlarges the image beyond the viewport
  const recomputeStageSize = () => {
    const vp = viewportRef.current;
    if (!vp || !naturalSize?.width || !naturalSize?.height) return;
    const availW = Math.max(160, vp.clientWidth - 24);
    const availH = Math.max(120, vp.clientHeight - 24);
    const fitScale = Math.min(availW / naturalSize.width, availH / naturalSize.height);
    const fitWidth = Math.max(80, Math.round(naturalSize.width * fitScale));
    const width = Math.max(80, Math.round(naturalSize.width * fitScale * zoom));
    const height = Math.max(60, Math.round(naturalSize.height * fitScale * zoom));
    setStageBoxPx({ width, height, fitWidth });
  };

  useEffect(() => {
    recomputeStageSize();
    const vp = viewportRef.current;
    if (!vp || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(() => recomputeStageSize());
    obs.observe(vp);
    return () => obs.disconnect();
  }, [naturalSize, zoom, subView]);

  // Keep viewport centered on the same spot when changing marker zoom
  useLayoutEffect(() => {
    const anchor = pendingZoomScrollAnchorRef.current;
    const vp = viewportRef.current;
    if (!anchor || !vp) return;
    pendingZoomScrollAnchorRef.current = null;
    const nextScrollLeft = Math.max(0, anchor.ratioX * vp.scrollWidth - vp.clientWidth / 2);
    const nextScrollTop = Math.max(0, anchor.ratioY * vp.scrollHeight - vp.clientHeight / 2);
    vp.scrollLeft = nextScrollLeft;
    vp.scrollTop = nextScrollTop;
  }, [stageBoxPx?.width, stageBoxPx?.height]);

  const applyMarkerZoom = (updater: number | ((prev: number) => number)) => {
    const vp = viewportRef.current;
    if (vp && vp.scrollWidth > 0 && vp.scrollHeight > 0) {
      pendingZoomScrollAnchorRef.current = {
        ratioX: (vp.scrollLeft + vp.clientWidth / 2) / vp.scrollWidth,
        ratioY: (vp.scrollTop + vp.clientHeight / 2) / vp.scrollHeight,
      };
    }
    setZoom((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      return Math.max(0.5, Math.min(5, Number(next.toFixed(3))));
    });
  };

  const handleMarkerNatural100Zoom = () => {
    if (!naturalSize?.width || !stageBoxPx?.fitWidth) {
      applyMarkerZoom(1.5);
      return;
    }
    const ratio = naturalSize.width / stageBoxPx.fitWidth;
    applyMarkerZoom(Math.max(1, ratio));
  };

  // Spacebar listener for Space + drag pan on the marker canvas (strictly ignored inside text inputs!)
  useEffect(() => {
    if (subView !== "marker") {
      isSpaceHeldRef.current = false;
      setIsSpaceHeld(false);
      setIsSpaceDragging(false);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (isEditableTextElement(document.activeElement) || isEditableTextElement(e.target)) return;
      e.preventDefault();
      if (!isSpaceHeldRef.current) {
        isSpaceHeldRef.current = true;
        setIsSpaceHeld(true);
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (isSpaceHeldRef.current) {
        isSpaceHeldRef.current = false;
        setIsSpaceHeld(false);
      }
    };
    const handleBlur = () => {
      isSpaceHeldRef.current = false;
      spacePanRef.current = null;
      setIsSpaceHeld(false);
      setIsSpaceDragging(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, [subView]);

  const scheduleDebouncedParentSync = () => {
    isDirtyRef.current = true;
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      if (!isDirtyRef.current) return;
      isDirtyRef.current = false;
      const stamped: VisualMarkerDraft = {
        ...localDraftRef.current,
        updatedAt: new Date().toISOString(),
      };
      localDraftRef.current = stamped;
      lastSyncedUpdatedAtRef.current = stamped.updatedAt;
      onChangeDraftRef.current(stamped);
    }, PARENT_SYNC_DEBOUNCE_MS);
  };

  // Immediate local text update (zero lag!) + debounced parent sync
  const updateLocalDraftDebounced = (
    updater: (cur: VisualMarkerDraft) => VisualMarkerDraft,
    recordMarkerTextUndo = false
  ) => {
    const next = updater(localDraftRef.current);
    localDraftRef.current = next;
    setLocalDraft(next);
    scheduleDebouncedParentSync();
    if (recordMarkerTextUndo) {
      if (textUndoTimerRef.current) clearTimeout(textUndoTimerRef.current);
      textUndoTimerRef.current = setTimeout(() => {
        textUndoTimerRef.current = null;
        setMarkerHistory((h) => pushMarkerHistory(h, localDraftRef.current.annotations));
      }, TEXT_UNDO_DEBOUNCE_MS);
    }
  };

  // Immediate structural commit (adds to local undo stack when annotations change, syncs to parent once)
  const commitStructuralDraft = (
    updater: (cur: VisualMarkerDraft) => VisualMarkerDraft,
    options: { pushAnnotationUndo?: boolean; resetAnnotationUndo?: boolean } = {}
  ) => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (textUndoTimerRef.current) {
      clearTimeout(textUndoTimerRef.current);
      textUndoTimerRef.current = null;
    }
    isDirtyRef.current = false;
    const updated = updater(localDraftRef.current);
    const stamped: VisualMarkerDraft = {
      ...updated,
      updatedAt: new Date().toISOString(),
    };
    localDraftRef.current = stamped;
    lastSyncedUpdatedAtRef.current = stamped.updatedAt;
    setLocalDraft(stamped);
    if (options.resetAnnotationUndo) {
      setMarkerHistory(createMarkerHistory(stamped.annotations));
    } else if (options.pushAnnotationUndo) {
      setMarkerHistory((h) => pushMarkerHistory(h, stamped.annotations));
    }
    onChangeDraftRef.current(stamped);
  };

  // File helpers for General References (multiple) and Per-Marker Reference (single, replaces previous)
  const addGeneralReferenceFiles = async (files: FileList | File[]) => {
    const imageFiles = Array.from(files).filter((f) => f && f.type.startsWith("image/"));
    if (!imageFiles.length) return;
    const added: VisualReferenceImage[] = [];
    for (const file of imageFiles) {
      try {
        const compressed = await resizeAndCompressImage(file, 960, 0.82);
        added.push({
          id: `gref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          url: compressed,
          name: file.name || "imagem-colada.png",
        });
      } catch (err) {
        console.error("Erro ao processar referência geral:", err);
      }
    }
    if (added.length > 0) {
      commitStructuralDraft((cur) => ({
        ...cur,
        generalReferences: [...(cur.generalReferences || []), ...added],
      }));
      setStatusMessage(`${added.length} referência(s) geral(is) adicionada(s).`);
    }
  };

  const removeGeneralReference = (refId: string) => {
    commitStructuralDraft((cur) => ({
      ...cur,
      generalReferences: (cur.generalReferences || []).filter((r) => r.id !== refId),
    }));
  };

  const setMarkerReferenceFile = async (annId: string, file: File | undefined) => {
    if (!file || !file.type.startsWith("image/")) return;
    try {
      const compressed = await resizeAndCompressImage(file, 880, 0.82);
      const refObj: VisualReferenceImage = {
        id: `mref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        url: compressed,
        name: file.name || "imagem-colada.png",
      };
      commitStructuralDraft(
        (cur) => ({
          ...cur,
          annotations: cur.annotations.map((a) => (a.id === annId ? { ...a, referenceImage: refObj } : a)),
        }),
        { pushAnnotationUndo: true }
      );
      setStatusMessage("Referência exclusiva da marcação atualizada.");
    } catch (err) {
      console.error("Erro ao processar referência da marcação:", err);
    }
  };

  const removeMarkerReference = (annId: string) => {
    commitStructuralDraft(
      (cur) => ({
        ...cur,
        annotations: cur.annotations.map((a) => {
          if (a.id !== annId) return a;
          const copy = { ...a };
          delete copy.referenceImage;
          return copy;
        }),
      }),
      { pushAnnotationUndo: true }
    );
  };

  // Global Ctrl+V paste handler for selected reference square (never intercepts text paste in inputs/textareas!)
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (isEditableTextElement(document.activeElement) || isEditableTextElement(e.target)) {
        return;
      }
      const target = pasteTargetRef.current;
      if (!target) return;

      const files: File[] = [];
      const items = e.clipboardData?.items;
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.kind === "file" && item.type.startsWith("image/")) {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }
      if (files.length === 0 && e.clipboardData?.files?.length) {
        for (let i = 0; i < e.clipboardData.files.length; i++) {
          const f = e.clipboardData.files[i];
          if (f && f.type.startsWith("image/")) files.push(f);
        }
      }
      if (files.length === 0) return;

      e.preventDefault();
      e.stopPropagation();

      if (target.kind === "general") {
        void addGeneralReferenceFiles(files);
      } else if (target.kind === "marker") {
        void setMarkerReferenceFile(target.markerId, files[0]);
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, []);

  const annotations = localDraft.annotations || [];
  const preserveRest = localDraft.preserveRest ?? true;
  const generalPrompt = localDraft.generalPrompt ?? "";
  const generalReferences = localDraft.generalReferences || [];

  const conflicts = useMemo(() => detectAnnotationConflicts(annotations), [annotations]);
  const contradictions = useMemo(
    () => detectStudioContradictions(annotations, { generalPrompt, preserveRest }),
    [annotations, generalPrompt, preserveRest]
  );
  const incompleteChanges = useMemo(() => getIncompleteChangeAnnotations(annotations), [annotations]);

  const hasAnyReferenceOrBase = Boolean(
    baseUrl || generalReferences.length > 0 || annotations.some((a) => Boolean(a.referenceImage?.url))
  );
  const modelSupport = useMemo(
    () =>
      hasAnyReferenceOrBase
        ? isMarkerImageModelSupported(selectedImageModel, openAiDalleModel)
        : { supported: true },
    [selectedImageModel, openAiDalleModel, hasAnyReferenceOrBase]
  );
  const generatedPrompt = useMemo(
    () =>
      buildVisualDirectionPrompt(annotations, {
        preserveRest,
        scenePrompt,
        generalPrompt,
        generalReferences,
        hasBaseImage: Boolean(baseUrl),
      }),
    [annotations, preserveRest, scenePrompt, generalPrompt, generalReferences, baseUrl]
  );

  const isCandidateAlreadyActive = Boolean(
    candidate?.url && activeSceneImageUrl && isSameImage(activeSceneImageUrl, candidate.url)
  );

  // Suppress false mismatch alert when user explicitly chose "Continuar corrigindo" (`originCheckpoint` active) or just applied this candidate
  const hasBaseImageMismatch =
    !localDraft.originCheckpoint &&
    Boolean(activeSceneImageUrl) &&
    Boolean(baseUrl) &&
    !isSameImage(baseUrl, activeSceneImageUrl) &&
    !isCandidateAlreadyActive &&
    (annotations.length > 0 || Boolean(candidate) || Boolean(generalPrompt.trim()) || generalReferences.length > 0) &&
    dismissedMismatchForBase !== `${baseUrl}::${activeSceneImageUrl}`;

  const focusAnnotation = (id: string) => {
    setRightPanelTab("markers");
    setActiveAnnotationId(id);
    setTimeout(() => {
      const ta = commentRefs.current[id];
      if (ta) {
        ta.focus({ preventScroll: true });
        ta.scrollIntoView({ block: "nearest" });
      }
    }, 0);
  };

  // Viewport Space + drag pan handlers (never spawn pins or areas!)
  const handleViewportPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !isSpaceHeldRef.current || !viewportRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const vp = viewportRef.current;
    spacePanRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startScrollLeft: vp.scrollLeft,
      startScrollTop: vp.scrollTop,
      didMove: false,
    };
    setIsSpaceDragging(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handleViewportPointerMove = (e: React.PointerEvent) => {
    const pan = spacePanRef.current;
    if (!pan || !viewportRef.current) return;
    const dx = e.clientX - pan.startX;
    const dy = e.clientY - pan.startY;
    if (!pan.didMove && isDragExceedingThreshold(dx, dy, 2)) {
      pan.didMove = true;
    }
    viewportRef.current.scrollLeft = pan.startScrollLeft - dx;
    viewportRef.current.scrollTop = pan.startScrollTop - dy;
  };

  const handleViewportPointerUp = (e: React.PointerEvent) => {
    const pan = spacePanRef.current;
    if (!pan) return;
    spacePanRef.current = null;
    setIsSpaceDragging(false);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {}
    suppressNextStageClickRef.current = true;
    setTimeout(() => {
      suppressNextStageClickRef.current = false;
    }, 80);
  };

  // Stage pointer interactions (smooth local-only drag, single commit + undo entry on pointerup)
  const handleStagePointerDown = (e: React.PointerEvent) => {
    if (isSpaceHeldRef.current) return; // Handled by Space + drag pan on viewport!
    if (e.button !== 0 || !stageRef.current || !naturalSize) return;
    if (tool !== "area") return;
    const rect = stageRef.current.getBoundingClientRect();
    const pt = clientPointToNormalized(e.clientX, e.clientY, rect);
    if (!pt) return;

    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragSessionRef.current = {
      mode: "draw-area",
      startNormX: pt.x,
      startNormY: pt.y,
      startClientX: e.clientX,
      startClientY: e.clientY,
      didMove: false,
    };
    setDragAreaPreview({ x: pt.x, y: pt.y, width: 0, height: 0 });
  };

  const handleStagePointerMove = (e: React.PointerEvent) => {
    if (spacePanRef.current) return;
    const sess = dragSessionRef.current;
    if (!sess || !stageRef.current) return;

    const rect = stageRef.current.getBoundingClientRect();
    const dx = e.clientX - sess.startClientX;
    const dy = e.clientY - sess.startClientY;
    if (!sess.didMove && isDragExceedingThreshold(dx, dy, 5)) {
      sess.didMove = true;
    }
    if (!sess.didMove) return;

    const normX = clamp01((e.clientX - rect.left) / Math.max(1, rect.width));
    const normY = clamp01((e.clientY - rect.top) / Math.max(1, rect.height));

    if (sess.mode === "draw-area") {
      setDragAreaPreview(normalizeAreaFromDrag(sess.startNormX, sess.startNormY, normX, normY));
    } else if (sess.mode === "move-point") {
      sess.currentX = normX;
      sess.currentY = normY;
      setDragMoveOverride({ id: sess.id, x: normX, y: normY });
    } else if (sess.mode === "move-area") {
      const target = localDraftRef.current.annotations.find((a) => a.id === sess.id);
      if (target && target.kind === "area") {
        const nextX = clamp01(Math.min(1 - target.width, normX - sess.offsetX));
        const nextY = clamp01(Math.min(1 - target.height, normY - sess.offsetY));
        sess.currentX = nextX;
        sess.currentY = nextY;
        setDragMoveOverride({ id: sess.id, x: nextX, y: nextY });
      }
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent) => {
    const sess = dragSessionRef.current;
    if (!sess) return;
    dragSessionRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {}

    if (sess.didMove) {
      suppressNextStageClickRef.current = true;
      setTimeout(() => {
        suppressNextStageClickRef.current = false;
      }, 60);
    }

    if (sess.mode === "draw-area") {
      const rect = stageRef.current?.getBoundingClientRect();
      setDragAreaPreview(null);
      if (rect && sess.didMove) {
        const endX = clamp01((e.clientX - rect.left) / Math.max(1, rect.width));
        const endY = clamp01((e.clientY - rect.top) / Math.max(1, rect.height));
        const box = normalizeAreaFromDrag(sess.startNormX, sess.startNormY, endX, endY);
        if (box.width >= 0.015 || box.height >= 0.015) {
          const newId = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const newArea: VisualAnnotation = {
            id: newId,
            kind: "area",
            x: box.x,
            y: box.y,
            width: Math.max(0.015, box.width),
            height: Math.max(0.015, box.height),
            intent: defaultIntent,
            text: defaultIntent === "preserve" ? "Preservar esta região intacta" : "",
          };
          commitStructuralDraft(
            (cur) => ({ ...cur, annotations: [...cur.annotations, newArea] }),
            { pushAnnotationUndo: true }
          );
          focusAnnotation(newId);
          setStatusMessage("");
        }
      }
    } else if (sess.mode === "move-point") {
      setDragMoveOverride(null);
      if (sess.didMove) {
        const finalX = sess.currentX;
        const finalY = sess.currentY;
        commitStructuralDraft(
          (cur) => ({
            ...cur,
            annotations: cur.annotations.map((ann) =>
              ann.id === sess.id && ann.kind === "point" ? { ...ann, x: finalX, y: finalY } : ann
            ),
          }),
          { pushAnnotationUndo: true }
        );
      }
    } else if (sess.mode === "move-area") {
      setDragMoveOverride(null);
      if (sess.didMove) {
        const finalX = sess.currentX;
        const finalY = sess.currentY;
        commitStructuralDraft(
          (cur) => ({
            ...cur,
            annotations: cur.annotations.map((ann) =>
              ann.id === sess.id && ann.kind === "area" ? { ...ann, x: finalX, y: finalY } : ann
            ),
          }),
          { pushAnnotationUndo: true }
        );
      }
    }
  };

  const handleStageClick = (e: React.MouseEvent) => {
    if (isSpaceHeldRef.current) return;
    if (suppressNextStageClickRef.current) {
      suppressNextStageClickRef.current = false;
      return;
    }
    if (tool !== "point" || !stageRef.current || !naturalSize) return;
    const rect = stageRef.current.getBoundingClientRect();
    const pt = clientPointToNormalized(e.clientX, e.clientY, rect);
    if (!pt) return;

    const newId = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newPoint: VisualAnnotation = {
      id: newId,
      kind: "point",
      x: pt.x,
      y: pt.y,
      intent: defaultIntent,
      text: defaultIntent === "preserve" ? "Preservar esta região intacta" : "",
    };
    commitStructuralDraft(
      (cur) => ({ ...cur, annotations: [...cur.annotations, newPoint] }),
      { pushAnnotationUndo: true }
    );
    focusAnnotation(newId);
    setStatusMessage("");
  };

  const handlePinPointerDown = (e: React.PointerEvent, ann: VisualAnnotation) => {
    if (isSpaceHeldRef.current) return; // Allow Space + drag to pan even if starting over a pin/area!
    e.stopPropagation();
    if (e.button !== 0 || !stageRef.current) return;
    setActiveAnnotationId(ann.id);
    if (ann.kind === "point") {
      stageRef.current.setPointerCapture?.(e.pointerId);
      dragSessionRef.current = {
        mode: "move-point",
        id: ann.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        didMove: false,
        currentX: ann.x,
        currentY: ann.y,
      };
    } else if (ann.kind === "area") {
      const rect = stageRef.current.getBoundingClientRect();
      const pt = clientPointToNormalized(e.clientX, e.clientY, rect);
      if (!pt) return;
      stageRef.current.setPointerCapture?.(e.pointerId);
      dragSessionRef.current = {
        mode: "move-area",
        id: ann.id,
        offsetX: pt.x - ann.x,
        offsetY: pt.y - ann.y,
        startClientX: e.clientX,
        startClientY: e.clientY,
        didMove: false,
        currentX: ann.x,
        currentY: ann.y,
      };
    }
  };

  // Real local Undo / Redo for marker actions (restores moves, edits, deletes, clears)
  const handleUndoMarkerAction = () => {
    if (textUndoTimerRef.current) {
      clearTimeout(textUndoTimerRef.current);
      textUndoTimerRef.current = null;
    }
    const nextHistory = undoMarkerHistory(markerHistoryRef.current);
    if (nextHistory === markerHistoryRef.current) return;
    setMarkerHistory(nextHistory);
    commitStructuralDraft((cur) => ({ ...cur, annotations: cloneAnnotations(nextHistory.present) }));
    setStatusMessage("Última ação nas marcações desfeita.");
  };

  const handleRedoMarkerAction = () => {
    const nextHistory = redoMarkerHistory(markerHistoryRef.current);
    if (nextHistory === markerHistoryRef.current) return;
    setMarkerHistory(nextHistory);
    commitStructuralDraft((cur) => ({ ...cur, annotations: cloneAnnotations(nextHistory.present) }));
    setStatusMessage("Ação nas marcações refeita.");
  };

  const handleClearMarkers = () => {
    if (!annotations.length) return;
    commitStructuralDraft((cur) => ({ ...cur, annotations: [] }), { pushAnnotationUndo: true });
    setActiveAnnotationId(null);
    setStatusMessage("Marcações limpas (use Desfazer para restaurar).");
  };

  const handleCopyPrompt = async () => {
    if (!generatedPrompt) return;
    try {
      await navigator.clipboard.writeText(generatedPrompt);
      setStatusMessage("Prompt estruturado copiado para a área de transferência.");
    } catch {
      setStatusMessage("Não foi possível copiar automaticamente; abra a prévia do prompt abaixo.");
    }
  };

  const handleExportMarkedPng = async () => {
    if (!resolvedBaseUrl || !annotations.length) return;
    try {
      const { dataUrl } = await renderAnnotatedImageToDataUrl(resolvedBaseUrl, annotations);
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `cena-marcada-${Date.now()}.png`;
      a.click();
      setStatusMessage("PNG marcado exportado. A imagem original permanece intacta.");
    } catch (err: any) {
      setStatusMessage(err?.message || "Falha ao exportar PNG marcado.");
    }
  };

  const hasPreserveOnlyWithoutRequest = contradictions.some((c) => c.kind === "preserve-only-without-request");
  const hasAnyActionableRequest = Boolean(
    generalPrompt.trim() || annotations.some((a) => a.intent === "change")
  );
  const isBusy = isPreparing || isGenerating;
  const canGenerate =
    !isBusy &&
    hasAnyActionableRequest &&
    !hasPreserveOnlyWithoutRequest &&
    incompleteChanges.length === 0 &&
    modelSupport.supported;

  const handleTriggerGeneration = async () => {
    // Immediate synchronous re-entrancy lock BEFORE any async step (prevents duplicate rapid clicks / Ctrl+Enter repeat)
    if (isPreparingRef.current || isGenerating) return;

    // Flush pending typed text synchronously so the very last character typed is ALWAYS included
    flushPendingDraft();

    const cur = localDraftRef.current;
    const curAnnotations = cur.annotations || [];
    const curGeneralPrompt = (cur.generalPrompt || "").trim();
    const curGeneralRefs = cur.generalReferences || [];
    const curPreserveRest = cur.preserveRest ?? true;
    const curBaseUrl = cur.baseImage?.url || activeSceneImageUrl || "";

    const curIncomplete = getIncompleteChangeAnnotations(curAnnotations);
    if (curIncomplete.length > 0) {
      setStatusMessage("Preencha a instrução de todas as marcações 'Alterar' incompletas antes de gerar.");
      focusAnnotation(curIncomplete[0].id);
      return;
    }

    const curHasPreserveOnly =
      curAnnotations.length > 0 && curAnnotations.every((a) => a.intent === "preserve") && !curGeneralPrompt;
    if (curHasPreserveOnly) {
      setStatusMessage("Escreva um pedido geral no chat abaixo ou adicione uma marcação 'Alterar'.");
      return;
    }

    if (!curGeneralPrompt && curAnnotations.length === 0) {
      setStatusMessage("Digite um pedido no chat ou adicione ao menos uma marcação na imagem.");
      return;
    }

    if (!modelSupport.supported) {
      setStatusMessage(modelSupport.reason || "Modelo de imagem incompatível.");
      return;
    }

    if (curAnnotations.length > 0 && !resolvedBaseUrl) {
      setStatusMessage("Aguarde a imagem-base terminar de carregar antes de gerar com marcações.");
      return;
    }

    isPreparingRef.current = true;
    setIsPreparing(true);
    try {
      setStatusMessage(
        curAnnotations.length > 0
          ? "Preparando mapa de marcações e enviando solicitação unificada..."
          : "Enviando solicitação ao Estúdio AI..."
      );

      let annotatedMapDataUrl: string | undefined = undefined;
      if (curAnnotations.length > 0 && resolvedBaseUrl) {
        const rendered = await renderAnnotatedImageToDataUrl(resolvedBaseUrl, curAnnotations);
        annotatedMapDataUrl = rendered.dataUrl;
      }

      const finalPrompt = buildVisualDirectionPrompt(curAnnotations, {
        preserveRest: curPreserveRest,
        scenePrompt,
        generalPrompt: curGeneralPrompt,
        generalReferences: curGeneralRefs,
        hasBaseImage: Boolean(curBaseUrl),
      });

      await onGenerateCorrection({
        baseImageUrl: curBaseUrl || undefined,
        annotatedMapDataUrl,
        prompt: finalPrompt,
        generalPrompt: curGeneralPrompt,
        generalReferences: curGeneralRefs.map((r) => ({ ...r })),
        model: selectedImageModel,
        promptModel: selectedPromptModel,
        annotations: cloneAnnotations(curAnnotations),
        preserveRest: curPreserveRest,
      });
      setStatusMessage("");
    } catch (err: any) {
      setStatusMessage(err?.message || "Erro ao preparar geração no Estúdio AI.");
    } finally {
      isPreparingRef.current = false;
      setIsPreparing(false);
    }
  };

  // Shared Ctrl+Enter handler for BOTH general chat textarea and every annotation textarea (bare Enter adds newline!)
  const handleStudioTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (shouldTriggerStudioGenerateShortcut(e)) {
      e.preventDefault();
      void handleTriggerGeneration();
    }
  };

  // Restore ALL original options from a past round (baseImage, annotations + refs, preserveRest, generalPrompt, generalRefs)
  const handleReeditHistoryRound = (msg: StudioChatMessage) => {
    const restoredBase = msg.baseImageUrl || activeSceneImageUrl || "";
    const restoredAnnotations = Array.isArray(msg.annotationsUsed) ? cloneAnnotations(msg.annotationsUsed) : [];
    const restoredPreserveRest = typeof msg.preserveRestUsed === "boolean" ? msg.preserveRestUsed : true;
    const restoredGeneralPrompt = msg.generalPromptUsed || "";
    const restoredGeneralRefs = Array.isArray(msg.generalReferencesUsed)
      ? msg.generalReferencesUsed.map((r) => ({ ...r }))
      : [];

    commitStructuralDraft(
      (cur) => ({
        ...cur,
        baseImage: { url: restoredBase },
        annotations: restoredAnnotations,
        preserveRest: restoredPreserveRest,
        generalPrompt: restoredGeneralPrompt,
        generalReferences: restoredGeneralRefs,
        candidate: msg.imageUrl
          ? {
              id: msg.id,
              url: msg.imageUrl,
              model: msg.model,
              promptUsed: msg.promptUsed,
              descriptionUsed: msg.descriptionUsed,
              reasoning: msg.reasoning,
              timestamp: msg.timestamp,
              annotationsSnapshot: restoredAnnotations,
              preserveRest: restoredPreserveRest,
              generalPrompt: restoredGeneralPrompt,
              generalReferencesSnapshot: restoredGeneralRefs,
              assetRefsUsed: msg.assetRefsUsed,
            }
          : undefined,
        updatedAt: new Date().toISOString(),
      }),
      { resetAnnotationUndo: true }
    );
    setSubView("marker");
    setRightPanelTab("markers");
    setStatusMessage("Rodada restaurada com marcações, referências, pedido geral e opção 'Preservar o restante' originais.");
  };

  const handleCompareHistoryRound = (msg: StudioChatMessage) => {
    if (!msg.imageUrl) return;
    const compareBase = msg.baseImageUrl || baseUrl || activeSceneImageUrl || "";
    commitStructuralDraft((cur) => ({
      ...cur,
      baseImage: compareBase ? { url: compareBase } : cur.baseImage,
      candidate: {
        id: `${msg.id}-cmp`,
        url: msg.imageUrl!,
        model: msg.model,
        promptUsed: msg.promptUsed,
        descriptionUsed: msg.descriptionUsed,
        reasoning: msg.reasoning,
        timestamp: msg.timestamp,
        annotationsSnapshot: msg.annotationsUsed,
        preserveRest: msg.preserveRestUsed,
        generalPrompt: msg.generalPromptUsed,
        generalReferencesSnapshot: msg.generalReferencesUsed,
        assetRefsUsed: msg.assetRefsUsed,
      },
    }));
    setSubView("compare");
  };

  const handleRecoverAttempt = (attemptId: string, mode: "compare" | "continue" | "reedit") => {
    if (mode === "continue") {
      const attempt = localDraftRef.current.unappliedAttempts?.find(item => item.id === attemptId);
      if (attempt) selectBackground(attempt.imageUrl);
      setShowUnappliedPopover(false);
      return;
    }
    flushPendingDraft();
    commitStructuralDraft(
      (cur) => recoverUnappliedAttempt(cur, attemptId, mode),
      { resetAnnotationUndo: mode !== "compare" }
    );
    setShowUnappliedPopover(false);
    setSubView(mode === "compare" ? "compare" : "marker");
    if (mode !== "compare") {
      setRightPanelTab("markers");
      setStatusMessage(
        "Instruções, marcações e referências originais da tentativa restauradas."
      );
    }
  };

  const handleReturnToOriginNow = () => {
    selectBackground(localDraftRef.current.originCheckpoint?.baseImage.url || activeSceneImageUrl || "");
  };

  const selectBackground = (url: string) => {
    commitStructuralDraft(cur => changeStudioBackground(cur, url));
    setDismissedMismatchForBase(`${url}::${activeSceneImageUrl}`);
    setSubView("marker"); setZoom(1); setNaturalSize(null);
    setStatusMessage("Fundo de edição selecionado. Suas marcações e instruções foram mantidas.");
  };

  const activateVersion = (version: ImageVersion) => {
    const latest = flushPendingDraft();
    onApplyCandidateToScene({ id: version.id, imageUrl: version.url, baseImageUrl: version.baseImageUrl,
      timestamp: version.timestamp, model: version.model, engineName: version.engineName,
      promptUsed: version.prompt, descriptionUsed: version.description, assetRefsUsed: version.assetRefsUsed }, latest);
    setSubView("marker");
  };

  const conflictChangeIds = new Set(conflicts.map((c) => c.changeId));
  const conflictPreserveIds = new Set(conflicts.map((c) => c.preserveId));

  const availableImageModels = useMemo(
    () =>
      enabledImageModels.filter((m) => {
        const l = m.toLowerCase();
        const isOpenAi =
          l.startsWith("openai:") || l.startsWith("gpt-image") || l.startsWith("dall-e") || l === "chatgpt_dalle3";
        return !(isOpenAi && !openAiKey);
      }),
    [enabledImageModels, openAiKey]
  );

  const availablePromptModels = useMemo(
    () =>
      enabledPromptModels.filter((m) => {
        const l = m.toLowerCase();
        const isOpenAi = l.startsWith("gpt-") || l.startsWith("o1") || l.startsWith("o3") || l.startsWith("openai:");
        return !(isOpenAi && !openAiKey);
      }),
    [enabledPromptModels, openAiKey]
  );

  const historyRounds = useMemo(
    () => (chatHistory || []).filter((m) => m.id !== "welcome" && m.id !== "initial-base-anchor" && m.role === "assistant"),
    [chatHistory]
  );

  const markerEffectivePercent = useMemo(() => {
    if (!naturalSize?.width || !stageBoxPx?.width) return Math.round(zoom * 100);
    return Math.round((stageBoxPx.width / naturalSize.width) * 100);
  }, [naturalSize?.width, stageBoxPx?.width, zoom]);

  return (
    <div className="studio-workspace flex-1 flex flex-col min-h-0 overflow-hidden bg-[#0c0c0c]">
      {/* Compact Workspace Sub-Header: Editor vs Comparator + Unapplied Attempts Square + Origin Indicator */}
      <div className="px-4 py-1.5 border-b border-zinc-800/90 bg-[#131313] flex flex-wrap items-center justify-between gap-2 shrink-0 relative">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setSubView("marker")}
            className={`px-2.5 py-1 rounded text-[10px] font-mono uppercase font-bold border transition-all cursor-pointer flex items-center gap-1.5 ${
              subView === "marker"
                ? "bg-[#D4AF37] text-black border-[#D4AF37]"
                : "bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-white"
            }`}
          >
            <Crosshair size={11} />
            <span>Editor &amp; Marcações ({annotations.length})</span>
          </button>

          <button type="button" onClick={() => setShowVersions(v => !v)} aria-expanded={showVersions} className="px-2.5 py-1 rounded text-[10px] border border-blue-600/50 bg-blue-950/30 text-blue-200 flex items-center gap-1.5">
            <Layers size={12} /> Versões da cartela ({studioVersions.length}) {showVersions ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>

          <button
            type="button"
            disabled={!candidate}
            onClick={() => setSubView("compare")}
            className={`px-2.5 py-1 rounded text-[10px] font-mono uppercase font-bold border transition-all flex items-center gap-1.5 ${
              subView === "compare"
                ? "bg-emerald-500 text-black border-emerald-400"
                : candidate
                ? "bg-emerald-950/40 text-emerald-300 border-emerald-800/60 hover:bg-emerald-900/50 cursor-pointer"
                : "bg-zinc-900/40 text-zinc-600 border-zinc-800/60 cursor-not-allowed"
            }`}
          >
            <span>⇄ Comparar Antes / Depois</span>
            {candidate && <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse" />}
          </button>

          {/* Compact "Tentativas não aplicadas" square with thumbnail + counter + expandable popover */}
          {unappliedAttempts.length > 0 && (
            <div className="relative">
              <button
                type="button"
                data-unapplied-attempts-square="true"
                onClick={() => setShowUnappliedPopover((v) => !v)}
                className={`flex items-center gap-2 pl-1 pr-2.5 py-0.5 rounded border text-[10px] font-mono transition-all cursor-pointer ${
                  showUnappliedPopover
                    ? "bg-amber-950/70 border-[#D4AF37] text-[#D4AF37]"
                    : "bg-zinc-900/90 border-amber-600/50 text-amber-200 hover:border-[#D4AF37]"
                }`}
                title="Abrir tentativas geradas ainda não aplicadas à cena (recuperar, comparar ou aplicar)"
              >
                <div className="relative w-7 h-7 rounded overflow-hidden border border-zinc-700 bg-black shrink-0">
                  <ReferenceThumbnail
                    url={unappliedAttempts[0].imageUrl}
                    alt="Tentativa não aplicada"
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-[#D4AF37] text-black text-[8px] font-bold flex items-center justify-center">
                    {unappliedAttempts.length}
                  </span>
                </div>
                <span className="uppercase font-bold text-[9.5px] flex items-center gap-1">
                  <Layers size={10} />
                  <span>Tentativas não aplicadas ({unappliedAttempts.length})</span>
                </span>
              </button>

              {showUnappliedPopover && (
                <div
                  data-unapplied-attempts-popover="true"
                  className="absolute left-0 top-full mt-1.5 z-50 w-[340px] sm:w-[380px] max-h-[65vh] overflow-y-auto rounded-lg border border-[#D4AF37]/50 bg-[#141414] shadow-2xl p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between border-b border-zinc-800 pb-1.5">
                    <span className="text-[10px] font-mono uppercase font-bold text-[#D4AF37]">
                      Tentativas não aplicadas ({unappliedAttempts.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowUnappliedPopover(false)}
                      className="p-0.5 text-zinc-400 hover:text-white cursor-pointer"
                      aria-label="Fechar tentativas não aplicadas"
                    >
                      <X size={12} />
                    </button>
                  </div>

                  {unappliedAttempts.map((att, idx) => (
                    <div
                      key={`${att.id}-${idx}`}
                      className="rounded border border-zinc-800 bg-[#1a1a1a] p-2 space-y-1.5"
                    >
                      <div className="flex items-start gap-2">
                        <div
                          onClick={() => onZoomImage?.(att.imageUrl)}
                          className="w-20 aspect-[16/9] rounded overflow-hidden border border-zinc-700 bg-black shrink-0 cursor-pointer"
                          title="Clique para ampliar"
                        >
                          <ReferenceThumbnail
                            url={att.imageUrl}
                            alt={`Tentativa ${idx + 1}`}
                            className="w-full h-full object-contain"
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-1 text-[9px] font-mono text-zinc-400">
                            <span className="truncate">
                              {att.model ? formatModelDisplayLabel(att.model, openAiDalleModel).display : "IA"} ·{" "}
                              {att.timestamp}
                            </span>
                            {att.followUpDraft && (
                              <span className="px-1 py-0.5 rounded bg-amber-950/70 border border-amber-700/60 text-amber-300 text-[8px]">
                                c/ rascunho
                              </span>
                            )}
                          </div>
                          {att.generalPromptUsed && (
                            <p className="text-[10px] text-zinc-200 line-clamp-2 leading-snug">
                              “{att.generalPromptUsed}”
                            </p>
                          )}
                          <div className="flex items-center gap-1 flex-wrap text-[8.5px] font-mono text-zinc-500">
                            {(att.annotationsUsed?.length || 0) > 0 && (
                              <span>{att.annotationsUsed!.length} marcação(ões)</span>
                            )}
                            {(att.generalReferencesUsed?.length || 0) > 0 && (
                              <span>· {att.generalReferencesUsed!.length} ref. geral(is)</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 flex-wrap">
                        <button
                          type="button"
                          onClick={() => handleRecoverAttempt(att.id, "compare")}
                          className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[9px] font-mono uppercase font-bold cursor-pointer"
                        >
                          ⇄ Comparar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRecoverAttempt(att.id, "continue")}
                          className="px-2 py-1 rounded bg-emerald-950/60 hover:bg-emerald-900/60 border border-emerald-700/60 text-emerald-200 text-[9px] font-mono uppercase font-bold cursor-pointer"
                          title="Continuar corrigindo sobre esta tentativa (restaura marcações experimentais se houver)"
                        >
                          ↺ Recuperar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRecoverAttempt(att.id, "reedit")}
                          className="px-2 py-1 rounded bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-[#D4AF37] text-[9px] font-mono uppercase cursor-pointer"
                          title="Restaura as instruções, marcações e referências que geraram esta tentativa"
                        >
                          Pedido original
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowUnappliedPopover(false);
                            onApplyCandidateToScene(att, flushPendingDraft());
                          }}
                          className="ml-auto px-2 py-1 rounded bg-[#D4AF37] hover:bg-white text-black text-[9px] font-mono uppercase font-bold cursor-pointer flex items-center gap-1"
                        >
                          <Check size={10} />
                          <span>Usar na Cena</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Indicator when currently refining an intermediate unapproved attempt */}
          {localDraft.originCheckpoint && (
            <div
              data-refining-intermediate-banner="true"
              className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-amber-950/50 border border-amber-600/50 text-[9.5px] font-mono text-amber-200"
            >
              <span>Refinando uma versão · Marcações preservadas ao fechar</span>
              <button
                type="button"
                onClick={handleReturnToOriginNow}
                className="px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/50 text-amber-100 text-[8.5px] uppercase font-bold cursor-pointer flex items-center gap-1"
              >
                <RotateCcw size={9} />
                <span>Voltar à base</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 text-[10px] font-mono text-zinc-400">
          {isBusy && (
            <span className="flex items-center gap-1.5 text-[#D4AF37] font-bold">
              <Loader2 size={11} className="animate-spin" />
              <span>{isPreparing ? "Preparando..." : "Gerando candidato em segundo plano..."}</span>
            </span>
          )}
          {!isBusy && candidate && (
            <span className="text-emerald-400/90">
              {isCandidateAlreadyActive
                ? "✓ Candidato aplicado à cena"
                : "Candidato pronto · aplique via 'Usar na Cena'"}
            </span>
          )}
        </div>
      </div>

      {showVersions && <section aria-label="Versões da cartela" className="shrink-0 border-b border-zinc-800 bg-[#101014] px-3 pt-2 pb-2">
        <div className="flex gap-3 overflow-x-auto overscroll-contain pb-1" tabIndex={0}>
          {studioVersions.map(version => {
            const active = isSameImage(version.url, activeSceneImageUrl);
            const background = isSameImage(version.url, baseUrl);
            const origin = studioVersionOrigin(version, studioVersions);
            return <article key={version.id + version.letter} aria-label={`Versão ${version.letter}`} className={`w-[216px] shrink-0 rounded-lg border p-1.5 ${active ? "border-emerald-500 bg-emerald-950/20" : background ? "border-blue-500 bg-blue-950/20" : "border-zinc-700 bg-zinc-900/50"}`}>
              <button type="button" onClick={() => selectBackground(version.url)} className="block w-full aspect-video bg-black rounded overflow-hidden relative" title={`Editar sobre a versão ${version.letter}, mantendo as marcações`} aria-label={`Usar versão ${version.letter} como fundo de edição`}>
                <ReferenceThumbnail url={version.url} alt={`Versão ${version.letter}`} className="w-full h-full object-contain" />
                <span className="absolute top-1 left-1 rounded bg-black/80 px-1.5 text-xs text-white">{version.letter}</span>
                {(active || background) && <span className="absolute bottom-1 left-1 right-1 text-[10px] rounded bg-black/80 px-1 text-white">{[active && "Ativa na cartela", background && "Fundo de edição"].filter(Boolean).join(" · ")}</span>}
              </button>
              <p className="text-[10px] text-zinc-300 truncate py-1" title={version.prompt}>{origin.generation === 0 ? "Imagem original / geração inicial" : origin.generation === null ? "Origem não identificada" : `${origin.generation}ª geração derivada${origin.parent ? ` · da versão ${origin.parent}` : ""}`}</p>
              <div className="flex gap-1">
                <button type="button" disabled={active} onClick={() => activateVersion(version)} aria-label={`Tornar versão ${version.letter} ativa`} className={`flex-1 rounded py-1 text-[10px] font-semibold ${active ? "bg-emerald-950 text-emerald-300" : "bg-[#D4AF37] text-black hover:bg-white"}`}>{active ? "✓ Ativa" : "Tornar ativa"}</button>
                <button type="button" onClick={() => onZoomImage?.(version.url)} aria-label={`Ampliar versão ${version.letter}`} className="rounded border border-zinc-600 p-1 text-zinc-300"><Maximize2 size={13} /></button>
              </div>
            </article>;
          })}
        </div>
      </section>}

      {/* Base image mismatch alert */}
      {hasBaseImageMismatch && activeSceneImageUrl && (
        <div
          role="alert"
          className="mx-4 mt-2 px-3 py-1.5 bg-amber-950/60 border border-amber-500/60 rounded text-[11px] text-amber-200 flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} className="text-amber-400 shrink-0" />
            <span>
              Estas marcações foram criadas em outra versão da imagem. As posições podem não corresponder à imagem ativa atual.
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setDismissedMismatchForBase(`${baseUrl}::${activeSceneImageUrl}`)}
              className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[9px] font-mono uppercase cursor-pointer"
            >
              Continuar na original
            </button>
            <button
              type="button"
              onClick={() => {
                commitStructuralDraft((cur) => ({
                  ...cur,
                  baseImage: { url: activeSceneImageUrl },
                  candidate: undefined,
                }));
                setStatusMessage("Marcações trazidas para a imagem atual. Revise as posições antes de gerar.");
              }}
              className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/50 text-amber-100 text-[9px] font-mono uppercase font-bold cursor-pointer"
            >
              Trazer para imagem atual
            </button>
            <button
              type="button"
              onClick={() => {
                commitStructuralDraft(
                  (cur) => ({
                    ...createCleanMarkerDraft(activeSceneImageUrl, preserveRest),
                    unappliedAttempts: cur.unappliedAttempts || [],
                  }),
                  { resetAnnotationUndo: true }
                );
                setActiveAnnotationId(null);
                setSubView("marker");
              }}
              className="px-2 py-0.5 rounded bg-rose-950/60 hover:bg-rose-900 border border-rose-800 text-rose-200 text-[9px] font-mono uppercase cursor-pointer"
            >
              Limpar rascunho
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area: Before/After Comparator OR Unified Editor */}
      {subView === "compare" && candidate ? (
        <div className="flex-1 flex flex-col p-3 sm:p-4 gap-2.5 min-h-0 overflow-hidden">
          <div className="flex-1 min-h-0">
            <BeforeAfterSlider
              beforeUrl={baseUrl || candidate.url}
              afterUrl={candidate.url}
              candidateKey={candidateIdentity || candidate.url}
              onDimensionsDetected={(dims) => {
                const beforeChanged = Boolean(
                  dims.before &&
                    (localDraftRef.current.baseImage.naturalWidth !== dims.before.width ||
                      localDraftRef.current.baseImage.naturalHeight !== dims.before.height)
                );
                const afterChanged = Boolean(
                  dims.after &&
                    localDraftRef.current.candidate &&
                    (localDraftRef.current.candidate.naturalWidth !== dims.after.width ||
                      localDraftRef.current.candidate.naturalHeight !== dims.after.height)
                );
                if (beforeChanged || afterChanged) {
                  updateLocalDraftDebounced((cur) => ({
                    ...cur,
                    baseImage: dims.before
                      ? {
                          ...cur.baseImage,
                          naturalWidth: dims.before.width,
                          naturalHeight: dims.before.height,
                        }
                      : cur.baseImage,
                    ...(dims.after && cur.candidate
                      ? {
                          candidate: {
                            ...cur.candidate,
                            naturalWidth: dims.after.width,
                            naturalHeight: dims.after.height,
                          },
                        }
                      : {}),
                  }));
                }
              }}
            />
          </div>

          {/* Comparator Actions Bar */}
          <div className="bg-[#141414] border border-zinc-800 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={isCandidateAlreadyActive}
                onClick={() => {
                  const latest = flushPendingDraft();
                  onApplyCandidateToScene(undefined, latest);
                }}
                className={`px-3.5 py-2 text-[10px] font-mono uppercase font-bold rounded flex items-center gap-1.5 shadow-md transition-all ${
                  isCandidateAlreadyActive
                    ? "bg-emerald-950/60 border border-emerald-600/60 text-emerald-300 cursor-default"
                    : "bg-[#D4AF37] hover:bg-white text-black cursor-pointer"
                }`}
                title={
                  isCandidateAlreadyActive
                    ? "Este candidato já está aplicado como imagem ativa da cena"
                    : "Aplicar esta imagem corrigida como imagem ativa da cartela"
                }
              >
                <Check size={13} />
                <span>{isCandidateAlreadyActive ? "Já está ativa na Cena" : "Usar na Cena"}</span>
              </button>

              <button
                type="button"
                disabled={!canGenerate}
                onClick={() => void handleTriggerGeneration()}
                className="px-3 py-2 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[10px] font-mono uppercase font-bold rounded flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-all"
                title="Gerar outra interpretação usando a mesma imagem-base, pedido geral e marcações"
              >
                {isBusy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                <span>Repetir tentativa na mesma base</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  selectBackground(candidate.url);
                }}
                className="px-3 py-2 bg-emerald-950/50 hover:bg-emerald-900/60 border border-emerald-700/60 text-emerald-200 text-[10px] font-mono uppercase font-bold rounded flex items-center gap-1.5 cursor-pointer transition-all"
                title="Usar este resultado como fundo de edição, mantendo as marcações"
              >
                <Crosshair size={12} />
                <span>Continuar corrigindo este resultado</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setSubView("marker")}
              className="px-2.5 py-2 bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white text-[10px] font-mono uppercase rounded flex items-center gap-1 cursor-pointer transition-all"
              title="Voltar ao editor na mesma base para ajustar marcações ou pedido geral"
            >
              <Edit3 size={11} />
              <span>Editar marcações (mesma base)</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          {/* Left: Interactive Image Stage with Real Zoom & Space + Drag Pan */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0 border-b lg:border-b-0 lg:border-r border-zinc-800/80">
            {/* Stage Tools Bar */}
            <div className="px-3 py-1.5 border-b border-zinc-800/80 bg-[#141414] flex flex-wrap items-center gap-1.5 shrink-0">
              {/* Tool selector: Point vs Area */}
              <div className="flex items-center bg-black p-0.5 rounded border border-zinc-800">
                <button
                  type="button"
                  onClick={() => setTool("point")}
                  className={`px-2 py-1 rounded text-[10px] font-mono uppercase font-bold flex items-center gap-1 cursor-pointer ${
                    tool === "point" ? "bg-[#D4AF37] text-black" : "text-zinc-400 hover:text-white"
                  }`}
                  title="Clique na imagem para posicionar um ponto numerado"
                >
                  <Crosshair size={11} /> Ponto
                </button>
                <button
                  type="button"
                  onClick={() => setTool("area")}
                  className={`px-2 py-1 rounded text-[10px] font-mono uppercase font-bold flex items-center gap-1 cursor-pointer ${
                    tool === "area" ? "bg-[#D4AF37] text-black" : "text-zinc-400 hover:text-white"
                  }`}
                  title="Clique e arraste na imagem para marcar uma área retangular"
                >
                  <Square size={11} /> Área
                </button>
              </div>

              {/* Default intent for new markers */}
              <div className="flex items-center bg-black p-0.5 rounded border border-zinc-800">
                <button
                  type="button"
                  onClick={() => setDefaultIntent("change")}
                  className={`px-2 py-1 rounded text-[10px] font-mono uppercase font-bold cursor-pointer ${
                    defaultIntent === "change"
                      ? "bg-[#2379d8] text-white"
                      : "text-zinc-400 hover:text-white"
                  }`}
                  title="Novas marcações serão criadas como ALTERAR (azul)"
                >
                  Alterar
                </button>
                <button
                  type="button"
                  onClick={() => setDefaultIntent("preserve")}
                  className={`px-2 py-1 rounded text-[10px] font-mono uppercase font-bold flex items-center gap-1 cursor-pointer ${
                    defaultIntent === "preserve"
                      ? "bg-emerald-600 text-white"
                      : "text-zinc-400 hover:text-white"
                  }`}
                  title="Novas marcações serão criadas como PRESERVAR (verde — tem precedência sobre Alterar e sobre o pedido geral)"
                >
                  <Shield size={10} /> Preservar
                </button>
              </div>

              {/* Marker Zoom controls (- / + / 100% / Ajustar) + Space+drag hint */}
              <div className="flex items-center gap-0.5 bg-black p-0.5 rounded border border-zinc-800">
                <button
                  type="button"
                  aria-label="Reduzir zoom do marcador"
                  onClick={() => applyMarkerZoom((z) => z / 1.25)}
                  className="p-1 text-zinc-400 hover:text-white cursor-pointer"
                  title="Reduzir zoom (−)"
                >
                  <ZoomOut size={12} />
                </button>
                <span
                  data-marker-zoom-label="true"
                  className="px-1.5 text-[9px] font-mono text-[#D4AF37] font-bold min-w-[40px] text-center"
                  title="Zoom atual na tela de marcação (segure Espaço + arraste para mover)"
                >
                  {Math.abs(zoom - 1) < 0.01 ? "Ajust." : `${markerEffectivePercent}%`}
                </span>
                <button
                  type="button"
                  aria-label="Ampliar zoom do marcador"
                  onClick={() => applyMarkerZoom((z) => z * 1.25)}
                  className="p-1 text-zinc-400 hover:text-white cursor-pointer"
                  title="Ampliar zoom (+)"
                >
                  <ZoomIn size={12} />
                </button>
                <button
                  type="button"
                  onClick={handleMarkerNatural100Zoom}
                  className="px-1.5 py-0.5 text-[9px] font-mono text-zinc-300 hover:text-white hover:bg-zinc-900 rounded cursor-pointer border-l border-zinc-800"
                  title="Ampliar para 100% (resolução real 1:1)"
                >
                  100%
                </button>
                <button
                  type="button"
                  onClick={() => applyMarkerZoom(1)}
                  className="px-1.5 py-0.5 text-[9px] font-mono text-zinc-300 hover:text-white hover:bg-zinc-900 rounded cursor-pointer border-l border-zinc-800 flex items-center gap-1"
                  title="Ajustar à janela"
                >
                  <Maximize2 size={10} />
                  <span>Ajustar</span>
                </button>
              </div>

              {zoom > 1.01 && (
                <span className="text-[9px] font-mono text-zinc-400 hidden xl:inline">
                  Espaço + arraste para mover
                </span>
              )}

              {/* Local Undo / Redo / Clear / Export */}
              <div className="flex items-center gap-1 ml-auto">
                <button
                  type="button"
                  onClick={handleUndoMarkerAction}
                  disabled={markerHistory.past.length === 0}
                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 text-[9px] font-mono uppercase disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed flex items-center gap-1"
                  title="Desfazer última ação nas marcações (move, adiciona, apaga, limpa)"
                >
                  <Undo2 size={11} />
                  <span>Desfazer</span>
                </button>
                <button
                  type="button"
                  onClick={handleRedoMarkerAction}
                  disabled={markerHistory.future.length === 0}
                  className="p-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                  title="Refazer ação nas marcações"
                  aria-label="Refazer ação nas marcações"
                >
                  <Redo2 size={11} />
                </button>
                <button
                  type="button"
                  onClick={handleClearMarkers}
                  disabled={!annotations.length}
                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-rose-950/60 border border-zinc-800 hover:border-rose-800 text-zinc-300 hover:text-rose-200 text-[9px] font-mono uppercase disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                  title="Limpar todas as marcações (reversível via Desfazer)"
                >
                  Limpar
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportMarkedPng()}
                  disabled={!annotations.length || !resolvedBaseUrl}
                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 text-[9px] font-mono uppercase disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed flex items-center gap-1"
                  title="Baixar PNG com os marcadores sobrepostos (original intacta)"
                >
                  <Download size={10} />
                  <span>PNG</span>
                </button>
              </div>
            </div>

            {/* Scrollable Interactive Image Viewport (NO items-center/justify-center so all zoomed edges are reachable via m-auto + shrink-0!) */}
            <div
              ref={viewportRef}
              data-marker-viewport="true"
              onPointerDown={handleViewportPointerDown}
              onPointerMove={handleViewportPointerMove}
              onPointerUp={handleViewportPointerUp}
              onPointerCancel={handleViewportPointerUp}
              className={`flex-1 overflow-auto bg-[#08080a] p-3 flex min-h-0 ${
                isSpaceHeld ? (isSpaceDragging ? "cursor-grabbing" : "cursor-grab") : ""
              }`}
            >
              {resolvedBaseUrl ? (
                <div
                  ref={stageRef}
                  data-marker-stage="true"
                  onPointerDown={handleStagePointerDown}
                  onPointerMove={handleStagePointerMove}
                  onPointerUp={handleStagePointerUp}
                  onPointerCancel={handleStagePointerUp}
                  onClick={handleStageClick}
                  className={`relative m-auto shrink-0 select-none touch-none border border-zinc-700/80 rounded overflow-hidden shadow-2xl bg-black ${
                    isSpaceHeld
                      ? isSpaceDragging
                        ? "cursor-grabbing"
                        : "cursor-grab"
                      : "cursor-crosshair"
                  }`}
                  style={
                    stageBoxPx
                      ? { width: `${stageBoxPx.width}px`, height: `${stageBoxPx.height}px` }
                      : { maxWidth: "100%" }
                  }
                >
                  <img
                    src={resolvedBaseUrl}
                    alt="Imagem base para direção visual"
                    onLoad={(e) => {
                      const w = e.currentTarget.naturalWidth;
                      const h = e.currentTarget.naturalHeight;
                      setNaturalSize({ width: w, height: h });
                      if (
                        localDraftRef.current.baseImage.naturalWidth !== w ||
                        localDraftRef.current.baseImage.naturalHeight !== h
                      ) {
                        updateLocalDraftDebounced((cur) => ({
                          ...cur,
                          baseImage: { ...cur.baseImage, naturalWidth: w, naturalHeight: h },
                        }));
                      }
                    }}
                    className="block w-full h-full object-contain pointer-events-none select-none"
                    draggable={false}
                    referrerPolicy="no-referrer"
                  />

                  {/* Dragging area preview */}
                  {dragAreaPreview && (
                    <div
                      className={`absolute pointer-events-none border-2 ${
                        defaultIntent === "preserve"
                          ? "border-emerald-400 bg-emerald-500/20"
                          : "border-[#2379d8] bg-[#2379d8]/20 border-dashed"
                      }`}
                      style={{
                        left: `${dragAreaPreview.x * 100}%`,
                        top: `${dragAreaPreview.y * 100}%`,
                        width: `${dragAreaPreview.width * 100}%`,
                        height: `${dragAreaPreview.height * 100}%`,
                      }}
                    />
                  )}

                  {/* Rendered Annotations (CHANGE first, PRESERVE on top so precedence is visually clear) */}
                  {[
                    ...annotations.map((ann, idx) => ({ ann, num: idx + 1 })).filter((x) => x.ann.intent === "change"),
                    ...annotations.map((ann, idx) => ({ ann, num: idx + 1 })).filter((x) => x.ann.intent === "preserve"),
                  ].map(({ ann, num }) => {
                    const isPreserve = ann.intent === "preserve";
                    const isActive = activeAnnotationId === ann.id;
                    const hasConflict = conflictChangeIds.has(ann.id) || conflictPreserveIds.has(ann.id);
                    const isIncomplete = ann.intent === "change" && !ann.text.trim();
                    const renderX = dragMoveOverride?.id === ann.id ? dragMoveOverride.x : ann.x;
                    const renderY = dragMoveOverride?.id === ann.id ? dragMoveOverride.y : ann.y;

                    if (ann.kind === "area") {
                      return (
                        <div
                          key={ann.id}
                          onPointerDown={(e) => handlePinPointerDown(e, ann)}
                          onClick={(e) => {
                            if (isSpaceHeldRef.current) return;
                            e.stopPropagation();
                            setActiveAnnotationId(ann.id);
                          }}
                          className={`absolute transition-shadow ${
                            isSpaceHeld ? "pointer-events-none" : "cursor-move"
                          } ${
                            isPreserve
                              ? "border-2 border-emerald-400 bg-emerald-500/20"
                              : "border-2 border-dashed border-[#3b82f6] bg-[#2379d8]/20"
                          } ${isActive ? "ring-2 ring-white shadow-lg" : ""} ${
                            hasConflict ? "ring-2 ring-amber-400" : ""
                          }`}
                          style={{
                            left: `${renderX * 100}%`,
                            top: `${renderY * 100}%`,
                            width: `${ann.width * 100}%`,
                            height: `${ann.height * 100}%`,
                          }}
                          title={`#${num} [${isPreserve ? "PRESERVAR" : "ALTERAR"}] — Arraste para reposicionar`}
                        >
                          <span
                            className={`absolute -top-3 -left-3 w-6 h-6 rounded-full text-[10px] font-mono font-bold text-white border-2 border-white flex items-center justify-center shadow-md ${
                              isPreserve ? "bg-emerald-600" : isIncomplete ? "bg-amber-600" : "bg-[#2379d8]"
                            }`}
                          >
                            {num}
                          </span>
                          {ann.referenceImage && (
                            <span
                              className="absolute -top-2.5 -right-2.5 w-4 h-4 rounded-full bg-[#D4AF37] text-black flex items-center justify-center shadow"
                              title="Possui referência visual própria"
                            >
                              <Paperclip size={9} />
                            </span>
                          )}
                        </div>
                      );
                    }

                    return (
                      <button
                        key={ann.id}
                        type="button"
                        onPointerDown={(e) => handlePinPointerDown(e, ann)}
                        onClick={(e) => {
                          if (isSpaceHeldRef.current) return;
                          e.stopPropagation();
                          setActiveAnnotationId(ann.id);
                        }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full text-[11px] font-mono font-bold text-white border-2 border-white shadow-lg flex items-center justify-center transition-transform ${
                          isSpaceHeld ? "pointer-events-none" : "cursor-grab active:cursor-grabbing"
                        } ${
                          isPreserve ? "bg-emerald-600" : isIncomplete ? "bg-amber-600" : "bg-[#2379d8]"
                        } ${isActive ? "scale-115 ring-2 ring-[#D4AF37]" : "hover:scale-110"} ${
                          hasConflict ? "ring-2 ring-amber-400" : ""
                        }`}
                        style={{
                          left: `${renderX * 100}%`,
                          top: `${renderY * 100}%`,
                        }}
                        title={`#${num} [${isPreserve ? "PRESERVAR" : "ALTERAR"}] (${formatAnnotationCoords(ann)}) — Arraste para mover`}
                      >
                        {num}
                        {ann.referenceImage && (
                          <span
                            className="absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full bg-[#D4AF37] text-black flex items-center justify-center shadow"
                            title="Possui referência visual própria"
                          >
                            <Paperclip size={8} />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : baseUrl ? (
                <div className="m-auto flex flex-col items-center gap-2 text-zinc-400 text-xs font-mono">
                  <Loader2 size={20} className="animate-spin text-[#D4AF37]" />
                  <span>Carregando imagem-base...</span>
                </div>
              ) : (
                <div className="m-auto flex flex-col items-center justify-center p-8 text-center text-zinc-500 space-y-2 max-w-md">
                  <ImageIcon size={32} className="opacity-30 text-[#D4AF37]" />
                  <p className="text-xs font-mono uppercase tracking-wider text-zinc-400 font-bold">
                    Sem imagem ativa ainda
                  </p>
                  <p className="text-[11px] text-zinc-500 leading-relaxed">
                    Use o chat abaixo (com ou sem referências visuais) para gerar o primeiro candidato desta cena. Assim que houver imagem, você também poderá marcar pontos e áreas diretamente sobre ela.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Right Sidebar: Annotations List & Round History */}
          <div className="w-full lg:w-[375px] xl:w-[415px] shrink-0 bg-[#121212] flex flex-col min-h-0 overflow-hidden">
            <div className="px-3 py-2 border-b border-zinc-800/80 flex items-center justify-between gap-2 shrink-0 bg-[#151515]">
              <div className="flex items-center bg-black p-0.5 rounded border border-zinc-800 w-full">
                <button
                  type="button"
                  onClick={() => setRightPanelTab("markers")}
                  className={`flex-1 px-2 py-1 rounded text-[10px] font-mono uppercase font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                    rightPanelTab === "markers"
                      ? "bg-[#D4AF37] text-black"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  <Crosshair size={11} />
                  <span>Marcações ({annotations.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRightPanelTab("history")}
                  className={`flex-1 px-2 py-1 rounded text-[10px] font-mono uppercase font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                    rightPanelTab === "history"
                      ? "bg-[#D4AF37] text-black"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  <History size={11} />
                  <span>Histórico ({historyRounds.length})</span>
                </button>
              </div>
            </div>

            {rightPanelTab === "history" ? (
              <div className="flex-1 overflow-y-auto p-3 space-y-2.5 min-h-0">
                {historyRounds.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center p-5 text-zinc-500 space-y-2">
                    <History size={24} className="opacity-30 text-[#D4AF37]" />
                    <p className="text-[11px] font-mono text-zinc-400">Nenhuma rodada gerada ainda</p>
                    <p className="text-[10px] text-zinc-500 leading-relaxed">
                      Cada geração (pelo chat geral, marcações ou ambos) fica registrada aqui com seus parâmetros originais para comparar ou reeditar.
                    </p>
                  </div>
                ) : (
                  [...historyRounds].reverse().map((msg, idx) => {
                    const isActive = Boolean(msg.imageUrl && isSameImage(activeSceneImageUrl, msg.imageUrl));
                    const canReedit = Boolean(
                      msg.baseImageUrl &&
                        ((msg.annotationsUsed && msg.annotationsUsed.length > 0) ||
                          msg.generalPromptUsed ||
                          (msg.generalReferencesUsed && msg.generalReferencesUsed.length > 0))
                    );
                    return (
                      <div
                        key={`${msg.id || "hist"}-${idx}`}
                        className="rounded-lg border border-zinc-800 bg-[#171717] p-2.5 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-1 text-[9px] font-mono text-zinc-500">
                          <span className="truncate">
                            {msg.model ? formatModelDisplayLabel(msg.model, openAiDalleModel).display : "IA"} ·{" "}
                            {msg.timestamp}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {msg.annotationsUsed && msg.annotationsUsed.length > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-950/60 border border-blue-800/50 text-blue-300 text-[8px]">
                                {msg.annotationsUsed.length} marc.
                              </span>
                            )}
                            {msg.generalReferencesUsed && msg.generalReferencesUsed.length > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-300 text-[8px]">
                                {msg.generalReferencesUsed.length} ref.
                              </span>
                            )}
                          </div>
                        </div>

                        {msg.generalPromptUsed ? (
                          <p className="text-[11px] text-zinc-200 leading-snug line-clamp-3">
                            “{msg.generalPromptUsed}”
                          </p>
                        ) : msg.text ? (
                          <p className="text-[10px] text-zinc-400 leading-snug line-clamp-2">{msg.text}</p>
                        ) : null}

                        {msg.reasoning && (
                          <div className="text-[9px] font-mono italic text-zinc-400 bg-black/50 p-1.5 rounded border border-zinc-800/80 flex items-start gap-1">
                            <Cpu size={10} className="text-[#D4AF37] shrink-0 mt-0.5" />
                            <span className="line-clamp-3">{msg.reasoning}</span>
                          </div>
                        )}

                        {msg.imageUrl && (
                          <div className="space-y-1.5">
                            <div
                              onClick={() => onZoomImage?.(msg.imageUrl!)}
                              className="relative aspect-[16/9] w-full rounded overflow-hidden border border-zinc-800 bg-black cursor-pointer"
                              title="Clique para ampliar"
                            >
                              <ReferenceThumbnail
                                url={msg.imageUrl}
                                alt="Resultado da rodada"
                                className="w-full h-full object-contain"
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-1">
                              <button
                                type="button"
                                disabled={isActive}
                                onClick={() => activateVersion({ id: msg.id, url: msg.imageUrl!, baseImageUrl: msg.baseImageUrl, timestamp: msg.timestamp, model: msg.model, prompt: msg.promptUsed, description: msg.descriptionUsed, assetRefsUsed: msg.assetRefsUsed })}
                                className={`py-1 px-1.5 rounded text-[9px] font-mono uppercase font-bold flex items-center justify-center gap-1 transition-all ${
                                  isActive
                                    ? "bg-emerald-950/50 text-emerald-400 border border-emerald-800 cursor-default"
                                    : "bg-[#D4AF37] hover:bg-white text-black cursor-pointer"
                                }`}
                              >
                                <Check size={10} />
                                <span>{isActive ? "Ativa na cena" : "Usar na Cena"}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCompareHistoryRound(msg)}
                                className="py-1 px-1.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[9px] font-mono uppercase font-bold cursor-pointer"
                              >
                                ⇄ Comparar
                              </button>
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  selectBackground(msg.imageUrl!);
                                  setRightPanelTab("markers");
                                }}
                                className="flex-1 py-1 px-1.5 rounded bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white text-[9px] font-mono uppercase cursor-pointer"
                              >
                                🎯 Marcar esta
                              </button>
                              {canReedit && (
                                <button
                                  type="button"
                                  onClick={() => handleReeditHistoryRound(msg)}
                                  className="flex-1 py-1 px-1.5 rounded bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 hover:border-[#D4AF37]/50 text-zinc-300 hover:text-[#D4AF37] text-[9px] font-mono uppercase cursor-pointer"
                                  title="Restaura base, marcações, referências, pedido geral e opção 'Preservar o restante' originais"
                                >
                                  ↺ Reeditar rodada
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              /* Marker Instructions with Compact Square Reference to the LEFT of Each Instruction */
              <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                {contradictions.length > 0 && (
                  <div className="mx-3 mt-2 p-2 rounded bg-amber-950/60 border border-amber-500/60 text-[10px] text-amber-200 space-y-1.5 shrink-0">
                    <div className="flex items-center gap-1.5 font-mono uppercase font-bold text-amber-300">
                      <AlertTriangle size={12} />
                      <span>Atenção — contradições / precedência</span>
                    </div>
                    {contradictions.map((c, idx) => (
                      <div key={idx} className="leading-snug flex flex-col gap-1">
                        <p>• {c.message}</p>
                        {c.kind === "global-vs-preserve-rest" && (
                          <button
                            type="button"
                            onClick={() =>
                              commitStructuralDraft((cur) => ({ ...cur, preserveRest: false }))
                            }
                            className="self-start px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/50 text-amber-100 text-[9px] font-mono uppercase cursor-pointer"
                          >
                            Desmarcar “Preservar todo o restante”
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {incompleteChanges.length > 0 && (
                  <div className="mx-3 mt-2 p-2 rounded bg-rose-950/50 border border-rose-500/50 text-[10px] text-rose-200 shrink-0">
                    <strong>{incompleteChanges.length} marcação(ões) “Alterar” sem instrução.</strong> Descreva a alteração desejada antes de gerar.
                  </div>
                )}

                <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-0">
                  {annotations.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center p-4 text-zinc-500 space-y-2">
                      <Crosshair size={24} className="opacity-30 text-[#D4AF37]" />
                      <p className="text-[11px] font-mono text-zinc-400">
                        Nenhuma marcação local (opcional)
                      </p>
                      <p className="text-[10px] text-zinc-500 leading-relaxed">
                        Clique na imagem para adicionar <strong>Pontos</strong> ou arraste com <strong>Área</strong> — ou envie um pedido geral diretamente no chat abaixo (<kbd className="px-1 bg-zinc-900 rounded border border-zinc-700">Ctrl+Enter</kbd>).
                        <br />
                        <span className="text-blue-400">Azul = Alterar</span> ·{" "}
                        <span className="text-emerald-400">Verde = Preservar</span> (sempre vence).
                      </p>
                    </div>
                  ) : (
                    annotations.map((ann, idx) => {
                      const num = idx + 1;
                      const isPreserve = ann.intent === "preserve";
                      const isActive = activeAnnotationId === ann.id;
                      const isIncomplete = ann.intent === "change" && !ann.text.trim();
                      const hasConflict = conflictChangeIds.has(ann.id) || conflictPreserveIds.has(ann.id);
                      const isDragOver = dragOverMarkerId === ann.id;
                      const isPasteFocused = pasteTarget?.kind === "marker" && pasteTarget.markerId === ann.id;

                      return (
                        <div
                          key={ann.id}
                          onClick={() => setActiveAnnotationId(ann.id)}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDragOverMarkerId(ann.id);
                          }}
                          onDragLeave={(e) => {
                            e.stopPropagation();
                            if (dragOverMarkerId === ann.id) setDragOverMarkerId(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDragOverMarkerId(null);
                            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                              void setMarkerReferenceFile(ann.id, e.dataTransfer.files[0]);
                            }
                          }}
                          className={`rounded-lg border p-2 transition-all space-y-1.5 ${
                            isDragOver
                              ? "border-[#D4AF37] bg-[#D4AF37]/10 ring-1 ring-[#D4AF37]"
                              : isIncomplete
                              ? "border-amber-500/70 bg-amber-950/20"
                              : isActive
                              ? "border-[#D4AF37]/70 bg-[#1a1a1a]"
                              : "border-zinc-800 bg-[#151515]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`w-5 h-5 rounded-full text-[10px] font-mono font-bold text-white flex items-center justify-center shrink-0 ${
                                  isPreserve ? "bg-emerald-600" : "bg-[#2379d8]"
                                }`}
                              >
                                {num}
                              </span>
                              <span className="text-[9px] font-mono text-zinc-400 truncate">
                                {ann.kind === "area" ? "Área" : "Ponto"} · {formatAnnotationCoords(ann)}
                              </span>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextIntent: VisualAnnotationIntent = isPreserve ? "change" : "preserve";
                                  commitStructuralDraft(
                                    (cur) => ({
                                      ...cur,
                                      annotations: cur.annotations.map((a) =>
                                        a.id === ann.id
                                          ? {
                                              ...a,
                                              intent: nextIntent,
                                              text:
                                                nextIntent === "preserve" && !a.text.trim()
                                                  ? "Preservar esta região intacta"
                                                  : a.text,
                                            }
                                          : a
                                      ),
                                    }),
                                    { pushAnnotationUndo: true }
                                  );
                                }}
                                className={`px-1.5 py-0.5 rounded text-[8.5px] font-mono uppercase font-bold border cursor-pointer ${
                                  isPreserve
                                    ? "bg-emerald-950/70 text-emerald-300 border-emerald-700/70"
                                    : "bg-blue-950/70 text-blue-300 border-blue-700/70"
                                }`}
                                title="Alternar entre Alterar e Preservar"
                              >
                                {isPreserve ? "Preservar" : "Alterar"}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  commitStructuralDraft(
                                    (cur) => ({
                                      ...cur,
                                      annotations: cur.annotations.filter((a) => a.id !== ann.id),
                                    }),
                                    { pushAnnotationUndo: true }
                                  );
                                  if (activeAnnotationId === ann.id) setActiveAnnotationId(null);
                                  if (isPasteFocused) setPasteTarget(null);
                                }}
                                className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                title="Remover marcação"
                              >
                                <Trash2 size={11} />
                              </button>
                            </div>
                          </div>

                          {/* Instruction text first; dedicated reference square on the right. */}
                          <div className="flex items-stretch gap-2">
                            <input
                              ref={(el) => {
                                markerRefInputsRef.current[ann.id] = el;
                              }}
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) void setMarkerReferenceFile(ann.id, file);
                                e.target.value = "";
                              }}
                            />

                            <textarea
                              ref={(el) => {
                                commentRefs.current[ann.id] = el;
                              }}
                              rows={2}
                              value={ann.text}
                              data-marker-input={ann.id}
                              onFocus={() => setPasteTarget(null)}
                              onKeyDown={handleStudioTextareaKeyDown}
                              onChange={(e) => {
                                const val = e.target.value;
                                updateLocalDraftDebounced(
                                  (cur) => ({
                                    ...cur,
                                    annotations: cur.annotations.map((a) =>
                                      a.id === ann.id ? { ...a, text: val } : a
                                    ),
                                  }),
                                  true
                                );
                              }}
                              placeholder={
                                isPreserve
                                  ? "Preservar rosto, expressão... (Ctrl+Enter gera)"
                                  : "Descreva a alteração... (Ctrl+Enter gera)"
                              }
                              className="flex-1 min-w-0 min-h-[56px] bg-black border border-zinc-800 rounded px-2 py-1.5 text-[11px] text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-[#D4AF37]/60 resize-y leading-snug"
                            />

                            {/* Compact per-marker reference square (accepts 1 image; click selects for Ctrl+V) */}
                            <div
                              tabIndex={0}
                              role="button"
                              data-marker-ref-square={ann.id}
                              data-paste-selected={isPasteFocused ? "true" : "false"}
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveAnnotationId(ann.id);
                                setPasteTarget({ kind: "marker", markerId: ann.id });
                                (e.currentTarget as HTMLElement).focus();
                              }}
                              onFocus={() => setPasteTarget({ kind: "marker", markerId: ann.id })}
                              className={`relative w-14 h-14 shrink-0 rounded border transition-all overflow-hidden flex items-center justify-center cursor-pointer outline-none select-none ${
                                isPasteFocused
                                  ? "border-[#D4AF37] ring-2 ring-[#D4AF37]/70 bg-[#D4AF37]/10"
                                  : ann.referenceImage
                                  ? "border-zinc-700 bg-black hover:border-[#D4AF37]/70"
                                  : "border-dashed border-zinc-700 bg-black/60 hover:border-zinc-500 text-zinc-500 hover:text-zinc-300"
                              }`}
                              title={
                                isPasteFocused
                                  ? `Destino Ctrl+V ativo para marcação #${num} — cole uma imagem (substitui anterior), arraste ou clique no botão de arquivo`
                                  : `Referência exclusiva da marcação #${num}: clique para ativar Ctrl+V, arraste uma imagem ou use o botão de arquivo`
                              }
                            >
                              {ann.referenceImage ? (
                                <>
                                  <ReferenceThumbnail
                                    url={ann.referenceImage.url}
                                    alt={`Ref #${num}`}
                                    className="w-full h-full object-cover"
                                  />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      removeMarkerReference(ann.id);
                                    }}
                                    className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/85 hover:bg-rose-700 text-white flex items-center justify-center cursor-pointer"
                                    title="Remover referência desta marcação"
                                    aria-label={`Remover referência da marcação ${num}`}
                                  >
                                    <X size={10} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      markerRefInputsRef.current[ann.id]?.click();
                                    }}
                                    className="absolute bottom-0.5 left-0.5 w-5 h-5 rounded bg-black/85 hover:bg-[#D4AF37] text-zinc-200 hover:text-black flex items-center justify-center cursor-pointer"
                                    title="Escolher arquivo para substituir referência"
                                    aria-label={`Substituir referência da marcação ${num}`}
                                  >
                                    <FolderOpen size={10} />
                                  </button>
                                </>
                              ) : (
                                <>
                                  <div className="flex flex-col items-center justify-center pointer-events-none -mt-2.5">
                                    <Paperclip size={12} />
                                    <span className="text-[8px] font-mono uppercase mt-0.5 leading-none">
                                      {isPasteFocused ? "Ctrl+V" : `Ref #${num}`}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      markerRefInputsRef.current[ann.id]?.click();
                                    }}
                                    className="absolute bottom-0.5 right-0.5 w-5 h-5 rounded bg-zinc-900/90 hover:bg-[#D4AF37] text-zinc-300 hover:text-black border border-zinc-700 flex items-center justify-center cursor-pointer"
                                    title="Escolher arquivo de imagem"
                                    aria-label={`Escolher referência da marcação ${num}`}
                                  >
                                    <Plus size={10} />
                                  </button>
                                </>
                              )}
                            </div>

                          </div>

                          {isIncomplete && (
                            <span className="block text-[9px] font-mono text-amber-400">
                              Incompleta: informe o que alterar nesta marcação.
                            </span>
                          )}
                          {hasConflict && (
                            <span className="block text-[9px] font-mono text-amber-300">
                              Sobreposição detectada: PRESERVAR prevalece.
                            </span>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Preserve Rest + Honest Caveat + Collapsible Prompt Preview */}
                <div className="px-3 py-2 border-t border-zinc-800/80 bg-[#141414] space-y-1.5 shrink-0">
                  <label className="flex items-start gap-2 cursor-pointer text-[10.5px] text-zinc-300 select-none">
                    <input
                      type="checkbox"
                      checked={preserveRest}
                      onChange={(e) =>
                        commitStructuralDraft((cur) => ({ ...cur, preserveRest: e.target.checked }))
                      }
                      className="mt-0.5 accent-[#D4AF37]"
                    />
                    <span className="leading-snug">
                      Preservar todo o restante da imagem{" "}
                      <span className="text-[9px] text-zinc-500">
                        (a IA não garante preservação pixel a pixel)
                      </span>
                    </span>
                  </label>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowPromptPreview((v) => !v)}
                      className="text-[9px] font-mono uppercase text-zinc-400 hover:text-zinc-200 flex items-center gap-1 cursor-pointer"
                    >
                      {showPromptPreview ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      <span>Prévia do prompt unificado</span>
                    </button>
                    {generatedPrompt && (
                      <button
                        type="button"
                        onClick={() => void handleCopyPrompt()}
                        className="text-[9px] font-mono uppercase text-zinc-400 hover:text-[#D4AF37] flex items-center gap-1 cursor-pointer"
                      >
                        <Copy size={10} />
                        <span>Copiar</span>
                      </button>
                    )}
                  </div>

                  {showPromptPreview && (
                    <pre className="max-h-28 overflow-y-auto p-2 rounded bg-black border border-zinc-800 text-[9.5px] font-mono text-zinc-400 whitespace-pre-wrap leading-relaxed select-text">
                      {generatedPrompt || "(Adicione marcações ou escreva um pedido geral no chat abaixo)"}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Unified Bottom Chat & Compact Controls Dock (always visible in Editor view) */}
      {subView === "marker" && (
        <div className="border-t border-zinc-800 bg-[#121212] px-3.5 py-2 space-y-2 shrink-0">
          {/* Row 1: Compact Model Dropdowns ONLY (clean & tight; references live in the square beside the text!) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[9px] font-mono uppercase text-emerald-400 font-bold shrink-0">
                  Imagem:
                </span>
                <select
                  aria-label="Modelo de Imagem do Estúdio AI"
                  value={selectedImageModel}
                  onChange={(e) => onSelectImageModel(e.target.value)}
                  className="bg-black border border-zinc-700 hover:border-zinc-500 rounded px-2 py-1 text-[10px] font-mono text-zinc-200 focus:outline-none focus:border-[#D4AF37] cursor-pointer max-w-[200px]"
                >
                  {availableImageModels.map((m) => {
                    const { badge, display } = formatModelDisplayLabel(m, openAiDalleModel);
                    return (
                      <option key={m} value={m}>
                        {badge} {display}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[9px] font-mono uppercase text-[#D4AF37] font-bold shrink-0">
                  Prompt:
                </span>
                <select
                  aria-label="Modelo de Prompt do Estúdio AI"
                  value={selectedPromptModel}
                  onChange={(e) => onSelectPromptModel(e.target.value)}
                  className="bg-black border border-zinc-700 hover:border-zinc-500 rounded px-2 py-1 text-[10px] font-mono text-zinc-200 focus:outline-none focus:border-[#D4AF37] cursor-pointer max-w-[210px]"
                >
                  <option value="direct">⚡ Direto (Edição Visual)</option>
                  {availablePromptModels.map((m) => {
                    const { badge, display } = formatModelDisplayLabel(m, openAiModel);
                    return (
                      <option key={m} value={m}>
                        {badge} {display}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <span className="text-[9px] font-mono text-zinc-500">
              {pasteTarget
                ? pasteTarget.kind === "general"
                  ? "📋 Ctrl+V cola nas Referências Gerais"
                  : `📋 Ctrl+V cola na Marcação #${annotations.findIndex((a) => a.id === pasteTarget.markerId) + 1}`
                : "Ctrl+Enter gera · Enter quebra linha"}
            </span>
          </div>

          {!modelSupport.supported && (
            <div className="px-2.5 py-1.5 rounded bg-rose-950/60 border border-rose-700/60 text-[10px] text-rose-200">
              {modelSupport.reason}
            </div>
          )}

          {(generationError || statusMessage) && (
            <div
              className={`px-2.5 py-1 rounded text-[10px] font-mono ${
                generationError
                  ? "bg-rose-950/60 border border-rose-800 text-rose-200"
                  : "bg-zinc-900 border border-zinc-800 text-zinc-300"
              }`}
            >
              {generationError || statusMessage}
            </div>
          )}

          {/* Row 2: Compact Multi-Image Reference Square on LEFT + Main General Chat Textarea + Generate Button */}
          <div className="flex items-stretch gap-2 relative">
            <input
              ref={generalRefInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void addGeneralReferenceFiles(e.target.files);
                }
                e.target.value = "";
              }}
            />

            {/* General References Square (multiple images, thumbnail + counter, Ctrl+V paste target, expandable popover) */}
            <div className="relative shrink-0">
              <div
                tabIndex={0}
                role="button"
                data-general-ref-square="true"
                data-paste-selected={pasteTarget?.kind === "general" ? "true" : "false"}
                onClick={(e) => {
                  setPasteTarget({ kind: "general" });
                  (e.currentTarget as HTMLElement).focus();
                }}
                onFocus={() => setPasteTarget({ kind: "general" })}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingGeneralRef(true);
                }}
                onDragLeave={() => setIsDraggingGeneralRef(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingGeneralRef(false);
                  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    void addGeneralReferenceFiles(e.dataTransfer.files);
                  }
                }}
                className={`relative w-[60px] h-[60px] rounded border transition-all overflow-hidden flex items-center justify-center cursor-pointer outline-none select-none ${
                  isDraggingGeneralRef || pasteTarget?.kind === "general"
                    ? "border-[#D4AF37] ring-2 ring-[#D4AF37]/75 bg-[#D4AF37]/10"
                    : generalReferences.length > 0
                    ? "border-zinc-700 bg-black hover:border-[#D4AF37]/70"
                    : "border-dashed border-zinc-700 bg-black/60 hover:border-zinc-500 text-zinc-400 hover:text-zinc-200"
                }`}
                title={
                  pasteTarget?.kind === "general"
                    ? "Destino Ctrl+V ativo (Referências Gerais): cole imagens (acumula), arraste ou clique no botão +"
                    : "Referências Gerais (várias imagens): clique para ativar Ctrl+V, arraste imagens ou use o botão +"
                }
              >
                {generalReferences.length > 0 ? (
                  <>
                    <ReferenceThumbnail
                      url={generalReferences[generalReferences.length - 1].url}
                      alt="Referência geral"
                      className="w-full h-full object-cover"
                    />
                    {/* Counter badge: clicking expands the gallery popover to inspect & remove individually */}
                    <button
                      type="button"
                      data-general-refs-expand="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowGeneralRefsPopover((v) => !v);
                      }}
                      className="absolute top-0.5 left-0.5 px-1.5 py-0.5 rounded bg-[#D4AF37] hover:bg-white text-black text-[8.5px] font-mono font-bold shadow cursor-pointer"
                      title="Expandir para ver e remover referências gerais"
                    >
                      {generalReferences.length}
                    </button>
                  </>
                ) : (
                  <div className="flex flex-col items-center justify-center pointer-events-none text-center px-1">
                    <ImageIcon size={13} />
                    <span className="text-[7.5px] font-mono uppercase mt-0.5 leading-tight">
                      {pasteTarget?.kind === "general" ? "Ctrl+V" : "Refs"}
                    </span>
                  </div>
                )}

                {/* Small explicit file-picker button */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    generalRefInputRef.current?.click();
                  }}
                  className="absolute bottom-0.5 right-0.5 w-4 h-4 rounded bg-black/85 hover:bg-[#D4AF37] text-zinc-200 hover:text-black border border-zinc-700 flex items-center justify-center cursor-pointer"
                  title="Escolher arquivo(s) de referência geral"
                  aria-label="Escolher arquivos de referência geral"
                >
                  <Plus size={9} />
                </button>
              </div>

              {/* Expandable Popover listing all General References with individual remove */}
              {showGeneralRefsPopover && (
                <div
                  data-general-refs-popover="true"
                  className="absolute bottom-full left-0 mb-2 z-50 w-72 rounded-lg border border-[#D4AF37]/50 bg-[#141414] shadow-2xl p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between border-b border-zinc-800 pb-1">
                    <span className="text-[9.5px] font-mono uppercase font-bold text-[#D4AF37]">
                      Referências Gerais ({generalReferences.length})
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => generalRefInputRef.current?.click()}
                        className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-[#D4AF37] text-zinc-200 hover:text-black border border-zinc-700 text-[8.5px] font-mono uppercase cursor-pointer"
                      >
                        + Arquivo
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowGeneralRefsPopover(false)}
                        className="p-0.5 text-zinc-400 hover:text-white cursor-pointer"
                        aria-label="Fechar lista de referências gerais"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>

                  {generalReferences.length === 0 ? (
                    <p className="text-[10px] text-zinc-500 font-mono py-2 text-center">
                      Nenhuma referência geral. Cole com Ctrl+V ou arraste imagens no quadradinho.
                    </p>
                  ) : (
                    <div className="grid grid-cols-4 gap-1.5 max-h-40 overflow-y-auto">
                      {generalReferences.map((ref, rIdx) => (
                        <div
                          key={ref.id}
                          className="relative group aspect-square rounded overflow-hidden border border-zinc-700 bg-black"
                          title={ref.name || `Referência geral #${rIdx + 1}`}
                        >
                          <ReferenceThumbnail
                            url={ref.url}
                            alt={ref.name || `Ref ${rIdx + 1}`}
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute bottom-0 left-0 px-1 bg-black/80 text-[7.5px] font-mono text-zinc-200">
                            #{rIdx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeGeneralReference(ref.id)}
                            className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-rose-900/95 hover:bg-rose-700 text-white flex items-center justify-center cursor-pointer"
                            title="Remover esta referência"
                            aria-label={`Remover referência geral ${rIdx + 1}`}
                          >
                            <X size={9} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* General Chat Textarea (Ctrl+Enter generates, Enter inserts newline) */}
            <textarea
              rows={2}
              data-studio-general-chat="true"
              value={generalPrompt}
              onFocus={() => setPasteTarget(null)}
              onKeyDown={handleStudioTextareaKeyDown}
              onChange={(e) => {
                const val = e.target.value;
                updateLocalDraftDebounced((cur) => ({ ...cur, generalPrompt: val }));
              }}
              placeholder={
                annotations.length > 0
                  ? "Pedido geral (opcional junto às marcações): mude iluminação, cenário ou estilo... (Ctrl+Enter gera · Enter quebra linha)"
                  : "Descreva mudanças gerais na cena (composição, iluminação, cenário, estilo)... (Ctrl+Enter gera · Enter quebra linha)"
              }
              className="flex-1 min-h-[60px] bg-black border border-zinc-800 rounded px-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#D4AF37]/60 resize-none font-sans leading-relaxed"
            />

            <button
              type="button"
              disabled={!canGenerate}
              onClick={() => void handleTriggerGeneration()}
              className="px-4 py-2 bg-[#D4AF37] hover:bg-white text-black font-mono text-[10px] uppercase tracking-wider font-bold rounded flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed transition-all shadow-md shrink-0 min-w-[140px]"
              title="Enviar pedido unificado (Ctrl+Enter). O resultado abre no comparador sem sobrescrever a cartela."
            >
              {isBusy ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>{isPreparing ? "Preparando..." : "Gerando..."}</span>
                </>
              ) : (
                <>
                  <Send size={13} />
                  <span>Gerar Candidato</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
