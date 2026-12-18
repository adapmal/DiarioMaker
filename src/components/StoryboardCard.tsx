import { sceneDisplayNumber } from "../lib/sceneNumber";
import React, { useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { StoryboardScene, StylePreference, ConnectionGroup, ArtisticStyle, StudioChatMessage, VisualAnnotation, VisualMarkerDraft, VisualStudioAttempt } from "../types";
import { getCachedImage } from "../lib/cacheStore";
import { downloadSingleImageFile, isSameImage } from "../lib/imageUtils";
import { formatModelDisplayLabel } from "../lib/modelLabel";
import { secondsToSMPTE, formatDuration, formatShortTimecode, parseShortTimecode } from "../lib/timecodeUtils";
import { resolvePromptModelRouting } from "../lib/batchGenerationUtils";
import { createCleanMarkerDraft } from "../lib/visualAnnotations";
import StudioVisualMarker, { type UnifiedStudioGeneratePayload } from "./StudioVisualMarker";
import SceneAssetInstructions from "./SceneAssetInstructions";
import SaveImageToLibrary from "./SaveImageToLibrary";
import type { LocalLibraryEntry, SceneAssetRef, LibraryState, LibraryImage } from "../lib/libraryTypes";
import { appendAssetContinuity } from "../lib/sceneAssets";
import {
  buildGroupContinuityContext,
  getSceneGroupIds,
  resolveGroupInheritedAssetRefs,
  sanitizeAssetRefsForHistory,
  type ConnectedSceneLink,
} from "../lib/sceneConnections";
import { createGuidelinesSyncSession, decideGuidelinesSyncCommit, setGuidelinesSessionFocus } from "../lib/mentionHistory";
import { cacheAssetImage, imageDataUrl, prepareSceneAssets, requestAssetRefs } from "../lib/assetImages";
import { libraryRequest } from "../lib/useLibrary";
import {
  reconcileManualEditSession,
  resolveEditSessionConflicts,
  computeSplitNarrationParts,
  hasOpenTopModal,
  shouldCommitOnOutsidePointerDown,
  shouldCancelEditOnEscape,
  type ManualEditDraft,
  type ManualEditField,
  type EditSessionConflict,
  type ConflictResolutionChoice,
  type SplitDraftEdits,
  type MergeDraftEdits,
} from "../lib/editSessionUtils";
import { 
  Scissors, 
  ChevronUp, 
  ChevronDown, 
  Trash2, 
  Sparkles, 
  Merge, 
  Save, 
  Edit3, 
  Image as ImageIcon,
  MessageSquare,
  RefreshCw,
  Clock,
  Maximize2,
  X,
  Cpu,
  Layers,
  Check,
  ExternalLink,
  Sliders,
  AlertCircle,
  AlertTriangle,
  Loader2,
  Crosshair,
  Upload,
  Download,
  Copy,
  Volume2,
  Play,
  Pause,
  Send,
  Link,
  RotateCcw,
  Link as LinkIcon,
  Unlink
} from "lucide-react";
import { resizeAndCompressImage } from "../utils";

const getLetterFromIndex = (index: number): string => String.fromCharCode(65 + (index % 26));

const formatModelDisplayName = (name: string): string => {
  if (!name) return "";
  let clean = name.replace(/^ollama:/i, "");
  if (clean.includes("/")) {
    clean = clean.split("/").pop() || clean;
  }
  if (clean.length > 18) {
    return clean.slice(0, 15) + "...";
  }
  return clean;
};

interface StoryboardCardProps {
  key?: string;
  scene: StoryboardScene;
  index: number;
  totalScenes: number;
  onUpdate: (
    id: string,
    fields: Partial<StoryboardScene>,
    isEventAutosaveTrigger?: boolean,
    versionMetadata?: { prompt?: string; assetRefsUsed?: SceneAssetRef[]; baseImageUrl?: string },
    options?: { skipHistory?: boolean }
  ) => void;
  onSplit: (index: number, splitText1: string, splitText2: string, draftEdits?: SplitDraftEdits) => void;
  onMerge: (index: number, draftEdits?: MergeDraftEdits) => void;
  onRegenerate: (index: number, andGenerateImage?: boolean) => void;
  onDelete: (index: number) => void;
  onMoveUp: (index: number) => void;
  onMoveDown: (index: number) => void;
  isRegenerating: boolean;
  isQueued?: boolean;
  isStudioOpen?: boolean;
  onOpenStudio?: () => void;
  onCloseStudio?: () => void;
  stylePreference: StylePreference;
  customApiKey?: string;
  openAiKey?: string;
  openAiDalleModel?: string;
  useOpenAiForPrompts?: boolean;
  openAiModel?: string;
  onCancelRender?: (id: string) => void;
  consecutiveNumbering?: boolean;
  onToggleConsecutiveNumbering?: (value: boolean) => void;
  connectionGroups?: ConnectionGroup[];
  connectedScenes?: StoryboardScene[];
  connectedSceneLinks?: ConnectedSceneLink<StoryboardScene>[];
  onOpenConnectionForGroup?: (groupId: string, sceneId: string) => void;
  availableModels?: { gemini?: { text?: string[]; image?: string[] }; openai?: { text?: string[]; image?: string[] } };
  ollamaModels?: string[];
  enabledPromptModels?: string[];
  enabledImageModels?: string[];
  audioNarrationUrl?: string;
  artisticStyles?: ArtisticStyle[];
  libraryEntries?: LocalLibraryEntry[];
  onLibrarySaved?: () => Promise<void>;
  fps?: number;
  isMarkerGenerating?: boolean;
  markerError?: string;
  onUpdateMarkerDraft?: (sceneId: string, draft: VisualMarkerDraft | undefined) => void;
  onRunVisualMarker?: (
    sceneId: string,
    payload: UnifiedStudioGeneratePayload
  ) => Promise<void> | void;
  onApplyMarkerCandidate?: (sceneId: string, explicitAttempt?: VisualStudioAttempt, latestDraft?: VisualMarkerDraft) => void;
  onContinueEditingMarkerCandidate?: (sceneId: string) => void;
  onDismissStudioDraft?: (sceneId: string, latestDraft?: VisualMarkerDraft) => void;
}

function appendRetryParam(url: string): string {
  if (!url || url.startsWith("data:") || url.startsWith("blob:")) return url;
  const cleanUrl = url.replace(/([?&])retry=\d+(&|$)/, (_, sep, trailing) => (trailing ? sep : "")).replace(/[?&]$/, "");
  const separator = cleanUrl.includes("?") ? "&" : "?";
  return `${cleanUrl}${separator}retry=${Date.now()}`;
}

function ResilientImage({
  url,
  alt,
  className,
  loading = "lazy",
}: {
  url: string;
  alt: string;
  className?: string;
  loading?: "lazy" | "eager";
}) {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(url && url.startsWith("idb://") ? null : url);
  const [renderSrc, setRenderSrc] = useState<string | null>(url && url.startsWith("idb://") ? null : url);
  const retryCountRef = useRef(0);
  const hasErrorRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let isMounted = true;
    retryCountRef.current = 0;
    hasErrorRef.current = false;
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);

    if (url && url.startsWith("idb://")) {
      const key = url.replace("idb://", "");
      getCachedImage(key).then((realData) => {
        if (isMounted) {
          setResolvedUrl(realData);
          setRenderSrc(realData);
        }
      });
    } else {
      setResolvedUrl(url);
      setRenderSrc(url);
    }
    return () => {
      isMounted = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, [url]);

  useEffect(() => {
    const onReconnected = () => {
      if (hasErrorRef.current && resolvedUrl && !resolvedUrl.startsWith("data:")) {
        retryCountRef.current = 0;
        hasErrorRef.current = false;
        setRenderSrc(appendRetryParam(resolvedUrl));
      }
    };
    window.addEventListener("diariomaker-server-reconnected", onReconnected);
    return () => window.removeEventListener("diariomaker-server-reconnected", onReconnected);
  }, [resolvedUrl]);

  if (!renderSrc) {
    return <div className="w-full h-full bg-zinc-900 animate-pulse" />;
  }

  const retryDelays = [800, 2000, 4000, 8000];

  return (
    <img
      src={renderSrc}
      alt={alt}
      className={className}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={() => {
        hasErrorRef.current = false;
        retryCountRef.current = 0;
      }}
      onError={() => {
        hasErrorRef.current = true;
        if (!resolvedUrl || resolvedUrl.startsWith("data:")) return;
        const attempt = retryCountRef.current;
        if (attempt < retryDelays.length) {
          retryCountRef.current = attempt + 1;
          if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
          retryTimerRef.current = setTimeout(() => {
            setRenderSrc(appendRetryParam(resolvedUrl));
          }, retryDelays[attempt]);
        }
      }}
    />
  );
}

function VersionThumbnailImg({ url, alt }: { url: string; alt: string }) {
  return <ResilientImage url={url} alt={alt} className="w-full h-full object-cover" loading="lazy" />;
}

function StoryboardCardComponent({
  scene,
  index,
  totalScenes,
  onUpdate,
  onSplit,
  onMerge,
  onRegenerate,
  onDelete,
  onMoveUp,
  onMoveDown,
  isRegenerating,
  isQueued = false,
  isStudioOpen = false,
  onOpenStudio,
  onCloseStudio,
  stylePreference,
  customApiKey,
  openAiKey,
  openAiDalleModel,
  useOpenAiForPrompts = false,
  openAiModel,
  onCancelRender,
  consecutiveNumbering = true,
  onToggleConsecutiveNumbering,
  connectionGroups = [],
  connectedScenes = [],
  connectedSceneLinks,
  onOpenConnectionForGroup,
  availableModels = { gemini: { text: [], image: [] }, openai: { text: [], image: [] } },
  ollamaModels = [],
  enabledPromptModels = ["gemini-3.5-flash", "gemini-2.5-flash", "gemini-1.5-pro", "gpt-4o-mini", "gpt-4o"],
  enabledImageModels = ["nano_banana", "nano_banana_pro", "nano_banana_2", "chatgpt_dalle3"],
  audioNarrationUrl,
  artisticStyles = [],
  libraryEntries = [],
  onLibrarySaved,
  fps = 24,
  isMarkerGenerating = false,
  markerError,
  onUpdateMarkerDraft,
  onRunVisualMarker,
  onApplyMarkerCandidate,
  onContinueEditingMarkerCandidate,
  onDismissStudioDraft,
}: StoryboardCardProps) {
  const narrationRef = useRef<HTMLTextAreaElement>(null);
  const editSessionRef = useRef<HTMLDivElement>(null);
  const lastNarrationCursorRef = useRef<number | null>(null);
  const [isManualEditing, setIsManualEditing] = useState(false);
  const isManualEditingRef = useRef(false);
  const editBaselineRef = useRef<ManualEditDraft>({ text: scene.text, description: scene.description, prompt: scene.prompt });
  const [editConflicts, setEditConflicts] = useState<EditSessionConflict[]>([]);
  const [editConflictChoices, setEditConflictChoices] = useState<Partial<Record<ManualEditField, ConflictResolutionChoice>>>({});
  const [copied, setCopied] = useState(false);
  const [promptInputCopied, setPromptInputCopied] = useState(false);

  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);

  const handlePlayAudioSnippet = () => {
    if (!audioNarrationUrl) return;

    // 1. Stop any currently playing audio globally
    if ((window as any)._currentStoryboardAudio) {
      try {
        (window as any)._currentStoryboardAudio.pause();
        (window as any)._currentStoryboardAudio.ontimeupdate = null;
        (window as any)._currentStoryboardAudio.oncanplay = null;
      } catch (_) {}
      (window as any)._currentStoryboardAudio = null;
    }

    if (isPlayingAudio) {
      setIsPlayingAudio(false);
      return;
    }

    const playStart = Math.max(0, scene.startTime ?? 0);
    const playEnd = (scene.endTime !== undefined && scene.endTime > playStart) 
      ? scene.endTime 
      : (playStart + (scene.duration || 3));

    const audio = new Audio(audioNarrationUrl);
    (window as any)._currentStoryboardAudio = audio;
    audioPlayerRef.current = audio;
    setIsPlayingAudio(true);

    let rafId: number;
    let hasStarted = false;

    const checkTime = () => {
      if (!audioPlayerRef.current) return; // Component unmounted or stopped
      
      if (audio.currentTime >= playEnd) {
        audio.pause();
        setIsPlayingAudio(false);
        audioPlayerRef.current = null;
        if ((window as any)._currentStoryboardAudio === audio) {
          (window as any)._currentStoryboardAudio = null;
        }
        cancelAnimationFrame(rafId);
        return;
      }
      rafId = requestAnimationFrame(checkTime);
    };

    const applyStartAndPlay = () => {
      if (hasStarted) return;
      hasStarted = true;
      try {
        audio.currentTime = playStart;
      } catch (err) {
        console.warn("Audio seek error:", err);
      }
      audio.play().then(() => {
        rafId = requestAnimationFrame(checkTime);
      }).catch(err => {
        console.error("Erro ao reproduzir áudio:", err);
        setIsPlayingAudio(false);
      });
    };

    audio.oncanplay = () => applyStartAndPlay();
    audio.onloadeddata = () => applyStartAndPlay();
    audio.onloadedmetadata = () => applyStartAndPlay();

    audio.onended = () => {
      setIsPlayingAudio(false);
      audioPlayerRef.current = null;
      if ((window as any)._currentStoryboardAudio === audio) {
        (window as any)._currentStoryboardAudio = null;
      }
    };

    if (audio.readyState >= 2) {
      applyStartAndPlay();
    }
  };

  const sceneNumText = sceneDisplayNumber(scene, index, consecutiveNumbering);
  
  // Local state for interactive editing to prevent constant parent state writes
  const [localText, setLocalText] = useState(scene.text);
  const [localDescription, setLocalDescription] = useState(scene.description);
  const [localPrompt, setLocalPrompt] = useState(scene.prompt);
  const localTextRef = useRef(scene.text);
  const localDescriptionRef = useRef(scene.description);
  const localPromptRef = useRef(scene.prompt);

  const updateLocalText = (val: string) => {
    localTextRef.current = val;
    setLocalText(val);
  };
  const updateLocalDescription = (val: string) => {
    localDescriptionRef.current = val;
    setLocalDescription(val);
  };
  const updateLocalPrompt = (val: string) => {
    localPromptRef.current = val;
    setLocalPrompt(val);
  };

  // New scene-specific parameters (independent of the manual narration/description/prompt edit session)
  const [localGuidelines, setLocalGuidelines] = useState(scene.generationGuidelines || "");
  const [assetPanelRequest, setAssetPanelRequest] = useState(0);
  const guidelinesSyncSessionRef = useRef(createGuidelinesSyncSession(scene.generationGuidelines || "", scene.assetRefs || []));
  const commitSceneAssets = (text: string, refs: SceneAssetRef[], options?: { skipHistory?: boolean }) => {
    if (guidelinesSyncTimerRef.current) {
      clearTimeout(guidelinesSyncTimerRef.current);
      guidelinesSyncTimerRef.current = undefined;
    }
    setLocalGuidelines(text);
    const decision = decideGuidelinesSyncCommit(guidelinesSyncSessionRef.current, text, refs, options?.skipHistory);
    if (decision.shouldUpdate) {
      onUpdate(scene.id, { generationGuidelines: text, assetRefs: refs }, false, undefined, decision.skipHistory ? { skipHistory: true } : undefined);
    }
  };
  const saveSceneAssetToLibrary = async (ref: SceneAssetRef, suppliedName?: string) => {
    const name = suppliedName || window.prompt("Nome do novo verbete no acervo", `${ref.name} — cena ${scene.sceneNumber || index + 1}`)?.trim();
    if (!name) throw new Error("Criação cancelada.");
    if (ref.referenceImages.length + ref.overrides.referenceImages.length > 12) throw new Error("Selecione até 12 referências nesta cópia antes de salvar o novo verbete.");
    const images: LibraryImage[] = [];
    for (const image of [...ref.referenceImages, ...ref.overrides.referenceImages]) {
      const uploaded = await libraryRequest<{ path: string }>("/images", { dataUrl: await imageDataUrl(image.url) });
      images.push({ id: crypto.randomUUID(), name: image.name || "Referência da cena", purpose: image.purpose || "general", path: uploaded.path });
    }
    const version = ref.versionName ? { id: crypto.randomUUID(), name: ref.versionName, description: [ref.versionDescription, ref.overrides.instructions].filter(Boolean).join("\n"), keywords: [], referenceImages: images } : null;
    const entry = { id: crypto.randomUUID(), kind: ref.kind, name, description: [ref.description, !version ? ref.overrides.instructions : ""].filter(Boolean).join("\n"), keywords: [],
      versions: version ? [version] : [], ...(version ? { defaultVersionId: version.id } : { referenceImages: images }) };
    await libraryRequest<LibraryState>("/entries", { entry, expectedRevision: null });
    try { await libraryRequest("/publish-new", { ids: [entry.id] }); }
    catch (err: any) { await onLibrarySaved?.(); return `Salvo no Local. Publicação global pendente: ${err.message}. Abra o Acervo para publicar depois.`; }
    await onLibrarySaved?.();
    return "Novo verbete salvo no Local e publicado no Global.";
  };
  const guidelinesSyncTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const commitGuidelines = (val: string, options?: { skipHistory?: boolean }) => {
    if (guidelinesSyncTimerRef.current) {
      clearTimeout(guidelinesSyncTimerRef.current);
      guidelinesSyncTimerRef.current = undefined;
    }
    const decision = decideGuidelinesSyncCommit(
      guidelinesSyncSessionRef.current,
      val,
      guidelinesSyncSessionRef.current.lastSyncedRefs,
      options?.skipHistory
    );
    if (decision.shouldUpdate) {
      onUpdate(scene.id, { generationGuidelines: val }, false, undefined, decision.skipHistory ? { skipHistory: true } : undefined);
    }
  };
  useEffect(() => () => {
    if (guidelinesSyncTimerRef.current) clearTimeout(guidelinesSyncTimerRef.current);
  }, []);
  const [localSceneStyle, setLocalSceneStyle] = useState<StylePreference>(scene.sceneStylePreference || "auto");
  const [localAiModel, setLocalAiModel] = useState(scene.promptAiModel || "gemini-3.5-flash");
  const [localTargetTool, setLocalTargetTool] = useState(scene.promptTargetTool || "Nano Banana");

  // Sync manual edit fields from props:
  // - When NOT editing: always sync live.
  // - When editing AND the user has NOT touched that field (`local === baseline`): sync live so background AI
  //   updates appear cleanly without ever getting overwritten on commit!
  // - When editing AND the user HAS touched that field: preserve user's draft (conflict resolved on commit).
  React.useEffect(() => {
    if (!isManualEditingRef.current || localTextRef.current === editBaselineRef.current.text) {
      editBaselineRef.current.text = scene.text;
      localTextRef.current = scene.text;
      setLocalText(scene.text);
    }
  }, [scene.id, scene.text]);

  React.useEffect(() => {
    if (!isManualEditingRef.current || localDescriptionRef.current === editBaselineRef.current.description) {
      editBaselineRef.current.description = scene.description;
      localDescriptionRef.current = scene.description;
      setLocalDescription(scene.description);
    }
  }, [scene.id, scene.description]);

  React.useEffect(() => {
    if (!isManualEditingRef.current || localPromptRef.current === editBaselineRef.current.prompt) {
      editBaselineRef.current.prompt = scene.prompt;
      localPromptRef.current = scene.prompt;
      setLocalPrompt(scene.prompt);
    }
  }, [scene.id, scene.prompt]);

  // Independent sync effects for guidelines, style, model, and target tool
  React.useEffect(() => {
    const nextGuidelines = scene.generationGuidelines || "";
    setLocalGuidelines(nextGuidelines);
    guidelinesSyncSessionRef.current.lastSyncedText = nextGuidelines;
  }, [scene.id, scene.generationGuidelines]);

  React.useEffect(() => {
    guidelinesSyncSessionRef.current.lastSyncedRefs = scene.assetRefs || [];
  }, [scene.id, scene.assetRefs]);

  React.useEffect(() => {
    setGuidelinesSessionFocus(guidelinesSyncSessionRef.current, false);
  }, [scene.id]);

  React.useEffect(() => {
    setLocalSceneStyle(scene.sceneStylePreference || "auto");
  }, [scene.id, scene.sceneStylePreference]);

  React.useEffect(() => {
    setLocalAiModel(scene.promptAiModel || "gemini-3.5-flash");
  }, [scene.id, scene.promptAiModel]);

  React.useEffect(() => {
    setLocalTargetTool(scene.promptTargetTool || "Nano Banana");
  }, [scene.id, scene.promptTargetTool]);

  // Determine model/algorithm used to generate prompt
  const getModelIndicator = () => {
    const chosen = scene.promptAiModel || "gemini-2.5-flash";
    const used = scene.promptAiModelUsed;

    if (!used) return null;

    if (used === "fallback") {
      return {
        label: "ALG",
        colorClass: "text-rose-400 bg-rose-950/40 border-rose-900/60",
        tooltip: "Algoritmo local de extração de palavras (Fallback)",
      };
    }

    if (used === "ollama" || used.startsWith("ollama:")) {
      const modelName = used.replace(/^ollama:/, "");
      return {
        label: "OLL",
        colorClass: "text-blue-400 bg-blue-950/40 border-blue-900/60",
        tooltip: used === "ollama" ? "Ollama (Modelo local)" : `Ollama: ${modelName}`,
      };
    }

    // Format OpenAI model labels
    if (used.startsWith("openai:") || used.startsWith("gpt-") || used.startsWith("o1-") || used.startsWith("o3-")) {
      const modelName = used.replace(/^openai:/, "");
      let label = "GPT";
      if (modelName.includes("gpt-4o-mini")) label = "4o-M";
      else if (modelName.includes("gpt-4o")) label = "4O";
      else if (modelName.includes("o1-")) label = "O1";
      else if (modelName.includes("o3-")) label = "O3";
      
      const isFallback = chosen !== "chatgpt" && !chosen.includes(modelName);
      return {
        label: label,
        colorClass: isFallback
          ? "text-amber-400 bg-amber-950/40 border-amber-900/60"
          : "text-[#D4AF37] bg-[#D4AF37]/10 border-[#D4AF37]/35",
        tooltip: isFallback
          ? `Recurso alternativo OpenAI utilizado: ${modelName} (Modelo preferencial: ${chosen})`
          : `Modelo OpenAI utilizado: ${modelName}`,
      };
    }

    // Format Gemini model labels
    let label = "GEM";
    if (used.includes("2.5-flash")) label = "G2.5F";
    else if (used.includes("2.5-pro")) label = "G2.5P";
    else if (used.includes("2.0-flash-lite")) label = "G2.0L";
    else if (used.includes("2.0-flash")) label = "G2.0F";
    else if (used.includes("1.5-flash")) label = "G1.5F";
    else if (used.includes("1.5-pro")) label = "G1.5P";
    else if (used.includes("3.6-flash")) label = "G3.6F";
    else if (used.includes("3.5-flash")) label = "G3.5F";
    else if (used.includes("3.1-pro")) label = "G3.1P";
    else if (used.includes("3.1-flash-lite")) label = "G3.1L";

    // Check if fallback was activated
    const isFallback = chosen !== used && !(chosen === "gemini-3.5-flash" && used === "gemini-2.5-flash");

    return {
      label: label,
      colorClass: isFallback
        ? "text-amber-400 bg-amber-950/40 border-amber-900/60"
        : "text-emerald-400 bg-emerald-950/40 border-emerald-900/60",
      tooltip: isFallback
        ? `Recurso alternativo ativado: ${used} (Modelo preferencial: ${chosen})`
        : `Modelo utilizado: ${used}`,
    };
  };

  const modelIndicator = getModelIndicator();
  const [zoomedImageUrl, setZoomedImageUrl] = useState<string | null>(null);
  const studioFlushRef = useRef<(() => VisualMarkerDraft | undefined) | null>(null);

  const handleCloseStudioWithFlush = () => {
    const latestDraft = studioFlushRef.current?.();
    onDismissStudioDraft?.(scene.id, latestDraft);
    onCloseStudio?.();
  };

  // Scroll locking mechanism when the Studio is open + ESC key close listener (dismisses without approving, preserves unapplied attempts & yields to zoomed image overlay)
  React.useEffect(() => {
    if (isStudioOpen) {
      document.body.style.overflow = "hidden";
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !zoomedImageUrl && !e.defaultPrevented) {
          e.preventDefault();
          e.stopImmediatePropagation();
          const latestDraft = studioFlushRef.current?.();
          onDismissStudioDraft?.(scene.id, latestDraft);
          onCloseStudio?.();
        }
      };
      window.addEventListener("keydown", handleKeyDown);
      return () => {
        document.body.style.overflow = "";
        window.removeEventListener("keydown", handleKeyDown);
      };
    } else {
      document.body.style.overflow = "";
    }
  }, [isStudioOpen, zoomedImageUrl, onCloseStudio, onDismissStudioDraft, scene.id]);

  const [selectedModel, setSelectedModel] = useState<"nano_banana" | "nano_banana_pro" | "nano_banana_2" | "chatgpt_dalle3">("nano_banana");
  const [isStudioGenerating, setIsStudioGenerating] = useState(false);
  const [studioPrompt, setStudioPrompt] = useState(scene.prompt);
  const [studioDescription, setStudioDescription] = useState(scene.description);
  const [editingTcIn, setEditingTcIn] = useState<string | null>(null);
  const [editingTcOut, setEditingTcOut] = useState<string | null>(null);
  const [studioResultUrl, setStudioResultUrl] = useState<string | undefined>(scene.generatedImageUrl);
  const [renderMetadata, setRenderMetadata] = useState<{ engineName?: string; renderTimeSeconds?: number; creativeShader?: string } | null>(null);
  const [studioError, setStudioError] = useState<string | null>(null);

  // Auto-resolve IndexedDB cached images if url starts with idb://
  const [resolvedIdbUrl, setResolvedIdbUrl] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    if (scene.generatedImageUrl && scene.generatedImageUrl.startsWith("idb://")) {
      const key = scene.generatedImageUrl.replace("idb://", "");
      getCachedImage(key).then((realData) => {
        if (isMounted) {
          if (realData) {
            setResolvedIdbUrl(realData);
          } else {
            setResolvedIdbUrl(null);
          }
        }
      });
    } else {
      setResolvedIdbUrl(null);
    }
    return () => { isMounted = false; };
  }, [scene.generatedImageUrl]);

  const activeImageUrl = (scene.generatedImageUrl && scene.generatedImageUrl.startsWith("idb://"))
    ? (resolvedIdbUrl || undefined)
    : scene.generatedImageUrl;

  // Conversational chat edit states
  const [chatInputText, setChatInputText] = useState("");
  const [isChatInputFocused, setIsChatInputFocused] = useState(false);
  const [isChatGenerating, setIsChatGenerating] = useState(false);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("diariomaker-job", { detail: { id: scene.id, active: isChatGenerating } }));
    return () => { window.dispatchEvent(new CustomEvent("diariomaker-job", { detail: { id: scene.id, active: false } })); };
  }, [isChatGenerating, scene.id]);
  const [chatVisualInstructionImage, setChatVisualInstructionImage] = useState<string | undefined>(undefined);

  // Reset chat reference image and sync models with the original card whenever Studio opens
  React.useEffect(() => {
    if (isStudioOpen) {
      setChatVisualInstructionImage(undefined);

      // Modelo padrão de imagem acompanha o modelo da cartela; prompt inicia em "direct" (edição visual direta)
      setSelectedPromptModel((prev) =>
        prev === "direct" || enabledPromptModels.includes(prev) ? prev : "direct"
      );

      const candidateImg = scene.selectedModel || localTargetTool;
      if (candidateImg && enabledImageModels.includes(candidateImg)) {
        setSelectedChatModel(candidateImg);
      } else {
        const mapped = candidateImg === "Nano Banana" ? "nano_banana"
          : candidateImg === "ChatGPT" ? "chatgpt_dalle3"
          : candidateImg;
        if (mapped && enabledImageModels.includes(mapped)) {
          setSelectedChatModel(mapped);
        } else if (enabledImageModels.length > 0) {
          setSelectedChatModel(enabledImageModels[0]);
        }
      }
    }
  }, [isStudioOpen, scene.id, scene.promptAiModel, scene.selectedModel, scene.promptTargetTool]);

  const [selectedChatModel, setSelectedChatModel] = useState<string>(() => {
    return scene.selectedModel || (enabledImageModels.includes("nano_banana") 
      ? "nano_banana" 
      : (enabledImageModels[0] || "nano_banana"));
  });

  const [selectedPromptModel, setSelectedPromptModel] = useState<string>("direct");

  const [optimisticChat, setOptimisticChat] = useState<{ targetUrl?: string; history: StudioChatMessage[] } | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Identify the active image version for per-image Conversational Studio chat memory
  const activeImageVersion = (scene.imageVersions || []).find(v => isSameImage(v.url, scene.generatedImageUrl));
  const activeChatHistory: StudioChatMessage[] = (() => {
    if (optimisticChat && (!optimisticChat.targetUrl || isSameImage(optimisticChat.targetUrl, scene.generatedImageUrl))) {
      if (activeImageVersion && Array.isArray(activeImageVersion.chatHistory) && activeImageVersion.chatHistory.length >= optimisticChat.history.length) {
        return activeImageVersion.chatHistory;
      }
      return optimisticChat.history;
    }
    if (activeImageVersion) {
      if (Array.isArray(activeImageVersion.chatHistory)) {
        return activeImageVersion.chatHistory;
      }
      // If legacy project with only 1 image version, allow fallback to scene.chatHistory
      if ((scene.imageVersions || []).length <= 1 && Array.isArray(scene.chatHistory)) {
        return scene.chatHistory;
      }
      return [];
    }
    return Array.isArray(scene.chatHistory) ? scene.chatHistory : [];
  })();

  useEffect(() => {
    if (!enabledImageModels.includes(selectedChatModel) && enabledImageModels.length > 0) {
      setSelectedChatModel(enabledImageModels[0]);
    }
  }, [enabledImageModels]);

  useEffect(() => {
    if (selectedPromptModel !== "direct" && !enabledPromptModels.includes(selectedPromptModel)) {
      setSelectedPromptModel("direct");
    }
  }, [enabledPromptModels]);

  useEffect(() => {
    if (isStudioOpen) {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [scene.chatHistory, isChatGenerating, isStudioOpen]);

  useEffect(() => {
    if (zoomedImageUrl) {
      const handleZoomKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setZoomedImageUrl(null);
        }
      };
      // Capture phase ensures zoomed image overlay always closes before Studio AI or manual editing
      window.addEventListener("keydown", handleZoomKeyDown, true);
      return () => window.removeEventListener("keydown", handleZoomKeyDown, true);
    }
  }, [zoomedImageUrl]);

  // Drag and Drop "droplet" + Manual PC File Upload features
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Scene-specific visual instruction reference image states and refs
  const visualInstructionInputRef = useRef<HTMLInputElement>(null);
  const modalVisualInstructionInputRef = useRef<HTMLInputElement>(null);
  const [isDraggingVisualInstruction, setIsDraggingVisualInstruction] = useState(false);
  const [isDraggingModalVisualInstruction, setIsDraggingModalVisualInstruction] = useState(false);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const processFile = async (file: File) => {
    if (file && file.type.startsWith("image/")) {
      try {
        const compressedBase64 = await resizeAndCompressImage(file, 1280, 0.8);
        onUpdate(scene.id, {
          generatedImageUrl: compressedBase64,
          engineName: "Upload do Computador",
          renderStatus: "idle",
          renderError: undefined
        });
      } catch (err) {
        console.error("Erro ao processar imagem de upload:", err);
      }
    }
  };

  const processVisualInstructionFile = async (file: File) => {
    if (file && file.type.startsWith("image/")) {
      try {
        const compressedBase64 = await resizeAndCompressImage(file, 800, 0.75);
        onUpdate(scene.id, {
          visualInstructionImage: compressedBase64
        });
      } catch (err) {
        console.error("Erro ao processar imagem de instrução visual:", err);
      }
    }
  };

  const processChatVisualInstructionFile = async (file: File) => {
    if (file && file.type.startsWith("image/")) {
      try {
        const compressedBase64 = await resizeAndCompressImage(file, 800, 0.75);
        setChatVisualInstructionImage(compressedBase64);
      } catch (err) {
        console.error("Erro ao processar imagem de instrução visual para o chat:", err);
      }
    }
  };

  const handleClearChatVisualInstruction = (e: React.MouseEvent) => {
    e.stopPropagation();
    setChatVisualInstructionImage(undefined);
    if (modalVisualInstructionInputRef.current) modalVisualInstructionInputRef.current.value = "";
  };

  const handleClearVisualInstruction = (e: React.MouseEvent) => {
    e.stopPropagation();
    onUpdate(scene.id, {
      visualInstructionImage: undefined
    });
    if (visualInstructionInputRef.current) visualInstructionInputRef.current.value = "";
    if (modalVisualInstructionInputRef.current) modalVisualInstructionInputRef.current.value = "";
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      processFile(e.target.files[0]);
    }
  };

  const triggerUpload = (e: React.MouseEvent) => {
    e.stopPropagation(); // Avoid triggering standard studio triggers
    fileInputRef.current?.click();
  };

  const handleQueueImage = () => {
    onUpdate(scene.id, { 
      renderStatus: "queued", 
      renderError: undefined,
      text: localText,
      description: localDescription,
      prompt: localPrompt,
      generationGuidelines: localGuidelines,
      sceneStylePreference: localSceneStyle,
      promptAiModel: localAiModel,
      promptTargetTool: localTargetTool
    });
  };

  const handleOpenStudio = () => {
    setStudioPrompt(scene.prompt || localPrompt);
    setStudioResultUrl(scene.generatedImageUrl);
    setRenderMetadata(scene.engineName ? {
      engineName: scene.engineName,
      renderTimeSeconds: scene.renderTimeSeconds,
      creativeShader: scene.selectedModel === "nano_banana_pro" ? "Resolução 4K estendida, simulação analógica de granulação de filme 35mm e desfoque anamórfico." : scene.selectedModel === "nano_banana_2" ? "Estetização pictórica neo-expressionista com pinceladas simuladas por inteligência neural profunda." : "Cores amigáveis e contrastes neutros para fins contemplativos."
    } : null);
    if (scene.selectedModel) {
      setSelectedModel(scene.selectedModel);
      setSelectedChatModel(scene.selectedModel);
    }
    setStudioError(null);
    onOpenStudio?.();
  };

  const handleGenerateImage = async () => {
    setIsStudioGenerating(true);
    setStudioError(null);
    try {
      const prepared = await prepareSceneAssets(localGuidelines, scene.assetRefs, libraryEntries);
      commitSceneAssets(prepared.generationGuidelines, prepared.assetRefs);
      const siblingScenes = connectedSceneLinks ? connectedSceneLinks.map(l => l.scene) : (connectedScenes || []);
      const inherited = resolveGroupInheritedAssetRefs({
        scene: { ...scene, assetRefs: prepared.assetRefs },
        allScenes: siblingScenes,
        groups: connectionGroups || [],
        libraryEntries,
        strict: true,
      });
      const response = await fetch("/api/storyboard/generate-image", {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
          ...(openAiKey ? { "x-openai-key": openAiKey } : {})
        },
        body: JSON.stringify({
          prompt: studioPrompt,
          assetRefs: await requestAssetRefs(inherited.effectiveAssetRefs, scene.assetReferenceMode !== "text", libraryEntries, scene.visualInstructionImage ? 1 : 0),
          model: selectedModel,
          visualInstructionImage: scene.visualInstructionImage,
          customApiKey
        })
      });

      const text = await response.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch (parseErr) {
        if (!response.ok) {
          let htmlTitle = "";
          if (text.includes("<title>")) {
            const match = text.match(/<title>([\s\S]*?)<\/title>/i);
            if (match && match[1]) {
              htmlTitle = `: ${match[1].trim()}`;
            }
          }
          throw new Error(`Erro na comunicação com o servidor de renderização (Status: ${response.status}${htmlTitle})`);
        }
        throw new Error("Resposta do servidor de renderização malformada (não é um JSON válido).");
      }

      if (!response.ok) {
        throw new Error(data.error || "Erro na comunicação com o servidor de renderização.");
      }

      setStudioResultUrl(data.imageUrl);
      setRenderMetadata(data.metadata);

      if (!data.isAiGenerated && data.generationError) {
        setStudioError(`(Aviso: Modo de Reprodução Simulada) O motor Nano Banana reportou: "${data.generationError}". Para liberar a geração de imagens sob demanda totalmente customizadas do zero a partir do seu prompt, por favor, configure uma chave nos Secrets e aprove o fluxo de faturamento. Ativamos a renderização de imagens de estoque curadas com foco semântico para manter o storyboard de pé.`);
      }
    } catch (err: any) {
      setStudioError(err.message || "Erro de conexão ao gerar a imagem.");
    } finally {
      setIsStudioGenerating(false);
    }
  };

  const handleApplyStudioResult = () => {
    if (studioResultUrl) {
      onUpdate(scene.id, {
        generatedImageUrl: studioResultUrl,
        selectedModel: selectedModel,
        engineName: renderMetadata?.engineName,
        renderTimeSeconds: renderMetadata?.renderTimeSeconds,
        prompt: studioPrompt,
        disableImageStatus: false
      });
      onCloseStudio?.();
    }
  };

  // Direct render handler triggered directly from the image workspace buttons
  const handleDirectRender = (model: string) => {
    onUpdate(scene.id, { 
      renderStatus: "queued", 
      selectedModel: model, 
      prompt: localPrompt || scene.prompt,
      renderError: undefined,
      disableImageStatus: false
    });
  };

  // Clear image handler (Apagar Imagem ativa)
  const handleClearImage = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const currentUrl = scene.generatedImageUrl;
    const remainingVersions = (scene.imageVersions || []).filter(v => v.url !== currentUrl);
    
    // Fallback to the most recent remaining version, if any
    const fallbackImage = remainingVersions.length > 0 ? remainingVersions[0] : undefined;

    onUpdate(scene.id, {
      generatedImageUrl: fallbackImage ? fallbackImage.url : undefined,
      imageVersions: remainingVersions,
      engineName: fallbackImage ? fallbackImage.engineName : undefined,
      renderTimeSeconds: fallbackImage ? fallbackImage.renderTimeSeconds : undefined,
      renderStatus: "idle",
      renderError: undefined,
      isPromptModified: false
    });
  };

  // Download single image with correct nomenclature (cena-XX_A-slug.png)
  const handleDownloadImage = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!scene.generatedImageUrl) return;

    const activeVersion = (scene.imageVersions || []).find(v => v.url === scene.generatedImageUrl);
    const letter = activeVersion?.letter || "A";

    const cleanTitle = (scene.text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // remove portuguese accents
      .replace(/[^a-z0-9]/g, "-")      // replace non-alphanumeric with hyphens
      .replace(/-+/g, "-")             // collapse duplicate hyphens
      .substring(0, 24)                // keep it concise
      .replace(/^-|-$/g, "");          // trim starting or ending hyphens

    const cleanNum = sceneNumText.replace(/[^a-zA-Z0-9-]/g, "_");
    const filename = `cena-${cleanNum}_${letter}${cleanTitle ? `-${cleanTitle}` : ""}`;

    try {
      await downloadSingleImageFile(scene.generatedImageUrl, filename);
    } catch (err) {
      console.error("Erro ao baixar imagem da cena:", err);
    }
  };

  // Copy prompt to clipboard with temporary feedback status (includes active shared-group inherited assets)
  const handleCopyPrompt = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const rawPrompt = scene.prompt || localPrompt;
    if (!rawPrompt || !rawPrompt.trim()) return;
    const siblingScenes = connectedSceneLinks ? connectedSceneLinks.map(l => l.scene) : (connectedScenes || []);
    const inherited = resolveGroupInheritedAssetRefs({
      scene,
      allScenes: siblingScenes,
      groups: connectionGroups || [],
      libraryEntries,
    });
    const promptText = appendAssetContinuity(rawPrompt, inherited.effectiveAssetRefs);
    if (!promptText) return;
    navigator.clipboard.writeText(promptText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  // Copies all prompt instruction/parameter details to clipboard for use in other engines/models
  const handleCopyPromptInfo = (e: React.MouseEvent) => {
    e.stopPropagation();

    const activeStyle = scene.sceneStylePreference && scene.sceneStylePreference !== "auto" 
      ? scene.sceneStylePreference 
      : stylePreference;

    const matchedStyle = (artisticStyles || []).find(s => s.id === activeStyle);

    let styleGuidance = matchedStyle
      ? `Strictly apply the following artistic style guidance: "${matchedStyle.prompt}"`
      : "Automatically detect and choose the best matching Art Director styling.";

    let directionPrompt = "";
    if (scene.generationGuidelines && scene.generationGuidelines.trim()) {
      directionPrompt = `\nCRITICAL CREATIVE DIRECTION / CRITIQUE:
"${scene.generationGuidelines.trim()}"
You MUST strictly incorporate and prioritize this concept or correction constraint. Guide composition, character postures, and tone to match this advice (e.g. if requested to depict mediocrity instead of positive/purposeful outcomes, focus purely on uninspired, mundane, mediocre elements and faces).`;
    }

    const toolGuidance = `OPTIMIZATION FOCUS: Format and tailor this prompt for the image generation engine "${scene.promptTargetTool || "Nano Banana"}". Emphasize compatible cues, weight tags, or structures ideal for ${scene.promptTargetTool || "Nano Banana"}.`;

    const effectiveLinks: ConnectedSceneLink<StoryboardScene>[] = connectedSceneLinks
      ? connectedSceneLinks
      : (connectedScenes || []).map(s => ({ scene: s, sharedGroups: [] }));
    const sharedGroupsForCopy: ConnectionGroup[] = [];
    const seenCopyGroups = new Set<string>();
    for (const link of effectiveLinks) {
      for (const g of link.sharedGroups) {
        if (!seenCopyGroups.has(g.id)) {
          seenCopyGroups.add(g.id);
          sharedGroupsForCopy.push(g);
        }
      }
    }
    const copySiblingScenes = effectiveLinks.map(link => link.scene);
    const inheritedForCopy = resolveGroupInheritedAssetRefs({
      scene,
      allScenes: copySiblingScenes,
      groups: connectionGroups || [],
      libraryEntries,
    });
    const connectedContext = buildGroupContinuityContext({
      connectedScenes: effectiveLinks.map((link, i) => ({
        sceneNumber: link.scene.sceneNumber || String(i + 1).padStart(2, "0"),
        text: link.scene.text,
        description: link.scene.description,
        prompt: link.scene.prompt,
        sharedGroups: link.sharedGroups.map(g => ({
          id: g.id,
          name: g.name,
          instruction: g.instruction,
          description: g.description,
        })),
      })),
      connectedGroups: sharedGroupsForCopy.map(g => ({
        id: g.id,
        name: g.name,
        instruction: g.instruction,
        description: g.description,
      })),
      individualGuidelines: scene.generationGuidelines,
      assetRefs: inheritedForCopy.effectiveAssetRefs,
      supersededMentions: inheritedForCopy.supersededGroupMentions,
    });

    const systemInstruction = `You are a professional Art Director specializing in religious, contemplative, and human-centric daily meditations.
Your task is to analyze user-provided narrative scripts, segment them into chronological, pacing-appropriate storyboard scenes, and design precise visual descriptions and image prompts for each.

Language and Style Rules:
1. General Image Guidelines:
   - All prompts ("prompt" field) MUST be written in English.
   - The cinematic visual description ("description" field) MUST be written in Brazilian Portuguese (Português do Brasil - PT-BR) to represent the "Composição Visual do Diretor".
   - All prompts MUST specify a 16:9 aspect ratio (e.g., conclude with '16:9 aspect ratio', or '--ar 16:9').
   - All prompts MUST be borderless, edge-to-edge full scenes with absolutely no framing artifacts, picture frames, canvas edges, matte borders, wooden frames, or gallery/museum wall backgrounds.

2. Styling Logic:
   - Biblical or Historical Theme (e.g., Jesus, Saint Joseph of Anchieta, biblical characters, ancient historical setting):
     Use a dramatic Caravaggio-inspired art style. Focus on extreme chiaroscuro (strong and dramatic contrasts between light and dark), deep shadows, glowing golden highlights, expressive hands and gestures, authentic ancient rustic garments, mud, wood, glowing candlelight or single source beams of sunlight, epic classical painterly texture. The image MUST be borderless and full-screen; do NOT render any picture frames, wooden frames, canvas margins, or museum/gallery room settings.
   - Modern or Everyday Narrative Theme (contemplative human struggles, modern life, urban scenes, spiritual reflections today):
     Use gritty, naturalistic Brazilian urban realism style. Focus on natural ambient lighting, authentic everyday ordinary people (with unique faces, expressive lines, genuine gestures, real bodies), authentic places (concrete walls, favelas, cobblestones, bus stops, humble Brazilian homes, warm tropical light or rain showers), realistic cinematic film photorealism, avoiding glossy high-tech looks or clean synthetic renders.`;

    const userPromptText = `Generate a fresh, improved visual description (written in Brazilian Portuguese (PT-BR) ONLY) and English image prompt for this storyboard segment narration.
You should provide a different creative angle or improved composition than the current description if provided below.

Narration Segment: "${scene.text}"
Current Visual Description (to improve/change): "${scene.description || ""}"
Current Image Prompt (to improve/change): "${scene.prompt || ""}"
Styling Directive: ${styleGuidance}
${directionPrompt}
${toolGuidance}${connectedContext}\n${appendAssetContinuity("", inheritedForCopy.effectiveAssetRefs)}`;

    const textToCopy = `=== INSTRUÇÃO DO SISTEMA (SYSTEM INSTRUCTION) ===
${systemInstruction}

=== PROMPT DE ENTRADA DO USUÁRIO (USER PROMPT) ===
${userPromptText}`;

    navigator.clipboard.writeText(textToCopy).then(() => {
      setPromptInputCopied(true);
      setTimeout(() => setPromptInputCopied(false), 2000);
    }).catch(err => {
      console.error("Failed to copy text: ", err);
    });
  };

  // Select image option generated within the chat history thread
  const handleSelectChatImage = (msg: any) => {
    if (msg.imageUrl) {
      setOptimisticChat(null);
      const targetVersion = (scene.imageVersions || []).find(v => isSameImage(v.url, msg.imageUrl));
      onUpdate(scene.id, {
        generatedImageUrl: msg.imageUrl,
        prompt: msg.promptUsed || scene.prompt,
        description: msg.descriptionUsed || scene.description,
        selectedModel: msg.model || "nano_banana",
        promptAiModelUsed: msg.promptAiModelUsed || "gemini-3.5-flash",
        isPromptModified: false,
        chatHistory: targetVersion?.chatHistory || []
      });
    }
  };

  // Chat message sender that queries our visual chat editor API and runs direct rendering
  const handleSendChatMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!chatInputText.trim() || isChatGenerating) return;

    const userMsgText = chatInputText;
    setChatInputText("");
    setIsChatGenerating(true);

    const userMsg = {
      id: `msg-user-${Date.now()}`,
      role: "user" as const,
      text: userMsgText,
      timestamp: new Date().toLocaleTimeString()
    };

    const initialHistory = activeChatHistory.filter((msg: any) => msg.id !== "welcome" && msg.id !== "initial-base-anchor");

    const currentHistory = [...initialHistory, userMsg];
    
    // Crucial: immediately save currentHistory to the active image version so it belongs strictly to this image
    let updatedVersionsWithUser = (scene.imageVersions || []).map((v) => {
      if (isSameImage(v.url, scene.generatedImageUrl)) {
        return { ...v, chatHistory: currentHistory };
      }
      return v;
    });

    if (scene.generatedImageUrl && !updatedVersionsWithUser.some(v => isSameImage(v.url, scene.generatedImageUrl))) {
      const initialVersion = {
        id: `version-${Date.now()}`,
        url: scene.generatedImageUrl,
        model: scene.selectedModel || scene.engineName || "Geração",
        timestamp: new Date().toLocaleTimeString(),
        prompt: scene.prompt,
        description: scene.description,
        engineName: scene.engineName || "Estúdio AI",
        chatHistory: currentHistory
      };
      updatedVersionsWithUser = [initialVersion, ...updatedVersionsWithUser];
    }

    setOptimisticChat({
      targetUrl: scene.generatedImageUrl,
      history: currentHistory
    });

    onUpdate(scene.id, {
      chatHistory: currentHistory,
      imageVersions: updatedVersionsWithUser.length > 0 ? updatedVersionsWithUser : scene.imageVersions,
      visualInstructionImage: undefined
    });

    // Gather other scenes sharing >= 1 connection group (deduplicated) + shared group instructions
    const effectiveChatLinks: ConnectedSceneLink<StoryboardScene>[] = connectedSceneLinks
      ? connectedSceneLinks
      : (connectedScenes || []).map(s => ({ scene: s, sharedGroups: [] }));
    const otherConnectedScenes = effectiveChatLinks.map((link, i) => ({
      sceneNumber: link.scene.sceneNumber || String(i + 1).padStart(2, "0"),
      text: link.scene.text,
      description: link.scene.description,
      prompt: link.scene.prompt,
      generatedImageUrl: link.scene.generatedImageUrl,
      visualInstructionImage: link.scene.visualInstructionImage,
      sharedGroups: link.sharedGroups.map(g => ({
        id: g.id,
        name: g.name,
        instruction: g.instruction,
        description: g.description,
      })),
    }));
    const sharedChatGroups: Array<{ id: string; name: string; instruction?: string; description?: string }> = [];
    const seenChatGroupIds = new Set<string>();
    for (const link of effectiveChatLinks) {
      for (const g of link.sharedGroups) {
        if (!seenChatGroupIds.has(g.id)) {
          seenChatGroupIds.add(g.id);
          sharedChatGroups.push({ id: g.id, name: g.name, instruction: g.instruction, description: g.description });
        }
      }
    }

    // Always honor the current text in the card's prompt and description box (including manual edits)
    const actualCurrentPrompt = (localPrompt && localPrompt.trim()) 
      ? localPrompt.trim() 
      : (scene.prompt && scene.prompt.trim()) 
        ? scene.prompt.trim() 
        : "";

    const actualCurrentDescription = (localDescription && localDescription.trim()) 
      ? localDescription.trim() 
      : (scene.description && scene.description.trim()) 
        ? scene.description.trim() 
        : "";

    let latestChatImageUrl = scene.generatedImageUrl;

    try {
      const prepared = await prepareSceneAssets(localGuidelines, scene.assetRefs, libraryEntries);
      commitSceneAssets(prepared.generationGuidelines, prepared.assetRefs);
      const chatSiblingScenes = effectiveChatLinks.map(link => link.scene);
      const inheritedChatAssets = resolveGroupInheritedAssetRefs({
        scene: { ...scene, assetRefs: prepared.assetRefs },
        allScenes: chatSiblingScenes,
        groups: connectionGroups || [],
        libraryEntries,
        strict: true,
      });
      const effectiveChatAssetRefs = inheritedChatAssets.effectiveAssetRefs;
      const historyChatAssetRefs = sanitizeAssetRefsForHistory(effectiveChatAssetRefs, prepared.assetRefs);
      const chatSupersededMentions = Object.fromEntries(inheritedChatAssets.supersededGroupMentions);
      const chatRouting = resolvePromptModelRouting({
        scenePromptModel: selectedPromptModel,
        useOpenAiForPrompts,
        defaultOpenAiModel: openAiModel,
        defaultGeminiModel: "gemini-2.5-flash",
        hasOpenAiKey: Boolean(openAiKey),
      });
      const isUsingOpenAi = chatRouting.provider === "openai";
      const editResponse = await fetch("/api/storyboard/chat-edit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
          ...(isUsingOpenAi ? {
            "x-use-openai": "true",
            ...(openAiKey ? { "x-openai-key": openAiKey } : {}),
            "x-openai-model": chatRouting.model
          } : {})
        },
        body: JSON.stringify({
          sceneText: scene.text,
          assetRefs: await requestAssetRefs(effectiveChatAssetRefs, false),
          chatHistory: currentHistory.slice(0, -1),
          userMessage: userMsgText,
          currentDescription: actualCurrentDescription,
          currentPrompt: actualCurrentPrompt,
          stylePreference: stylePreference,
          visualInstructionImage: scene.visualInstructionImage,
          currentImageUrl: latestChatImageUrl,
          customApiKey,
          connectedScenes: otherConnectedScenes,
          connectedGroups: sharedChatGroups,
          supersededGroupMentions: chatSupersededMentions,
          generationGuidelines: localGuidelines,
          model: isUsingOpenAi ? `openai:${chatRouting.model}` : chatRouting.model
        })
      });

      if (!editResponse.ok) {
        let errDetail = "Falha ao processar comandos no bate-papo.";
        try {
          const errorData = await editResponse.json();
          if (errorData.error) errDetail = errorData.error;
        } catch (_) {}
        throw new Error(errDetail);
      }

      const editResult = await editResponse.json();

      let imgResult: any = null;
      let imgErrDetail: string | null = null;
      try {
        const imgResponse = await fetch("/api/storyboard/generate-image", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
            ...(openAiKey ? {
              "x-openai-key": openAiKey,
              "x-openai-dalle-model": openAiDalleModel || "gpt-image-2"
            } : {})
          },
          body: JSON.stringify({
            prompt: editResult.newPrompt,
            model: selectedChatModel,
            visualInstructionImage: chatVisualInstructionImage || scene.visualInstructionImage,
            assetRefs: await requestAssetRefs(effectiveChatAssetRefs, scene.assetReferenceMode !== "text", libraryEntries, (chatVisualInstructionImage || scene.visualInstructionImage) ? 1 : 0),
            customApiKey
          })
        });

        if (!imgResponse.ok) {
          try {
            const imgErrorData = await imgResponse.json();
            imgErrDetail = imgErrorData.error || "Motor de renderização da imagem indisponível ou cota excedida.";
          } catch (_) {
            imgErrDetail = "Motor de renderização da imagem indisponível ou cota excedida.";
          }
        } else {
          imgResult = await imgResponse.json();
        }
      } catch (imgNetworkErr: any) {
        imgErrDetail = imgNetworkErr.message || "Erro de conexão ao renderizar imagem.";
      }

      const assistantText = imgErrDetail
        ? `${editResult.assistantText || ""}\n\n⚠️ *Aviso de Renderização:* O prompt foi refinado com sucesso, mas a renderização da imagem retornou uma advertência: ${imgErrDetail}`
        : editResult.assistantText;

      const assistantMsg = {
        id: `msg-assistant-${Date.now()}`,
        role: "assistant" as const,
        text: assistantText,
        reasoning: editResult.reasoning,
        imageUrl: imgResult?.imageUrl || undefined,
        model: selectedChatModel,
        promptUsed: editResult.newPrompt,
        descriptionUsed: editResult.newDescription,
        promptAiModelUsed: editResult.promptAiModelUsed,
        timestamp: new Date().toLocaleTimeString()
      };

      const finalHistory = [...currentHistory, assistantMsg];

      const newVersion = imgResult?.imageUrl ? {
        assetRefsUsed: structuredClone(historyChatAssetRefs),
        id: `version-${Date.now()}`,
        url: imgResult.imageUrl,
        model: selectedChatModel,
        timestamp: new Date().toLocaleTimeString(),
        prompt: imgResult.metadata?.promptUsed || appendAssetContinuity(editResult.newPrompt, effectiveChatAssetRefs),
        description: editResult.newDescription,
        engineName: "Estúdio AI Conversacional",
        chatHistory: finalHistory
      } : null;

      // Update current active version's chatHistory and append new version
      let updatedVersions = (scene.imageVersions || []).map((v) => {
        if (isSameImage(v.url, scene.generatedImageUrl)) {
          return { ...v, chatHistory: finalHistory };
        }
        return v;
      });

      if (newVersion) {
        updatedVersions = [newVersion, ...updatedVersions];
      }

      setChatVisualInstructionImage(undefined);
      setOptimisticChat({
        targetUrl: imgResult?.imageUrl || scene.generatedImageUrl,
        history: finalHistory
      });

      onUpdate(scene.id, {
        chatHistory: finalHistory,
        generatedImageUrl: imgResult?.imageUrl || scene.generatedImageUrl,
        prompt: editResult.newPrompt || scene.prompt,
        description: editResult.newDescription || scene.description,
        selectedModel: selectedChatModel as any,
        imageVersions: updatedVersions,
        renderStatus: "completed",
        renderError: imgErrDetail || undefined,
        disableImageStatus: false,
        disablePromptStatus: false,
        isPromptModified: true
      });

    } catch (err: any) {
      console.error("Chat edit conversational failure:", err);
      const assistantErrorMsg = {
        id: `msg-assistant-err-${Date.now()}`,
        role: "assistant" as const,
        text: `⚠️ Desculpe, não consegui processar esta solicitação. Motivo: ${err.message || "Erro de rede"}. Por favor, tente novamente em instantes.`,
        timestamp: new Date().toLocaleTimeString()
      };
      const errorHistory = [...currentHistory, assistantErrorMsg];

      let updatedVersionsWithError = (scene.imageVersions || []).map((v) => {
        if (isSameImage(v.url, scene.generatedImageUrl)) {
          return { ...v, chatHistory: errorHistory };
        }
        return v;
      });

      if (scene.generatedImageUrl && !updatedVersionsWithError.some(v => isSameImage(v.url, scene.generatedImageUrl))) {
        const initialVersion = {
          id: `version-${Date.now()}`,
          url: scene.generatedImageUrl,
          model: scene.selectedModel || scene.engineName || "Geração",
          timestamp: new Date().toLocaleTimeString(),
          prompt: scene.prompt,
          description: scene.description,
          engineName: scene.engineName || "Estúdio AI",
          chatHistory: errorHistory
        };
        updatedVersionsWithError = [initialVersion, ...updatedVersionsWithError];
      }

      setOptimisticChat({
        targetUrl: scene.generatedImageUrl,
        history: errorHistory
      });

      onUpdate(scene.id, {
        chatHistory: errorHistory,
        imageVersions: updatedVersionsWithError.length > 0 ? updatedVersionsWithError : scene.imageVersions
      });
    } finally {
      setIsChatGenerating(false);
    }
  };

  const handleOpenManualEdit = () => {
    const baseline: ManualEditDraft = {
      text: scene.text,
      description: scene.description,
      prompt: scene.prompt,
    };
    editBaselineRef.current = baseline;
    localTextRef.current = scene.text;
    localDescriptionRef.current = scene.description;
    localPromptRef.current = scene.prompt;
    setLocalText(scene.text);
    setLocalDescription(scene.description);
    setLocalPrompt(scene.prompt);
    setEditConflicts([]);
    setEditConflictChoices({});
    lastNarrationCursorRef.current = null;
    isManualEditingRef.current = true;
    setIsManualEditing(true);
    setTimeout(() => {
      narrationRef.current?.focus();
    }, 0);
  };

  const handleSaveManualEdit = () => {
    if (!isManualEditingRef.current) return;
    const { patch, conflicts } = reconcileManualEditSession(
      editBaselineRef.current,
      scene,
      {
        text: localTextRef.current,
        description: localDescriptionRef.current,
        prompt: localPromptRef.current,
      }
    );

    if (conflicts.length > 0) {
      // Do NOT silently overwrite either user text or background AI text — let user choose
      const initialChoices: Partial<Record<ManualEditField, ConflictResolutionChoice>> = {};
      conflicts.forEach((c) => {
        initialChoices[c.field] = "user";
      });
      setEditConflicts(conflicts);
      setEditConflictChoices(initialChoices);
      return;
    }

    isManualEditingRef.current = false;
    setEditConflicts([]);
    setEditConflictChoices({});
    if (patch) {
      onUpdate(scene.id, patch);
    }
    setIsManualEditing(false);
  };

  const handleApplyConflictResolution = () => {
    if (!isManualEditingRef.current) return;
    const { patch } = reconcileManualEditSession(
      editBaselineRef.current,
      scene,
      {
        text: localTextRef.current,
        description: localDescriptionRef.current,
        prompt: localPromptRef.current,
      }
    );
    const finalPatch = resolveEditSessionConflicts(patch, editConflicts, editConflictChoices, scene);
    isManualEditingRef.current = false;
    setEditConflicts([]);
    setEditConflictChoices({});
    if (finalPatch) {
      onUpdate(scene.id, finalPatch);
    }
    // Sync local refs to the resolved values
    const nextText = finalPatch?.text !== undefined ? finalPatch.text : scene.text;
    const nextDesc = finalPatch?.description !== undefined ? finalPatch.description : scene.description;
    const nextPrompt = finalPatch?.prompt !== undefined ? finalPatch.prompt : scene.prompt;
    localTextRef.current = nextText;
    localDescriptionRef.current = nextDesc;
    localPromptRef.current = nextPrompt;
    setLocalText(nextText);
    setLocalDescription(nextDesc);
    setLocalPrompt(nextPrompt);
    setIsManualEditing(false);
  };

  const handleCancelManualEdit = () => {
    if (!isManualEditingRef.current) return;
    isManualEditingRef.current = false;
    // Revert ONLY the manual edit session fields (narration, description, prompt);
    // never alter independent controls (guidelines, style, models, target tool).
    editBaselineRef.current = { text: scene.text, description: scene.description, prompt: scene.prompt };
    localTextRef.current = scene.text;
    localDescriptionRef.current = scene.description;
    localPromptRef.current = scene.prompt;
    setLocalText(scene.text);
    setLocalDescription(scene.description);
    setLocalPrompt(scene.prompt);
    setEditConflicts([]);
    setEditConflictChoices({});
    lastNarrationCursorRef.current = null;
    setIsManualEditing(false);
  };

  // Manual edit session listeners: click anywhere outside editable controls commits once; Escape cancels without Undo
  useEffect(() => {
    if (!isManualEditing) return;

    const handleOutsidePointerDown = (e: PointerEvent) => {
      const hasHigherModal = Boolean(isStudioOpen || zoomedImageUrl || hasOpenTopModal(document));
      if (
        shouldCommitOnOutsidePointerDown({
          isManualEditing: isManualEditingRef.current,
          hasHigherModal,
          hasPendingConflict: editConflicts.length > 0,
          sessionElement: editSessionRef.current,
          target: e.target,
        })
      ) {
        handleSaveManualEdit();
      }
    };

    const handleSessionEscape = (e: KeyboardEvent) => {
      if (
        shouldCancelEditOnEscape({
          key: e.key,
          defaultPrevented: e.defaultPrevented,
          isManualEditing: isManualEditingRef.current,
          isStudioOpen,
          hasZoomedImage: Boolean(zoomedImageUrl),
          hasOpenModalInDom: hasOpenTopModal(document),
        })
      ) {
        e.preventDefault();
        e.stopPropagation();
        handleCancelManualEdit();
      }
    };

    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    window.addEventListener("keydown", handleSessionEscape);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
      window.removeEventListener("keydown", handleSessionEscape);
    };
  }, [isManualEditing, editConflicts.length, isStudioOpen, zoomedImageUrl, scene.id, scene.text, scene.description, scene.prompt, scene.disablePromptStatus]);

  const handleSplitClick = () => {
    const textarea = narrationRef.current;
    const cursorPos =
      textarea && typeof textarea.selectionStart === "number"
        ? textarea.selectionStart
        : lastNarrationCursorRef.current;

    const { part1, part2 } = computeSplitNarrationParts(localTextRef.current, cursorPos);
    // Only pass fields the user actually changed in this session so live AI updates to untouched fields are preserved
    const draftEdits: SplitDraftEdits = {
      ...(localDescriptionRef.current !== editBaselineRef.current.description ? { description: localDescriptionRef.current } : {}),
      ...(localPromptRef.current !== editBaselineRef.current.prompt ? { prompt: localPromptRef.current } : {}),
    };

    isManualEditingRef.current = false;
    setEditConflicts([]);
    setEditConflictChoices({});
    setIsManualEditing(false);
    onSplit(index, part1, part2, draftEdits);
  };

  const handleMergeClick = () => {
    // Only override fields the user actually changed in this session
    const draftEdits: MergeDraftEdits = {
      ...(localTextRef.current !== editBaselineRef.current.text ? { text: localTextRef.current } : {}),
      ...(localDescriptionRef.current !== editBaselineRef.current.description ? { description: localDescriptionRef.current } : {}),
      ...(localPromptRef.current !== editBaselineRef.current.prompt ? { prompt: localPromptRef.current } : {}),
    };
    isManualEditingRef.current = false;
    setEditConflicts([]);
    setEditConflictChoices({});
    setIsManualEditing(false);
    onMerge(index, draftEdits);
  };

  // Determine what style cue to display visually
  const activeStyle = scene.sceneStylePreference && scene.sceneStylePreference !== "auto" 
    ? scene.sceneStylePreference 
    : (scene.sceneStylePreference === "auto" ? "auto" : stylePreference);

  const matchedStyle = (artisticStyles || []).find(s => s.id === activeStyle);

  const isCaravaggio = activeStyle === "caravaggio" || 
                       (activeStyle === "auto" && (scene.prompt.toLowerCase().includes("caravaggio") || scene.prompt.toLowerCase().includes("chiaroscuro"))) ||
                       (!scene.sceneStylePreference && stylePreference === "caravaggio");

  const isUrbanRealism = activeStyle === "urban_realism" || 
                         (activeStyle === "auto" && (scene.prompt.toLowerCase().includes("realism") || scene.prompt.toLowerCase().includes("brazil"))) ||
                         (!scene.sceneStylePreference && stylePreference === "urban_realism");

  const sceneGroupIds = getSceneGroupIds(scene, connectionGroups);
  const sceneGroups = sceneGroupIds
    .map(id => connectionGroups?.find(g => g.id === id))
    .filter((g): g is ConnectionGroup => Boolean(g));
  const connectedNumsByGroup = (groupId: string) =>
    (connectedSceneLinks || [])
      .filter(link => link.sharedGroups.some(sg => sg.id === groupId))
      .map(link => link.scene.sceneNumber || "?");

  return (
    <>
      <div 
        id={`storyboard-card-${scene.id}`}
        className="bg-[#1a1a1a] border border-[#333] rounded overflow-hidden transition-all duration-300 hover:border-[#D4AF37]/35 relative flex flex-col md:flex-row group"
      >
        {/* Multi-color segmented vertical connection strip */}
        {sceneGroups.length > 0 && (
          <div
            className="w-full h-[6px] md:h-auto md:w-[6px] flex md:flex-col shrink-0 bg-[#111]"
            data-card-connection-strip={scene.id}
            aria-hidden="true"
          >
            {sceneGroups.map(g => (
              <div key={g.id} className="flex-1 min-h-[6px]" style={{ backgroundColor: g.color || "#D4AF37" }} />
            ))}
          </div>
        )}
        {/* Side Action Bar / Drag and Move handles */}
        <div className="bg-[#222] w-full md:w-24 flex md:flex-col items-center justify-between p-2.5 border-b md:border-b-0 md:border-r border-[#333] gap-2 select-none shrink-0">
          <div className="flex md:flex-col items-center gap-1 w-full">
            <button
              type="button"
              onClick={() => onMoveUp(index)}
              disabled={index === 0}
              className={`p-1 rounded transition ${
                index === 0 
                  ? "text-slate-750 opacity-20 cursor-not-allowed" 
                  : "text-slate-400 hover:text-[#D4AF37] hover:bg-[#111] cursor-pointer"
              }`}
              title="Mover para cima"
            >
              <ChevronUp size={16} />
            </button>
            
            <div className="text-center font-mono my-1.5 pt-0.5 w-full px-1">
              <span className="text-[8px] text-[#D4AF37]/70 uppercase tracking-widest block font-bold font-sans">Cena</span>
              <span 
                className="text-2xl sm:text-3xl font-black text-[#F3EFE0] block font-mono tracking-tight leading-none my-1 break-all"
                title={`Cena ${sceneNumText}`}
              >
                {sceneNumText}
              </span>
              <span 
                className="text-[9px] font-mono font-semibold text-zinc-500 block leading-tight tracking-wider" 
                title={`Ordem sequencial: ${index + 1} de ${totalScenes}`}
              >
                {index + 1}/{totalScenes}
              </span>
            </div>

            {(scene.startTime !== undefined || audioNarrationUrl) && (
              <div className="flex flex-col items-center my-1 font-mono space-y-1.5 bg-[#141414] p-1.5 rounded border border-zinc-800/80 w-full">
                <div className="flex flex-col gap-1.5 w-full">
                  <div className="flex flex-col w-full text-left">
                    <span className="text-[7.5px] text-[#D4AF37] font-bold tracking-wider uppercase font-sans mb-0.5">IN</span>
                    <input
                      type="text"
                      value={editingTcIn !== null ? editingTcIn : formatShortTimecode(scene.startTime ?? 0)}
                      onFocus={() => setEditingTcIn(formatShortTimecode(scene.startTime ?? 0))}
                      onChange={(e) => setEditingTcIn(e.target.value)}
                      onBlur={() => {
                        if (editingTcIn !== null) {
                          const parsed = parseShortTimecode(editingTcIn);
                          const currentEnd = scene.endTime ?? ((scene.startTime ?? 0) + (scene.duration || 3));
                          const newEnd = Math.max(parsed + 0.5, currentEnd);
                          onUpdate(scene.id, { startTime: parsed, endTime: newEnd, duration: Number((newEnd - parsed).toFixed(2)) });
                          setEditingTcIn(null);
                        }
                      }}
                      className="w-full bg-black border border-zinc-700 focus:border-[#D4AF37] text-[11px] text-[#D4AF37] font-mono text-center rounded py-1.5 font-bold shadow-inner"
                      title="TC de Entrada (Clique para editar tempo inicial)"
                    />
                  </div>

                  <div className="flex flex-col w-full text-left">
                    <span className="text-[7.5px] text-[#D4AF37] font-bold tracking-wider uppercase font-sans mb-0.5">OUT</span>
                    <input
                      type="text"
                      value={editingTcOut !== null ? editingTcOut : formatShortTimecode(scene.endTime ?? ((scene.startTime ?? 0) + (scene.duration || 3)))}
                      onFocus={() => setEditingTcOut(formatShortTimecode(scene.endTime ?? ((scene.startTime ?? 0) + (scene.duration || 3))))}
                      onChange={(e) => setEditingTcOut(e.target.value)}
                      onBlur={() => {
                        if (editingTcOut !== null) {
                          const parsed = parseShortTimecode(editingTcOut);
                          const currentStart = scene.startTime ?? 0;
                          const validEnd = Math.max(currentStart + 0.5, parsed);
                          onUpdate(scene.id, { endTime: validEnd, duration: Number((validEnd - currentStart).toFixed(2)) });
                          setEditingTcOut(null);
                        }
                      }}
                      className="w-full bg-black border border-zinc-700 focus:border-[#D4AF37] text-[11px] text-[#D4AF37] font-mono text-center rounded py-1.5 font-bold shadow-inner"
                      title="TC de Saída (Clique para editar tempo final)"
                    />
                  </div>
                </div>

                {audioNarrationUrl && (
                  <button
                    type="button"
                    onClick={handlePlayAudioSnippet}
                    className={`mt-1 w-full py-1 rounded border transition-all cursor-pointer flex items-center justify-center gap-1 ${
                      isPlayingAudio
                        ? "bg-[#D4AF37] text-black border-[#D4AF37] animate-pulse"
                        : "bg-[#111] text-[#D4AF37] border-[#D4AF37]/40 hover:border-[#D4AF37] hover:bg-[#222]"
                    }`}
                    title="Ouvir trecho da narração para esta cena"
                  >
                    {isPlayingAudio ? <Pause size={9} /> : <Play size={9} />}
                    <span className="text-[7.5px] uppercase font-bold font-sans">{isPlayingAudio ? "Pausar" : "Ouvir"}</span>
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => onMoveDown(index)}
              disabled={index === totalScenes - 1}
              className={`p-1 rounded transition ${
                index === totalScenes - 1 
                  ? "text-slate-750 opacity-20 cursor-not-allowed" 
                  : "text-slate-400 hover:text-[#D4AF37] hover:bg-[#111] cursor-pointer"
              }`}
              title="Mover para baixo"
            >
              <ChevronDown size={16} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => onDelete(index)}
            className="p-1.5 rounded text-rose-500/80 hover:text-rose-400 hover:bg-rose-950/20 transition cursor-pointer md:mt-auto"
            title="Excluir Cena"
          >
            <Trash2 size={14} />
          </button>
        </div>

        {/* Dynamic Storyboard Preview Thumbnail/Art Strip Panel */}
        <div 
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`w-full md:w-[420px] lg:w-[520px] xl:w-[680px] 2xl:w-[800px] shrink-0 bg-[#0d0d0d] flex flex-col border-b md:border-b-0 md:border-r border-[#333] overflow-hidden animate-fadeIn ${
            isDragging ? "border-2 border-dashed border-[#D4AF37] bg-[#D4AF37]/10" : ""
          }`}
        >
          {/* 16:9 Pure Unobstructed Image Viewport — clicking opens Estúdio AI directly; separate icon opens fullscreen lightbox */}
          <div 
            data-card-image-viewport="true"
            onClick={() => handleOpenStudio()}
            className="relative w-full aspect-[16/9] bg-black flex items-center justify-center overflow-hidden group cursor-pointer"
            title={activeImageUrl ? "Clique para abrir no Estúdio AI" : "Clique para abrir no Estúdio AI"}
          >

            {activeImageUrl ? (
              <>
                <ResilientImage
                  url={activeImageUrl}
                  alt={`Widescreen render scene #${sceneNumText}`}
                  className="w-full h-full object-cover relative z-0 animate-fadeIn"
                  loading="lazy"
                />
                <button
                  type="button"
                  data-card-fullscreen-zoom="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoomedImageUrl(activeImageUrl);
                  }}
                  className="absolute top-2.5 left-2.5 z-20 p-1.5 rounded bg-black/75 hover:bg-[#D4AF37] text-zinc-200 hover:text-black border border-zinc-700/80 hover:border-[#D4AF37] backdrop-blur-sm opacity-80 group-hover:opacity-100 transition-all cursor-pointer shadow-lg"
                  title="Ampliar imagem em tela cheia"
                  aria-label="Ampliar imagem em tela cheia"
                >
                  <Maximize2 size={13} />
                </button>
              </>
            ) : scene.generatedImageUrl?.startsWith("idb://") ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#131313] text-[#D4AF37] z-10">
                <Loader2 size={22} className="animate-spin mb-1.5 text-[#D4AF37]" />
                <span className="text-[9px] font-mono tracking-widest uppercase font-bold text-slate-400">
                  Carregando Cache...
                </span>
              </div>
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#131313] text-slate-500">
                <ImageIcon size={26} className="text-zinc-600 mb-1.5 animate-pulse" />
                <span className="text-[9px] font-mono tracking-widest uppercase font-bold text-zinc-500">
                  ESTÚDIO DE CENA 16:9
                </span>
                <span className="text-[8px] text-zinc-650 font-sans mt-0.5">
                  Arraste imagens ou use os renderizadores abaixo
                </span>
              </div>
            )}

            {/* Interactive semi-transparent loading overlay that doesn't block copy/clicks on background images */}
            {(scene.renderStatus === "queued" || scene.renderStatus === "rendering") && (
              <div className="absolute inset-0 bg-black/60 backdrop-blur-[1px] flex flex-col items-center justify-center text-center z-20 pointer-events-none">
                <div className="flex flex-col items-center justify-center p-4">
                  <Loader2 className="animate-spin text-[#D4AF37] mb-2" size={24} />
                  <span className="text-[10px] font-mono tracking-widest text-[#D4AF37] uppercase font-bold animate-pulse">
                    {scene.renderStatus === "rendering" ? "Renderizando..." : "Na Fila..."}
                  </span>
                  <span className="text-[8px] text-[#D4AF37] font-mono mt-1.5 uppercase font-bold">
                    via {(() => {
                      const m = scene.selectedModel || scene.promptTargetTool || "";
                      if (m === "gpt-image-2") return "OpenAI GPT-Image 2";
                      if (m === "dall-e-3") return "OpenAI DALL-E 3";
                      if (m === "dall-e-2") return "OpenAI DALL-E 2";
                      if (m === "imagen-3.0-generate-002") return "Google Imagen 3";
                      if (m === "imagen-3.0-fast-generate-001") return "Google Fast Imagen 3";
                      if (m === "gemini-2.5-flash-image" || m === "nano_banana") return "Google Nano Banana (Flash)";
                      return m || "Google Nano Banana";
                    })()}
                  </span>
                  {onCancelRender && scene.renderStatus === "queued" && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCancelRender(scene.id);
                      }}
                      className="mt-3 px-2.5 py-1 text-[9px] uppercase tracking-wider font-mono font-bold bg-rose-950 hover:bg-rose-900 border border-rose-900/50 hover:border-rose-700 text-rose-300 rounded cursor-pointer pointer-events-auto transition-colors"
                      title="Remover esta cena da fila de renderização"
                    >
                      Remover da Fila
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Image Versions Visual Thumbnails Container (Appears only when there are 2 or more versions) */}
            {scene.imageVersions && scene.imageVersions.length >= 2 && (
              <div 
                className="absolute top-3 right-3 flex flex-wrap items-center gap-1.5 bg-black/85 border border-zinc-800 p-1.5 rounded backdrop-blur-md shadow-xl max-w-[220px] sm:max-w-[360px] z-25 max-h-[110px] overflow-y-auto scrollbar-thin"
                onClick={(e) => e.stopPropagation()}
              >
                {scene.imageVersions.map((v, vIdx) => {
                  const isActive = isSameImage(v.url, scene.generatedImageUrl);
                  const letter = v.letter || getLetterFromIndex(vIdx);
                  return (
                    <button
                      key={`${v.id || "version"}-${vIdx}`}
                      type="button"
                      onClick={() => {
                        setOptimisticChat(null);
                        onUpdate(scene.id, {
                          generatedImageUrl: v.url,
                          selectedModel: v.model as any,
                          engineName: v.engineName,
                          renderTimeSeconds: v.renderTimeSeconds,
                          prompt: v.prompt || scene.prompt,
                          description: v.description || scene.description,
                          chatHistory: v.chatHistory || []
                        });
                      }}
                      className={`relative w-12 h-7 bg-zinc-900 border rounded cursor-pointer transition-all overflow-hidden group ${
                        isActive 
                          ? "border-[#D4AF37] scale-105 shadow-[0_0_10px_rgba(212,175,55,0.6)] z-10" 
                          : "border-zinc-800 hover:border-zinc-400 opacity-70 hover:opacity-100"
                      }`}
                      title={`Versão ${letter} (${v.timestamp || ""})${v.model ? ` - ${v.model}` : ""}`}
                    >
                      {v.url ? (
                        <VersionThumbnailImg 
                          url={v.url} 
                          alt={`Versão ${letter}`} 
                        />
                      ) : (
                        <div className="w-full h-full bg-zinc-950 flex items-center justify-center text-[10px] text-zinc-500 font-mono">
                          {letter}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Clean Dedicated AI Control Panel Docked Below Image (No Overlays or Dark Gradients over the Image) */}
          <div className="w-full bg-[#141414] border-t border-zinc-800/80 p-2.5 sm:p-3 text-left space-y-2 mt-auto">
            {/* Context/Style badges moved to left pane */}
            <div className="flex items-center justify-between gap-1.5 pb-1">
              <div className="flex items-center gap-1.5 flex-1 overflow-hidden">
                {/* Left: Modificado, Active Group */}
                {scene.isPromptModified && scene.generatedImageUrl && (
                  <span className="text-[9px] font-mono py-0.5 px-1.5 rounded bg-amber-950/30 text-amber-400 border border-amber-900/30 uppercase font-bold animate-pulse animate-fadeIn shrink-0" title="O prompt ou texto foi modificado desde a última renderização. Considere gerar novamente.">
                    ⚠ Modificado
                  </span>
                )}
                {sceneGroups.map(group => {
                  const otherNums = connectedNumsByGroup(group.id);
                  const tooltipText = otherNums.length
                    ? `${group.name} · Conectada às cenas ${otherNums.join(", ")} (clique para abrir no Modo Grade)`
                    : `${group.name} · Apenas esta cena por enquanto (clique para abrir no Modo Grade)`;
                  return (
                    <button
                      key={group.id}
                      type="button"
                      onClick={() => onOpenConnectionForGroup?.(group.id, scene.id)}
                      className="text-[9px] font-mono py-0.5 px-2 rounded-full uppercase tracking-wider inline-flex items-center gap-1.5 border font-bold animate-fadeIn shrink-0 truncate hover:brightness-125 transition-all cursor-pointer"
                      style={{
                        backgroundColor: `${group.color}18`,
                        color: group.color,
                        borderColor: `${group.color}55`,
                      }}
                      title={tooltipText}
                    >
                      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: group.color }} />
                      <span>{group.name}</span>
                    </button>
                  );
                })}
                {matchedStyle && (
                  <span 
                    className="text-[9px] font-mono py-0.5 px-2 rounded uppercase tracking-wider flex items-center gap-1 border font-bold bg-[#D4AF37]/15 text-[#D4AF37] border-[#D4AF37]/35 animate-fadeIn shrink-0 truncate"
                    title={`Estilo Artístico Aplicado: ${matchedStyle.name}`}
                  >
                    🎨 {matchedStyle.name}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-center shrink-0">
                {/* Center: Imagem Renderizada Toggle */}
                {scene.generatedImageUrl && (
                  <button
                    type="button"
                    onClick={() => onUpdate(scene.id, { disableImageStatus: !scene.disableImageStatus })}
                    className={`text-[9px] font-mono py-0.5 px-1.5 rounded uppercase font-bold cursor-pointer transition-all flex items-center gap-1 ${
                      scene.disableImageStatus
                        ? "bg-zinc-900/50 text-zinc-600 border border-zinc-800 line-through"
                        : "bg-emerald-950/30 text-emerald-400 border border-emerald-900/30"
                    }`}
                    title={scene.disableImageStatus ? "Imagem ignorada (será recriada no Gerar Cenas Vazias)" : "Imagem considerada ativa"}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70 shrink-0"></span>
                    Imagem Renderizada
                  </button>
                )}
              </div>

              <div className="flex items-center justify-end flex-1 gap-1.5">
                {/* Right: Style Tags */}
                {isCaravaggio && (
                  <span className="text-[9px] font-serif py-0.5 px-1.5 rounded bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/20 uppercase tracking-wider shrink-0">
                    ✦ Caravaggio
                  </span>
                )}
                {isUrbanRealism && (
                  <span className="text-[9px] font-sans py-0.5 px-1.5 rounded bg-blue-950/40 text-blue-300 border border-blue-900/30 uppercase tracking-widest shrink-0">
                    ❖ Realismo
                  </span>
                )}
                {!isCaravaggio && !isUrbanRealism && (
                  <span className="text-[9px] font-sans py-0.5 px-1.5 rounded bg-stone-900 text-stone-300 border border-[#333] uppercase shrink-0">
                    ⚙ Auto IA
                  </span>
                )}
              </div>
            </div>

            {/* Line 1: Radio buttons selection for Image Generation Model + Right Aligned Renderizar Button */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] uppercase tracking-wider font-mono text-[#D4AF37] font-bold mr-0.5 shrink-0">
                  Modelo:
                </span>
                <div className="flex items-center gap-3 flex-wrap">
                  {enabledImageModels.map((m) => {
                    let label = "NB2 Lite";
                    if (m === "nano_banana") label = "NB2 Lite";
                    else if (m === "nano_banana_pro") label = "NB Pro";
                    else if (m === "nano_banana_2") label = "NB2";
                    else if (m === "chatgpt_dalle3") label = `OpenAI (${openAiDalleModel || "gpt-image-2"})`;
                    else if (m.startsWith("openai:") || m.startsWith("gpt-image") || m.startsWith("dall-e")) {
                      label = `OpenAI (${m.replace("openai:", "")})`;
                    } else {
                      label = m;
                    }

                    const isOpenAiModel = m.startsWith("openai:") || m.startsWith("gpt-image") || m.startsWith("dall-e") || m === "chatgpt_dalle3";
                    if (isOpenAiModel && !openAiKey) return null;

                    const isChecked = (scene.selectedModel || "nano_banana") === m || (m === "chatgpt_dalle3" && scene.selectedModel === "chatgpt_dalle3");

                    return (
                      <label key={m} className="flex items-center gap-1 cursor-pointer text-[9px] font-mono text-zinc-300 hover:text-white select-none">
                        <input
                          type="radio"
                          name={`card-model-${scene.id}`}
                          value={m}
                          checked={isChecked}
                          onChange={() => onUpdate(scene.id, { selectedModel: m as any })}
                          className="accent-[#D4AF37] cursor-pointer"
                        />
                        <span>{label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Right-aligned Renderizar Button */}
              <button
                type="button"
                onClick={() => handleDirectRender(scene.selectedModel || enabledImageModels[0] || "nano_banana")}
                disabled={isRegenerating || isQueued}
                className="px-2.5 py-1 bg-[#D4AF37] hover:bg-white text-black text-[9px] uppercase font-mono font-bold rounded transition-all flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
                title="Renderizar imagem com o modelo selecionado nesta cartela"
              >
                <Sparkles size={10} />
                <span>Renderizar</span>
              </button>
            </div>

            {/* Line 2: Estúdio AI, Subir do PC, and Limpar Imagem */}
            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-zinc-800/40">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleOpenStudio}
                  className="px-2.5 py-1 bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/45 hover:bg-[#D4AF37] hover:text-black hover:border-transparent text-[9px] uppercase tracking-wider rounded font-bold transition-all flex items-center gap-1 cursor-pointer"
                  title="Abrir estúdio de chat com a IA para refinar imagem de forma iterativa"
                >
                  <Sparkles size={9} />
                  <span>Estúdio AI</span>
                  {(isMarkerGenerating || scene.visualMarkerDraft?.candidate || (scene.visualMarkerDraft?.unappliedAttempts?.length || 0) > 0) && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${isMarkerGenerating ? "bg-[#D4AF37] animate-ping" : "bg-emerald-400"}`}
                      title={isMarkerGenerating ? "Direção Visual gerando candidato..." : "Candidato da Direção Visual pronto para comparar"}
                    />
                  )}
                </button>

                <button
                  type="button"
                  onClick={triggerUpload}
                  className="px-2 py-1 bg-[#161616] hover:bg-zinc-800 text-zinc-300 border border-zinc-805 text-[9px] uppercase font-mono font-bold rounded transition-all flex items-center gap-1 cursor-pointer"
                  title="Subir imagem do computador"
                >
                  <Upload size={9} className="text-[#D4AF37]" />
                  <span>Subir do PC</span>
                </button>
              </div>

              {scene.generatedImageUrl && (
                <div className="flex items-center gap-1.5">
                  <SaveImageToLibrary imageUrl={scene.generatedImageUrl} description={scene.description} onSave={saveSceneAssetToLibrary} />
                  <button
                    type="button"
                    onClick={handleDownloadImage}
                    className="px-2 py-1 text-emerald-400 hover:text-emerald-300 hover:bg-emerald-950/20 border border-emerald-900/40 hover:border-emerald-800 rounded transition-all flex items-center gap-1 cursor-pointer text-[9px] uppercase font-mono font-bold"
                    title="Baixar imagem com nomenclatura correta"
                  >
                    <Download size={9} />
                    <span>Baixar</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleClearImage}
                    className="px-2 py-1 text-rose-400 hover:text-rose-300 hover:bg-rose-950/20 border border-rose-900/40 hover:border-rose-800 rounded transition-all flex items-center gap-1 cursor-pointer text-[9px] uppercase font-mono font-bold"
                    title="Apagar imagem atual deste quadro de cena"
                  >
                    <Trash2 size={9} />
                    <span>Apagar</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <input 
            type="file" 
            ref={fileInputRef} 
            onChange={handleFileChange} 
            accept="image/*" 
            className="hidden" 
          />
        </div>

        {/* Main Content Areas */}
        <div className="flex-1 p-5 flex flex-col gap-4 text-[#E0D8D0]">
          {/* Manual Edit Session Scope: Narration, Visual Description, and Prompt (isolated from Guidelines/Style/Models) */}
          <div
            ref={editSessionRef}
            data-edit-session={isManualEditing ? "active" : "idle"}
            className={`flex flex-col gap-4 rounded transition-colors ${
              isManualEditing ? "ring-1 ring-[#D4AF37]/30 bg-[#121212]/40 p-2 -m-2" : ""
            }`}
          >
          <div className="flex items-center justify-between border-b border-[#333] pb-2.5 gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              {isManualEditing ? (
                <>
                  <button
                    type="button"
                    data-edit-session-keep="true"
                    onClick={handleSaveManualEdit}
                    className="px-2.5 py-1 bg-[#D4AF37]/15 hover:bg-[#D4AF37] text-[#D4AF37] hover:text-black border border-[#D4AF37]/45 text-[10px] uppercase font-bold tracking-wider rounded transition flex items-center gap-1 cursor-pointer"
                    title="Confirmar alterações da sessão na cartela (ou clique fora da caixa de texto)"
                  >
                    <Check size={10} /> Concluir
                  </button>
                  <button
                    type="button"
                    data-edit-session-keep="true"
                    onClick={handleCancelManualEdit}
                    className="px-2.5 py-1 bg-[#262626] hover:bg-zinc-800 border border-[#3a3a3a] text-slate-300 text-[10px] uppercase font-medium rounded transition cursor-pointer"
                    title="Descartar alterações desta sessão (Esc)"
                  >
                    Cancelar (Esc)
                  </button>
                  <span className="text-[9px] text-zinc-500 font-mono hidden sm:inline">
                    Clique fora da caixa para confirmar na cartela · Esc cancela
                  </span>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleOpenManualEdit}
                  className="text-[10px] text-slate-400 hover:text-[#D4AF37] uppercase tracking-wider transition flex items-center gap-1 px-2.5 py-1 bg-[#222]/35 hover:bg-[#222] border border-[#333]/50 rounded cursor-pointer"
                >
                  <Edit3 size={10} /> Editar
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {!isManualEditing && (
                <button
                  type="button"
                  onClick={handleCopyPromptInfo}
                  className="text-[10px] text-slate-400 hover:text-[#D4AF37] uppercase tracking-wider transition flex items-center gap-1.5 px-2.5 py-1 bg-[#222]/35 hover:bg-[#222] border border-[#333]/50 rounded cursor-pointer"
                  title="Copiar todas as instruções de geração que vão para a IA (incluindo texto, estilo, diretrizes e contexto)"
                >
                  {promptInputCopied ? (
                    <>
                      <span>Instruções Copiadas!</span>
                      <Check size={10} className="text-emerald-400" />
                    </>
                  ) : (
                    <>
                      <span>Instruções</span>
                      <Copy size={10} />
                    </>
                  )}
                </button>
              )}
            </div>
          </div>


          {/* Conflict resolution panel when both the user AND a background AI update modified the same field */}
          {isManualEditing && editConflicts.length > 0 && (
            <div
              data-edit-session-keep="true"
              className="bg-amber-950/50 border border-amber-500/60 rounded p-3 space-y-2.5 text-xs animate-fadeIn"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-amber-300 font-mono text-[10px] font-bold uppercase tracking-wider">
                  <AlertTriangle size={13} />
                  <span>Conflito de edição detectado (sua edição × atualização recebida da IA)</span>
                </div>
              </div>
              <p className="text-[11px] text-amber-100/80 leading-snug">
                Escolha abaixo qual versão manter para cada campo alterado simultaneamente. Nenhum texto foi perdido.
              </p>
              <div className="space-y-2">
                {editConflicts.map((c) => {
                  const chosen = editConflictChoices[c.field] || "user";
                  return (
                    <div key={c.field} className="bg-black/60 border border-amber-900/60 rounded p-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-[#D4AF37] font-bold">
                          {c.label}
                        </span>
                        <div className="flex items-center gap-1">
                          {(["user", "incoming", "combine"] as ConflictResolutionChoice[]).map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => setEditConflictChoices((prev) => ({ ...prev, [c.field]: opt }))}
                              className={`px-2 py-0.5 rounded text-[9px] font-mono uppercase font-bold border cursor-pointer transition-all ${
                                chosen === opt
                                  ? "bg-[#D4AF37] text-black border-[#D4AF37]"
                                  : "bg-zinc-900 text-zinc-300 border-zinc-700 hover:border-zinc-500"
                              }`}
                            >
                              {opt === "user" ? "Manter minha edição" : opt === "incoming" ? "Usar atualização da IA" : "Combinar ambos"}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                        <div className="bg-[#0d0d0d] border border-zinc-800 rounded p-2">
                          <span className="block text-[9px] font-mono uppercase text-sky-400 mb-1">Sua edição:</span>
                          <p className="text-stone-200 whitespace-pre-wrap break-words max-h-24 overflow-y-auto">{c.userValue || "(vazio)"}</p>
                        </div>
                        <div className="bg-[#0d0d0d] border border-zinc-800 rounded p-2">
                          <span className="block text-[9px] font-mono uppercase text-emerald-400 mb-1">Atualização recebida (IA):</span>
                          <p className="text-stone-200 whitespace-pre-wrap break-words max-h-24 overflow-y-auto">{c.incomingValue || "(vazio)"}</p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditConflicts([])}
                  className="px-2.5 py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 text-[10px] font-mono uppercase rounded cursor-pointer"
                >
                  Voltar à edição
                </button>
                <button
                  type="button"
                  onClick={handleApplyConflictResolution}
                  className="px-3 py-1 bg-[#D4AF37] hover:bg-white text-black text-[10px] font-mono uppercase font-bold rounded cursor-pointer flex items-center gap-1"
                >
                  <Check size={11} /> Aplicar resolução
                </button>
              </div>
            </div>
          )}

          {/* Container wrapper fixed height to constrain vertical expansion - 280px */}
          <div className="flex flex-col h-[280px] gap-4 shrink-0">
            {/* Narrative & Split row */}
            <div className="space-y-1 shrink-0">
              <label className="text-[9px] uppercase tracking-widest text-[#D4AF37]/75 font-mono block">
                Narração/Texto original
              </label>
              {isManualEditing ? (
                <textarea
                  ref={narrationRef}
                  data-edit-session-keep="true"
                  value={localText}
                  onChange={(e) => {
                    updateLocalText(e.target.value);
                    lastNarrationCursorRef.current = e.target.selectionStart;
                  }}
                  onSelect={(e) => {
                    lastNarrationCursorRef.current = e.currentTarget.selectionStart;
                  }}
                  onKeyUp={(e) => {
                    lastNarrationCursorRef.current = e.currentTarget.selectionStart;
                  }}
                  onClick={(e) => {
                    lastNarrationCursorRef.current = e.currentTarget.selectionStart;
                  }}
                  placeholder="Digite a narração ou texto original da cena..."
                  className="w-full min-h-[40px] max-h-32 bg-[#0a0a0a] border border-[#333] rounded p-3 text-xs text-[#E0D8D0] focus:outline-[#D4AF37]/40 resize-y leading-relaxed placeholder:text-zinc-600 font-sans"
                />
              ) : (
                <div className="bg-transparent border-l-2 border-[#D4AF37]/50 pl-3.5 py-1 text-xs text-[#E0D8D0] italic leading-relaxed font-serif select-text break-words overflow-y-auto max-h-[120px]">
                  {scene.text ? `"${scene.text}"` : <span className="text-zinc-500 font-sans not-italic text-[11px]">(Nenhum texto de narração inserido)</span>}
                </div>
              )}
            {isManualEditing && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 animate-fadeIn">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-edit-session-keep="true"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleSplitClick}
                    className="px-2.5 py-1 bg-[#222] hover:bg-[#D4AF37] hover:text-black text-[9px] uppercase tracking-wider rounded font-bold transition-all flex items-center gap-1 cursor-pointer border border-[#333]"
                    title="Dividir o roteiro na posição atual do cursor para inserir uma nova cena."
                  >
                    <Scissors size={10} />
                    <span>Dividir</span>
                  </button>

                  {index < totalScenes - 1 && (
                    <button
                      type="button"
                      data-edit-session-keep="true"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={handleMergeClick}
                      className="px-2.5 py-1 bg-[#222] hover:bg-[#D4AF37] hover:text-black text-[9px] uppercase tracking-wider rounded font-bold transition-all flex items-center gap-1 cursor-pointer border border-[#333]"
                      title="Fundir este bloco de narração com o bloco inferior."
                    >
                      <Merge size={10} />
                      <span>Mesclar</span>
                    </button>
                  )}

                  {/* Contextual Scene Numbering Toggle right next to Dividir and Mesclar */}
                  {onToggleConsecutiveNumbering && (
                    <div
                      data-edit-session-keep="true"
                      className="flex items-center gap-1.5 bg-zinc-900 border border-[#333] px-2 py-0.5 rounded text-[9px] font-mono sm:ml-1"
                    >
                      <span className="text-zinc-400 uppercase text-[8px] font-bold">Numeração:</span>
                      <div className="flex items-center bg-black/60 p-0.5 rounded border border-[#222]">
                        <button
                          type="button"
                          onClick={() => onToggleConsecutiveNumbering(true)}
                          className={`px-1.5 py-0.5 rounded-sm uppercase font-bold text-[8px] transition-all cursor-pointer ${
                            consecutiveNumbering 
                              ? "bg-[#D4AF37] text-black" 
                              : "text-zinc-400 hover:text-white"
                          }`}
                          title="Exibir numeração linear contínua (01, 02, 03...)"
                        >
                          Linear
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleConsecutiveNumbering(false)}
                          className={`px-1.5 py-0.5 rounded-sm uppercase font-bold text-[8px] transition-all cursor-pointer ${
                            !consecutiveNumbering 
                              ? "bg-[#D4AF37] text-black" 
                              : "text-zinc-400 hover:text-white"
                          }`}
                          title="Exibir subnúmeros hierárquicos para cenas divididas (ex: 4-1, 4-2)"
                        >
                          Subnúmeros
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
            </div>

            {/* Prompts Layout - Dividing the space of the former "Prompt Gerado" */}
            <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-4 min-h-0">
              
              {/* Prompt Amigável (IA) */}
              <div className="bg-[#0a0a0a] border border-[#333] rounded p-3.5 space-y-2 relative flex flex-col justify-between min-h-[140px] flex-1">
                <div className="space-y-2 w-full flex-1 flex flex-col min-h-0">
                  <span className="text-[9px] font-mono tracking-widest text-[#D4AF37]/85 uppercase flex items-center gap-1.5 font-semibold shrink-0">
                    <Sparkles size={10} className="text-[#D4AF37]/85" />
                    Prompt Amigável (IA)
                  </span>
                  {isManualEditing ? (
                    <textarea
                      data-edit-session-keep="true"
                      value={localDescription}
                      onChange={(e) => updateLocalDescription(e.target.value)}
                      className="w-full flex-1 min-h-[60px] bg-[#050505] border border-[#333] rounded p-2 text-xs text-[#E0D8D0] focus:outline-none focus:border-[#D4AF37]/50 resize-y leading-relaxed"
                    />
                  ) : (
                    <div 
                      className="flex-1 min-h-[60px] pl-1 text-[11px] text-slate-400 leading-normal overflow-y-auto select-text font-sans"
                      title={scene.description || "Aguardando diretrizes visuais."}
                    >
                      {scene.description || "Aguardando diretrizes visuais. Clique em 'Regerar Prompt' para acionar o Diretor de Arte AI."}
                    </div>
                  )}
                </div>
              </div>

              {/* Prompt Real (IA) with Icon-Only Copy Button and Trash Can */}
              <div id={`prompt-section-${scene.id}`} className="bg-[#0a0a0a] border border-[#333] rounded p-3.5 space-y-2 relative flex flex-col justify-between min-h-[140px] flex-1">
                <div className="space-y-2 w-full flex-1 flex flex-col min-h-0">
                  <div className="flex items-center justify-between gap-2 pb-0.5 shrink-0">
                    <span className="text-[9px] font-mono tracking-widest text-[#D4AF37] uppercase flex items-center gap-1.5 font-semibold">
                      <Sparkles size={10} className="text-[#D4AF37]" />
                      Prompt Real (IA)
                    </span>
                    
                    <div className="flex items-center gap-1.5">
                      {modelIndicator && (
                        <span
                          className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border ${modelIndicator.colorClass}`}
                          title={modelIndicator.tooltip}
                        >
                          {modelIndicator.label}
                        </span>
                      )}

                      {scene.prompt && 
                       scene.prompt.trim() !== "" && 
                       !scene.prompt.includes("Aguardando") && 
                       !scene.description?.includes("Cena extraída da narração em áudio") && (
                        <button
                          type="button"
                          data-edit-session-keep="true"
                          onClick={() => {
                            if (isManualEditingRef.current) {
                              updateLocalPrompt("");
                              updateLocalDescription("");
                            } else {
                              onUpdate(scene.id, { prompt: "", description: "" });
                            }
                          }}
                          className="p-1.5 text-rose-400 hover:text-white hover:bg-rose-950/30 border border-rose-900/40 hover:border-rose-800 rounded cursor-pointer transition-all shadow-md flex items-center justify-center"
                          title="Limpar prompt (Marcar como vazio para regeração em lote)"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleCopyPrompt}
                        className="p-1.5 text-[#D4AF37] hover:text-[#fff] hover:bg-[#141414] border border-[#333] rounded cursor-pointer transition-all shadow-md flex items-center justify-center"
                        title="Copiar prompt"
                      >
                        {copied ? (
                          <Check size={11} className="text-emerald-400" />
                        ) : (
                          <Copy size={11} />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Prompt Generation Error Notification */}
                  {(scene.promptQueueStatus === "failed" || scene.promptError) && (
                    <div className="p-2 bg-rose-950/40 border border-rose-800/60 rounded text-[10px] text-rose-300 font-mono space-y-1 animate-fadeIn shrink-0">
                      <div className="font-bold flex items-center gap-1 text-rose-400">
                        <AlertTriangle size={12} className="shrink-0" />
                        <span>⚠️ NÃO FOI POSSÍVEL GERAR O PROMPT</span>
                      </div>
                      <p className="text-[9px] leading-relaxed text-rose-200">
                        {scene.promptError || "O modelo de IA selecionado não pôde concluir a geração do prompt."}
                      </p>
                    </div>
                  )}
                  
                  {isManualEditing ? (
                    <textarea
                      data-edit-session-keep="true"
                      value={localPrompt}
                      onChange={(e) => updateLocalPrompt(e.target.value)}
                      className="w-full flex-1 min-h-[60px] bg-[#050505] border border-[#333] rounded p-2 text-[11px] text-stone-300 font-mono focus:outline-none focus:border-[#D4AF37]/50 resize-y leading-relaxed"
                    />
                  ) : (
                    <div 
                      className="flex-1 min-h-[60px] pl-1 text-[11px] text-stone-300 font-mono leading-relaxed overflow-y-auto select-all"
                      title={scene.prompt || "Aguardando prompt de cena."}
                    >
                      {scene.prompt || "Configure ou gere seu prompt de cena..."}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
          </div>

          {/* New Generation Guidelines & Setup Area */}
          <div className="bg-[#141414] border border-[#2b2b2b] rounded p-4 space-y-4">
            {/* Free Text Creative Direction / Guidelines & Visual Droplet column */}
            <div className="space-y-1">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center">
                <label className="text-[9px] uppercase tracking-wider text-[#D4AF37]/80 font-mono font-bold block">
                  Instruções para criação
                </label>
                <button type="button" className="px-2.5 py-1 rounded border border-[#D4AF37]/45 bg-[#D4AF37]/10 text-[#D4AF37] hover:bg-[#D4AF37] hover:text-black text-[9px] font-bold uppercase tracking-wider transition-colors cursor-pointer" onClick={() => { commitGuidelines(localGuidelines); setAssetPanelRequest(v => v + 1); }}>@ Elementos da cena</button>
              </div>
              
              {scene.globalGenerationGuidelines && scene.globalGenerationGuidelines.trim() && (
                <div
                  className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#101010] border border-[#D4AF37]/25 text-[10px] text-zinc-400"
                  title={`Instrução global aplicada separadamente (a instrução individual desta cartela tem prioridade máxima): ${scene.globalGenerationGuidelines}`}
                >
                  <span className="truncate">
                    <strong className="text-[#D4AF37]/80 font-mono uppercase text-[9px] mr-1">Global:</strong>
                    {scene.globalGenerationGuidelines}
                  </span>
                  <button
                    type="button"
                    onClick={() => onUpdate(scene.id, { globalGenerationGuidelines: undefined })}
                    className="text-zinc-500 hover:text-rose-400 shrink-0 cursor-pointer px-1"
                    title="Remover instrução global desta cartela (mantém a instrução individual)"
                  >
                    ✕
                  </button>
                </div>
              )}

              <div className="flex gap-2 items-stretch">
                <SceneAssetInstructions sceneId={scene.id} value={localGuidelines} sceneText={scene.text}
                  openRequest={assetPanelRequest}
                  contextText={`${scene.globalGenerationGuidelines || ""}\n${scene.prompt || ""}`}
                  refs={scene.assetRefs || []} entries={libraryEntries} mode={scene.assetReferenceMode || "images"}
                  onMode={mode => onUpdate(scene.id, { assetReferenceMode: mode })}
                  onFocusChange={isFocused => setGuidelinesSessionFocus(guidelinesSyncSessionRef.current, isFocused)}
                  onChange={val => {
                    setLocalGuidelines(val);
                    if (guidelinesSyncTimerRef.current) clearTimeout(guidelinesSyncTimerRef.current);
                    guidelinesSyncTimerRef.current = setTimeout(() => commitGuidelines(val), 500);
                  }}
                  onCommit={commitSceneAssets} onGenerate={andGenerateImage => { if (!isRegenerating && !isQueued) onRegenerate(index, andGenerateImage); }}
                  onSaveToLibrary={saveSceneAssetToLibrary} hasImage={Boolean(scene.generatedImageUrl)}
                  onCaptureImage={async ref => ({ ...ref, overrides: { ...ref.overrides, referenceImages: [...ref.overrides.referenceImages,
                    { id: crypto.randomUUID(), name: `Cena ${scene.sceneNumber || index + 1}`, purpose: "identity", url: await cacheAssetImage(await imageDataUrl(scene.generatedImageUrl!)) }
                  ] } })}
                />

                {/* Right block: Two generation buttons and Droplet */}
                <div className="flex flex-col gap-1.5 shrink-0 w-[115px]">
                  {/* Button 1: Gerar Prompt */}
                  <button
                    type="button"
                    onClick={() => {
                      commitGuidelines(localGuidelines);
                      onRegenerate(index, false);
                    }}
                    disabled={isRegenerating || isQueued}
                    className={`h-[35px] border border-[#D4AF37]/35 text-[#D4AF37] bg-black hover:bg-[#D4AF37]/10 text-[9px] uppercase tracking-wider transition-all flex items-center justify-center gap-1 cursor-pointer rounded px-1.5 ${
                      isRegenerating || isQueued ? "animate-pulse opacity-50 cursor-wait" : ""
                    }`}
                    title="Regerar apenas o prompt — Ctrl+Shift+Enter nas instruções"
                  >
                    {isRegenerating ? (
                      <RefreshCw size={10} className="animate-spin" />
                    ) : isQueued ? (
                      <Clock size={10} className="animate-pulse text-[#D4AF37]/80" />
                    ) : (
                      <RefreshCw size={10} />
                    )}
                    <span className="font-bold text-center leading-tight">
                      {isRegenerating ? "Gerando..." : isQueued ? "Fila..." : (scene.prompt ? "Regerar Prompt" : "Gerar Prompt")}
                    </span>
                  </button>

                  {/* Button 2: Prompt + IMG */}
                  <button
                    type="button"
                    onClick={() => {
                      commitGuidelines(localGuidelines);
                      onRegenerate(index, true);
                    }}
                    disabled={isRegenerating || isQueued}
                    className="h-[35px] bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black border border-[#D4AF37]/80 hover:border-[#D4AF37] text-[#D4AF37] text-[9px] uppercase tracking-wider rounded transition-colors flex items-center justify-center gap-1 cursor-pointer font-bold px-2 flex-1 disabled:opacity-50 disabled:cursor-wait"
                    title="Gerar prompt e imagem — Ctrl+Enter nas instruções"
                  >
                    <Sparkles size={10} />
                    <span>Prompt +IMG</span>
                  </button>

                  {/* Compact Visual Instruction Droplet Zone */}
                  <div 
                    onDragOver={(e) => { e.preventDefault(); setIsDraggingVisualInstruction(true); }}
                    onDragLeave={() => setIsDraggingVisualInstruction(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDraggingVisualInstruction(false);
                      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        processVisualInstructionFile(e.dataTransfer.files[0]);
                      }
                    }}
                    onClick={() => visualInstructionInputRef.current?.click()}
                    className={`h-[34px] border-2 border-dashed rounded flex flex-col items-center justify-center cursor-pointer relative overflow-hidden transition-all text-center ${
                      isDraggingVisualInstruction
                        ? "border-[#D4AF37] bg-[#D4AF37]/10"
                        : scene.visualInstructionImage
                        ? "border-zinc-850 bg-[#050505]"
                        : "border-zinc-850/80 bg-[#050505]/45 hover:border-zinc-700 hover:bg-[#050505]"
                    }`}
                    title="Imagem de referência para esta cena"
                  >
                    <input 
                      ref={visualInstructionInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          processVisualInstructionFile(e.target.files[0]);
                        }
                      }}
                    />

                    {scene.visualInstructionImage ? (
                      <div className="absolute inset-0 group flex items-center justify-center">
                        <img 
                          src={scene.visualInstructionImage} 
                          alt="Instrução Visual" 
                          className="w-full h-full object-cover"
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                        />
                        <div className="absolute inset-0 bg-black/85 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleClearVisualInstruction(e);
                            }}
                            className="p-1 rounded bg-rose-950 hover:bg-rose-900 text-rose-300 border border-rose-800 transition-colors"
                            title="Remover referência"
                          >
                            <X size={10} />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center p-1 text-slate-500">
                        <Upload size={12} className="text-zinc-500 mb-0.5" />
                        <span className="text-[8px] font-mono tracking-wider uppercase font-bold text-zinc-500 leading-none">
                          Ref visual
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
              {/* Style override dropdown */}
              <div className="space-y-1">
                <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                  Estilo de Imagem (Cena)
                </label>
                <select
                  value={localSceneStyle}
                  onChange={(e) => {
                    const val = e.target.value as StylePreference;
                    setLocalSceneStyle(val);
                    onUpdate(scene.id, { sceneStylePreference: val });
                  }}
                  className="w-full bg-[#050505] border border-[#333] hover:border-[#555] rounded px-2 py-1 text-xs text-[#E0D8D0] focus:outline-none focus:border-[#D4AF37]/50 cursor-pointer"
                >
                  <option value="auto">Auto (Detectar do Projeto)</option>
                  {(artisticStyles && artisticStyles.length > 0 ? artisticStyles : [
                    { id: "caravaggio", name: "✦ Caravaggio (Chiaroscuro)", prompt: "", autoDetectKeywords: "" },
                    { id: "urban_realism", name: "❖ Realismo Urbano (Rústico)", prompt: "", autoDetectKeywords: "" }
                  ]).map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* AI Model dropdown */}
              <div className="space-y-1">
                <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block flex items-center justify-between">
                  <span>Modelo de IA (Prompt)</span>
                  {localAiModel && !enabledPromptModels.includes(localAiModel) && !enabledPromptModels.includes(`ollama:${localAiModel.replace(/^ollama:/, "")}`) && (
                    <span className="text-[8px] text-rose-400 font-bold uppercase tracking-wider animate-pulse">⚠️ Offline / Desativado</span>
                  )}
                </label>
                <div className="flex gap-1.5">
                  {(() => {
                    const isUnconfigured = !!(localAiModel && !enabledPromptModels.includes(localAiModel) && !enabledPromptModels.includes(`ollama:${localAiModel.replace(/^ollama:/, "")}`));
                    return (
                      <select
                        value={
                          isUnconfigured
                            ? localAiModel
                            : (availableModels?.gemini?.text || []).includes(localAiModel) || 
                              (availableModels?.openai?.text || []).includes(localAiModel) || 
                              localAiModel === "ollama" ||
                              localAiModel.startsWith("ollama:") ||
                              ollamaModels.includes(localAiModel)
                                ? localAiModel 
                                : (localAiModel === "" ? "" : "custom")
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val !== "custom") {
                            setLocalAiModel(val);
                            onUpdate(scene.id, { promptAiModel: val });
                          } else {
                            setLocalAiModel("");
                            onUpdate(scene.id, { promptAiModel: "" });
                          }
                        }}
                        className={`w-full min-w-0 rounded px-2 py-1 text-xs focus:outline-none cursor-pointer truncate transition-all ${
                          isUnconfigured
                            ? "bg-rose-950/60 border border-rose-500 text-rose-300 font-bold shadow-[0_0_10px_rgba(244,63,94,0.4)]"
                            : "bg-[#050505] border border-[#333] hover:border-[#555] text-[#E0D8D0] focus:border-[#D4AF37]/50"
                        }`}
                        title={localAiModel ? `Modelo selecionado: ${localAiModel}${isUnconfigured ? " (Desativado / Offline nas configurações)" : ""}` : "Selecione o modelo de IA"}
                      >
                        {isUnconfigured && (
                          <optgroup label="⚠️ Desativado / Offline">
                            <option value={localAiModel} className="text-rose-400 font-bold bg-rose-950">
                              ⚠️ {formatModelDisplayName(localAiModel)} (Desativado / Offline)
                            </option>
                          </optgroup>
                        )}
                        <optgroup label="Google Gemini">
                          {(availableModels?.gemini?.text || ["gemini-3.5-flash", "gemini-2.5-flash", "gemini-1.5-pro"])
                            .filter((m) => enabledPromptModels.includes(m))
                            .map((m) => (
                              <option key={m} value={m} title={m}>
                                {formatModelDisplayName(m)}
                              </option>
                            ))}
                        </optgroup>
                        <optgroup label="OpenAI GPT">
                          {(availableModels?.openai?.text || ["gpt-4o-mini", "gpt-4o"])
                            .filter((m) => enabledPromptModels.includes(m))
                            .map((m) => (
                              <option key={m} value={m} title={m}>
                                {formatModelDisplayName(m)}
                              </option>
                            ))}
                        </optgroup>
                        {ollamaModels && ollamaModels.length > 0 && (
                          <optgroup label="Ollama Local">
                            {ollamaModels
                              .filter((m) => enabledPromptModels.includes(`ollama:${m}`) || enabledPromptModels.includes(m))
                              .map((m) => (
                                <option key={`ollama-${m}`} value={`ollama:${m}`} title={m}>
                                  Ollama: {formatModelDisplayName(m)}
                                </option>
                              ))}
                          </optgroup>
                        )}
                      </select>
                    );
                  })()}

                  {(!(availableModels?.gemini?.text || []).includes(localAiModel) && 
                    !(availableModels?.openai?.text || []).includes(localAiModel) && 
                    !ollamaModels.includes(localAiModel) && 
                    !localAiModel.startsWith("ollama:") && 
                    localAiModel !== "ollama" || 
                    localAiModel === "") && (
                    <input
                      type="text"
                      value={localAiModel}
                      placeholder="Modelo ID"
                      onChange={(e) => {
                        const val = e.target.value;
                        setLocalAiModel(val);
                        onUpdate(scene.id, { promptAiModel: val });
                      }}
                      className="w-24 bg-[#050505] border border-[#333] rounded px-2 py-1 text-xs text-[#E0D8D0] focus:outline-none focus:border-[#D4AF37]/50 font-mono"
                    />
                  )}
                </div>
              </div>

              {/* Destination Tool dropdown */}
              <div className="space-y-1">
                <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                  Ferramenta de Destino
                </label>
                <select
                  value={["Nano Banana", "Flux.1", "Flux.2", "ChatGPT"].includes(localTargetTool) ? localTargetTool : "Nano Banana"}
                  onChange={(e) => {
                    const val = e.target.value;
                    setLocalTargetTool(val);
                    onUpdate(scene.id, { promptTargetTool: val });
                  }}
                  className="w-full bg-[#050505] border border-[#333] hover:border-[#555] rounded px-2 py-1 text-xs text-[#E0D8D0] focus:outline-none focus:border-[#D4AF37]/50 cursor-pointer"
                >
                  <option value="Nano Banana">Nano Banana</option>
                  <option value="Flux.2">Flux.2</option>
                  <option value="Flux.1">Flux.1</option>
                  <option value="ChatGPT">ChatGPT (Dall-E 3)</option>
                </select>
              </div>
            </div>
          </div>

          {scene.renderStatus === "failed" && scene.renderError && (
            <div className="bg-rose-950/35 border border-rose-900/50 p-3 rounded text-[10px] text-rose-300 flex items-start gap-2.5 animate-fadeIn">
              <AlertCircle size={14} className="text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-1.5">
                <div>
                  <span className="font-bold uppercase tracking-wider block text-rose-400">Falha na Geração:</span>
                  <p className="mt-0.5 font-sans leading-relaxed text-slate-300">{scene.renderError}</p>
                </div>
                <button
                  type="button"
                  onClick={handleQueueImage}
                  className="px-2.5 py-0.5 bg-rose-900/40 hover:bg-rose-900 text-rose-100 text-[9px] uppercase tracking-wider rounded font-mono font-bold border border-rose-800 transition-colors cursor-pointer"
                >
                  Tentar Novamente
                </button>
              </div>
            </div>
          )}

        </div>
      </div>

      {/* UNIFIED ESTÚDIO AI MODAL (Image + Visual Markers + General Chat + References + Comparator) */}
      {isStudioOpen && createPortal(
        <div 
          className="fixed inset-0 z-[9999] flex items-center justify-center p-2.5 sm:p-5 bg-black/95 backdrop-blur-md animate-fadeIn"
          role="dialog"
          aria-label="Estúdio AI"
          onWheel={(e) => e.stopPropagation()}
        >
          <div 
            className="bg-[#101010] border border-[#2b2b2b] rounded-lg shadow-2xl max-w-[1440px] w-full flex flex-col h-[92vh] max-h-[92vh] overflow-hidden text-[#E4DCD3]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Unified Modal Header (no mode tabs!) */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2b2b2b] px-5 py-2.5 bg-[#141414] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                {isMarkerGenerating ? (
                  <Loader2 size={16} className="text-[#D4AF37] animate-spin shrink-0" />
                ) : (
                  <Crosshair size={16} className="text-[#D4AF37] shrink-0" />
                )}
                <div className="min-w-0">
                  <h3 className="text-sm font-bold tracking-widest uppercase text-white font-mono flex items-center gap-2">
                    <span>Estúdio AI</span>
                    <span className="text-[9.5px] text-[#D4AF37] px-1.5 py-0.5 bg-[#D4AF37]/10 rounded border border-[#D4AF37]/25 font-bold">
                      Cena #{sceneNumText} ({index + 1}/{totalScenes})
                    </span>
                  </h3>
                  <p className="text-[9px] font-mono text-zinc-500 uppercase tracking-wider truncate">
                    Escolha a imagem ativa e o fundo de edição · As marcações ficam preservadas
                  </p>
                </div>
              </div>
              
              <button 
                type="button"
                onClick={handleCloseStudioWithFlush}
                className="min-h-8 px-3 py-1.5 text-zinc-400 hover:text-white transition cursor-pointer text-xs uppercase tracking-widest font-mono border border-zinc-800 hover:border-zinc-500 rounded bg-[#1c1c1c]"
                title="Fechar estúdio (confirma textos pendentes no rascunho)"
              >
                Fechar ×
              </button>
            </div>

            <StudioVisualMarker
              sceneId={scene.id}
              activeSceneImageUrl={scene.generatedImageUrl}
              imageVersions={scene.imageVersions || []}
              sceneText={scene.text}
              sceneDescription={scene.description}
              scenePrompt={scene.prompt}
              draft={scene.visualMarkerDraft}
              chatHistory={activeChatHistory}
              isGenerating={isMarkerGenerating}
              generationError={markerError}
              selectedImageModel={selectedChatModel}
              enabledImageModels={enabledImageModels}
              selectedPromptModel={selectedPromptModel}
              enabledPromptModels={enabledPromptModels}
              openAiKey={openAiKey}
              openAiModel={openAiModel}
              openAiDalleModel={openAiDalleModel}
              onSelectImageModel={setSelectedChatModel}
              onSelectPromptModel={setSelectedPromptModel}
              onChangeDraft={(nextDraft) => onUpdateMarkerDraft?.(scene.id, nextDraft)}
              onGenerateCorrection={(payload) => onRunVisualMarker?.(scene.id, payload)}
              onApplyCandidateToScene={(explicitAttempt, latestDraft) => onApplyMarkerCandidate?.(scene.id, explicitAttempt, latestDraft)}
              onApplyHistoryImageToScene={(msg) => handleSelectChatImage(msg)}
              onContinueEditingCandidate={() => onContinueEditingMarkerCandidate?.(scene.id)}
              onDismissWithoutApproval={(latestDraft) => onDismissStudioDraft?.(scene.id, latestDraft)}
              onZoomImage={(url) => setZoomedImageUrl(url)}
              flushRef={studioFlushRef}
            />
          </div>
        </div>,
        document.body
      )}

      {/* FULL-RESOLUTION LIGHTBOX ZOOM MODAL */}
      {zoomedImageUrl && createPortal(
        <div 
          className="fixed inset-0 z-[999999] bg-black/90 backdrop-blur-xl flex flex-col items-center justify-center p-4 sm:p-8 animate-fadeIn cursor-pointer select-none"
          onClick={() => setZoomedImageUrl(null)}
          role="dialog"
        >
          <div className="relative max-w-7xl max-h-[90vh] w-full flex flex-col items-center justify-center">
            <img
              src={zoomedImageUrl}
              alt="Imagem Ampliada"
              className="max-w-full max-h-[82vh] object-contain rounded-lg border border-[#D4AF37]/40 shadow-[0_0_50px_rgba(212,175,55,0.25)]"
              referrerPolicy="no-referrer"
            />
            <div className="mt-3 px-4 py-1.5 bg-black/80 border border-zinc-800 rounded-full text-zinc-300 text-[10px] font-mono uppercase tracking-widest flex items-center gap-2">
              <span>Clique na tela ou pressione ESC para fechar</span>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

export default React.memo(StoryboardCardComponent);
