import { sceneDisplayNumber } from "./lib/sceneNumber";
import React, { useState, useEffect, useRef, useMemo } from "react";
import JSZip from "jszip";
import { StoryboardScene, StylePreference, ArchivedImage, ConnectionGroup, ArtisticStyle, ImageVersion, VisualAnnotation, VisualMarkerDraft, VisualReferenceImage, VisualStudioAttempt } from "./types";
import ScriptInputArea from "./components/ScriptInputArea";
import StoryboardCard from "./components/StoryboardCard";
import { SAMPLE_SCRIPTS } from "./data/samples";
import { generateFCPXML, generateVegasXML, generateEDL, alignAudioToExistingScenes, getSceneFilename, TimedWord } from "./lib/timecodeUtils";
import {
  mergeSceneAndGlobalGuidelines,
  resolveEffectiveGlobalGuidelines,
  shouldQueueScenePrompt,
  resolvePromptModelRouting,
  buildBatchImageRenderPrompt,
  createQueueOperationController,
} from "./lib/batchGenerationUtils";
import {
  resolveSplitDraftFields,
  resolveMergeDraftFields,
  type SplitDraftEdits,
  type MergeDraftEdits,
} from "./lib/editSessionUtils";
import {
  attemptFromCandidate,
  beginContinueEditingOnCandidate,
  buildUnifiedReferenceManifest,
  buildVisualDirectionPrompt,
  createCleanMarkerDraft,
  dismissStudioDraftWithoutApproval,
  markAttemptApprovedInDraft,
  upsertUnappliedAttempt,
} from "./lib/visualAnnotations";
import type { UnifiedStudioGeneratePayload } from "./components/StudioVisualMarker";
import { detectFaceFocalPoint } from "./lib/faceDetector";
import { Sparkles, Film, Compass, Download, HelpCircle, RefreshCw, AlertCircle, AlertTriangle, Plus, Info, Key, Eye, EyeOff, Lock, Check, CheckCircle2, Loader2, FileText, Save, Upload, Undo, Redo, Settings, Sliders, History, X, Trash2, Image, Copy, Link as LinkIcon, Unlink, HardDrive, Cpu, Mic, Edit3, FolderOpen, Folder } from "lucide-react";
import { getCachedImage, setCachedImage, getCacheSizeMB, clearCache } from "./lib/cacheStore";
import { prepareImageBlobForDownload } from "./lib/imageUtils";
import { motion, AnimatePresence } from "motion/react";
import ProjectSaveMenu from "./components/ProjectSaveMenu";
import ProjectOpenMenu from "./components/ProjectOpenMenu";
import OpenAiTranscriptionModelRadios from "./components/OpenAiTranscriptionModelRadios";
import { useProjectPersistence, DocumentResult, DocumentLocation, documentRequest, isNetworkFetchError } from "./lib/useProjectPersistence";

function setLocalStorageItemSafely(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (e: any) {
    const isQuotaError = 
      e.name === "QuotaExceededError" || 
      e.name === "NS_ERROR_DOM_QUOTA_REACHED" || 
      String(e).toLowerCase().includes("quota") ||
      String(e).toLowerCase().includes("exceeded");
      
    if (isQuotaError) {
      try {
        if (key === "ethos_storyboard_scenes") {
          const scenes = JSON.parse(value);
          if (Array.isArray(scenes)) {
            // Remove massive Base64 strings to preserve user session flow text and guidelines without crashing
            const cleaned = scenes.map((s) => {
              const copy = { ...s };
              if (copy.generatedImageUrl?.startsWith("data:")) {
                copy.generatedImageUrl = undefined;
              }
              if (copy.visualInstructionImage?.startsWith("data:")) {
                copy.visualInstructionImage = undefined;
              }
              if (Array.isArray(copy.imageVersions)) {
                copy.imageVersions = copy.imageVersions.map((v: any) => {
                  if (v.url?.startsWith("data:")) {
                    return { ...v, url: undefined };
                  }
                  return v;
                });
              }
              if (copy.visualMarkerDraft) {
                copy.visualMarkerDraft = {
                  ...copy.visualMarkerDraft,
                  baseImage: copy.visualMarkerDraft.baseImage?.url?.startsWith("data:")
                    ? { ...copy.visualMarkerDraft.baseImage, url: "" }
                    : copy.visualMarkerDraft.baseImage,
                  generalReferences: Array.isArray(copy.visualMarkerDraft.generalReferences)
                    ? copy.visualMarkerDraft.generalReferences.filter((r: any) => !r?.url?.startsWith("data:"))
                    : undefined,
                  annotations: Array.isArray(copy.visualMarkerDraft.annotations)
                    ? copy.visualMarkerDraft.annotations.map((ann: any) =>
                        ann?.referenceImage?.url?.startsWith("data:")
                          ? { ...ann, referenceImage: undefined }
                          : ann
                      )
                    : [],
                  candidate: copy.visualMarkerDraft.candidate?.url?.startsWith("data:")
                    ? undefined
                    : copy.visualMarkerDraft.candidate,
                  originCheckpoint: copy.visualMarkerDraft.originCheckpoint?.baseImage?.url?.startsWith("data:")
                    ? undefined
                    : copy.visualMarkerDraft.originCheckpoint,
                  unappliedAttempts: Array.isArray(copy.visualMarkerDraft.unappliedAttempts)
                    ? copy.visualMarkerDraft.unappliedAttempts.filter((u: any) => !u?.imageUrl?.startsWith("data:"))
                    : undefined,
                };
              }
              return copy;
            });
            localStorage.setItem(key, JSON.stringify(cleaned));
            return;
          }
        } else if (key === "ethos_storyboard_image_archive") {
          const archive = JSON.parse(value);
          if (Array.isArray(archive)) {
            // Filter out base64 images from the local cache archive to keep it extremely slim
            const cleaned = archive.filter((item: any) => !item.url?.startsWith("data:"));
            localStorage.setItem(key, JSON.stringify(cleaned));
            return;
          }
        }
      } catch (innerErr) {
        // Silent fallback
      }
    }
    console.info(`[Storage Helper] Silently managed localStorage save fallback for key: ${key}`);
  }
}

export const getLetterFromIndex = (index: number): string => {
  let letter = "";
  let temp = index;
  while (temp >= 0) {
    letter = String.fromCharCode(65 + (temp % 26)) + letter;
    temp = Math.floor(temp / 26) - 1;
  }
  return letter;
};

const DEFAULT_ARTISTIC_STYLES: ArtisticStyle[] = [
  {
    id: "caravaggio",
    name: "Caravaggio",
    prompt: "Style: Caravaggio (Medieval Baroque Chiaroscuro). High contrast chiaroscuro, deep shadows, dramatic golden direct lighting, earthy tones (ochres, deep reds, sienna), realistic human faces with raw emotion, historical religious/biblical setting, emotional weight, dramatic light rays.",
    autoDetectKeywords: "caravaggio, chiaroscuro, barroco, medieval, religioso, bíblico, cristo, santo, igreja"
  },
  {
    id: "urban_realism",
    name: "Urbano BR",
    prompt: "Style: Brazilian Street Realism (Cotidiano Brasileiro). Vibrant real color palette, raw authentic street photography style, brazilian urban elements (favelas, paved alleyways, colorful humble houses, street vendors, graffiti, dogs), soft sunset backlight, rich documentary style textures.",
    autoDetectKeywords: "brasil, brasileiro, favela, rua, sampa, copacabana, cotidiano, urbano, samba, periferia, boteco"
  }
];

const PromptHoverTooltip = ({ promptText }: { promptText: string }) => {
  const [showTooltip, setShowTooltip] = useState(false);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  const handleMouseEnter = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setShowTooltip(true);
    }, 1000);
  };

  const handleMouseLeave = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setShowTooltip(false);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <div 
      onMouseEnter={handleMouseEnter} 
      onMouseLeave={handleMouseLeave} 
      className="relative flex-1"
    >
      <div className="line-clamp-2 text-[8px] text-slate-400 italic cursor-help">
        {promptText}
      </div>

      {showTooltip && (
        <div 
          className="absolute left-0 right-0 bottom-full mb-1.5 z-[999999] bg-[#0c0c0c] text-zinc-200 border border-[#D4AF37] p-3 rounded-lg shadow-[0_0_25px_rgba(212,175,55,0.35)] text-[9px] font-mono leading-relaxed max-h-48 overflow-y-auto animate-fadeIn select-text pointer-events-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-zinc-800 pb-1 mb-1.5">
            <span className="text-[8px] font-mono text-[#D4AF37] uppercase font-bold">
              Prompt de Imagem Completo (EN)
            </span>
            <span className="text-[7.5px] text-zinc-500 font-mono">1s hover</span>
          </div>
          <p className="text-zinc-300 font-mono text-[8.5px] whitespace-pre-wrap leading-normal">{promptText}</p>
        </div>
      )}
    </div>
  );
};

export const getCanonicalImageKey = (item: { url?: string; sceneId?: string; letter?: string } | string | undefined): string => {
  if (!item) return "";
  if (typeof item === "object") {
    if (item.sceneId && item.letter) {
      return `scene:${item.sceneId}_${item.letter}`;
    }
    return getCanonicalImageKey(item.url);
  }
  const urlStr = item;
  if (urlStr.includes("/imagens/")) {
    const filename = urlStr.split("/imagens/").pop()?.split("?")[0];
    if (filename) return `file:${filename}`;
  }
  if (urlStr.includes("/assets/")) {
    const filename = urlStr.split("/assets/").pop()?.split("?")[0];
    if (filename) return `file:${filename}`;
  }
  if (urlStr.startsWith("idb://")) {
    return `idb:${urlStr.replace("idb://", "")}`;
  }
  if (urlStr.startsWith("data:")) {
    const payload = urlStr.split(",")[1] || urlStr;
    return `b64:${payload.length}_${payload.slice(0, 32)}_${payload.slice(-32)}`;
  }
  return urlStr;
};

export const isSameImage = (url1: string | undefined, url2: string | undefined): boolean => {
  if (!url1 || !url2) return false;
  if (url1 === url2) return true;
  const k1 = getCanonicalImageKey(url1);
  const k2 = getCanonicalImageKey(url2);
  return k1 !== "" && k1 === k2;
};

export const sanitizeArchiveArray = (items: ArchivedImage[]): ArchivedImage[] => {
  if (!Array.isArray(items)) return [];
  const keyMap = new Map<string, ArchivedImage>();

  items.forEach((item) => {
    if (!item || !item.url) return;
    const key = getCanonicalImageKey(item);
    const existing = keyMap.get(key);
    if (!existing) {
      keyMap.set(key, item);
    } else {
      if (item.url.startsWith("/projects/") && !existing.url.startsWith("/projects/")) {
        keyMap.set(key, item);
      }
    }
  });

  return Array.from(keyMap.values());
};

interface ModelPriceInfo {
  priceRank: number;
  priceLabel: string;
  updatedAt: string;
}

const MODEL_PRICES: Record<string, ModelPriceInfo> = {
  // Gemini Prompt Models
  "gemini-2.0-flash-lite": { priceRank: 1, priceLabel: "$0.075 / 1M tokens", updatedAt: "06/08/2026" },
  "gemini-2.5-flash": { priceRank: 2, priceLabel: "$0.10 / 1M tokens", updatedAt: "06/08/2026" },
  "gemini-3.5-flash": { priceRank: 3, priceLabel: "$0.15 / 1M tokens", updatedAt: "06/08/2026" },
  "gemini-3.6-flash": { priceRank: 4, priceLabel: "$0.15 / 1M tokens", updatedAt: "06/08/2026" },
  "gemini-1.5-flash": { priceRank: 5, priceLabel: "$0.15 / 1M tokens", updatedAt: "06/08/2026" },
  "gemini-2.5-pro": { priceRank: 6, priceLabel: "$1.25 / 1M tokens", updatedAt: "06/08/2026" },
  "gemini-3.5-pro": { priceRank: 7, priceLabel: "$1.25 / 1M tokens", updatedAt: "06/08/2026" },
  "gemini-1.5-pro": { priceRank: 8, priceLabel: "$1.25 / 1M tokens", updatedAt: "06/08/2026" },

  // Gemini Image Models
  "imagen-3.0-fast-001": { priceRank: 1, priceLabel: "$0.02 / imagem", updatedAt: "06/08/2026" },
  "imagen-3.0-generate-002": { priceRank: 2, priceLabel: "$0.03 / imagem", updatedAt: "06/08/2026" },
  "nano_banana": { priceRank: 1, priceLabel: "Gratuito (Shared)", updatedAt: "06/08/2026" },
  "nano_banana_pro": { priceRank: 2, priceLabel: "Gratuito (High Contrast)", updatedAt: "06/08/2026" },
  "nano_banana_2": { priceRank: 3, priceLabel: "Gratuito (Fine Art)", updatedAt: "06/08/2026" },

  // OpenAI Prompt Models
  "gpt-5-nano": { priceRank: 1, priceLabel: "$0.05 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-5-nano-2025-08-07": { priceRank: 2, priceLabel: "$0.05 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-4o-mini": { priceRank: 3, priceLabel: "$0.15 / 1M tokens", updatedAt: "06/08/2026" },
  "o3-mini": { priceRank: 4, priceLabel: "$1.10 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-5-mini": { priceRank: 5, priceLabel: "$1.50 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-4o": { priceRank: 6, priceLabel: "$2.50 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-5.2": { priceRank: 7, priceLabel: "$2.50 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-5.6-terra": { priceRank: 8, priceLabel: "$3.00 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-5.6-luna": { priceRank: 9, priceLabel: "$3.00 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-5.6-sol": { priceRank: 10, priceLabel: "$3.00 / 1M tokens", updatedAt: "06/08/2026" },
  "o1-mini": { priceRank: 11, priceLabel: "$3.00 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-5": { priceRank: 12, priceLabel: "$5.00 / 1M tokens", updatedAt: "06/08/2026" },
  "gpt-5-pro": { priceRank: 13, priceLabel: "$10.00 / 1M tokens", updatedAt: "06/08/2026" },
  "o1": { priceRank: 14, priceLabel: "$15.00 / 1M tokens", updatedAt: "06/08/2026" },
  "o1-pro": { priceRank: 15, priceLabel: "$60.00 / 1M tokens", updatedAt: "06/08/2026" },

  // OpenAI Image Models
  "gpt-image-1-mini": { priceRank: 1, priceLabel: "$0.01 / imagem", updatedAt: "06/08/2026" },
  "dall-e-2": { priceRank: 2, priceLabel: "$0.02 / imagem", updatedAt: "06/08/2026" },
  "gpt-image-1": { priceRank: 3, priceLabel: "$0.03 / imagem", updatedAt: "06/08/2026" },
  "chatgpt-image-latest": { priceRank: 4, priceLabel: "$0.04 / imagem", updatedAt: "06/08/2026" },
  "dall-e-3": { priceRank: 5, priceLabel: "$0.04 / imagem", updatedAt: "06/08/2026" },
  "gpt-image-1.5": { priceRank: 6, priceLabel: "$0.05 / imagem", updatedAt: "06/08/2026" },
  "gpt-image-2": { priceRank: 7, priceLabel: "$0.06 / imagem", updatedAt: "06/08/2026" },
  "gpt-image-2-2026-04-21": { priceRank: 8, priceLabel: "$0.06 / imagem", updatedAt: "06/08/2026" }
};

function getModelPriceInfo(modelId: string): ModelPriceInfo {
  const cleanId = modelId.replace(/^openai:/, "");
  return MODEL_PRICES[cleanId] || { priceRank: 99, priceLabel: "Preço sob consulta", updatedAt: "06/08/2026" };
}

function sortByPrice(models: string[]): string[] {
  return [...models].sort((a, b) => {
    const priceA = getModelPriceInfo(a).priceRank;
    const priceB = getModelPriceInfo(b).priceRank;
    return priceA - priceB;
  });
}

export default function App() {
  const [scenes, setScenes] = useState<StoryboardScene[]>(() => {
    try {
      const saved = localStorage.getItem("ethos_storyboard_scenes");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          // Reset any transient queued/rendering statuses to prevent unexpected auto-generations on reload
          return parsed.map((s: StoryboardScene) => {
            if (s.renderStatus === "queued" || s.renderStatus === "rendering") {
              return {
                ...s,
                renderStatus: s.generatedImageUrl ? "completed" : "idle"
              };
            }
            return s;
          });
        }
      }
      return [];
    } catch {
      return [];
    }
  });
  const [artisticStyles, setArtisticStyles] = useState<ArtisticStyle[]>(() => {
    try {
      const saved =
        localStorage.getItem("ethos_artistic_styles") ||
        localStorage.getItem("ethos_storyboard_artistic_styles");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (err) {
      console.error("Error loading artistic styles:", err);
    }
    return DEFAULT_ARTISTIC_STYLES;
  });

  useEffect(() => {
    try {
      localStorage.setItem("ethos_artistic_styles", JSON.stringify(artisticStyles));
    } catch (err) {
      console.error("Error saving artistic styles:", err);
    }
  }, [artisticStyles]);

  const [localCacheEnabled, setLocalCacheEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("ethos_local_cache_enabled");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });

  const [exportModeOption, setExportModeOption] = useState<"complete" | "lightweight">(() => {
    try {
      const saved = localStorage.getItem("ethos_export_mode_option");
      return (saved as "complete" | "lightweight") || "complete";
    } catch {
      return "complete";
    }
  });

  const [cacheSizeMB, setCacheSizeMB] = useState<number>(0);
  const [isHydrating, setIsHydrating] = useState<boolean>(true);

  const [history, setHistory] = useState<StoryboardScene[][]>([]);
  const [redoStack, setRedoStack] = useState<StoryboardScene[][]>([]);

  // Lightweight snapshot sanitizer for undo/redo history to prevent RAM bloat
  const sanitizeSnapshot = (sceneList: StoryboardScene[]): StoryboardScene[] => {
    return sceneList.map((s) => {
      const copy = { ...s };
      if (Array.isArray(copy.imageVersions)) {
        copy.imageVersions = copy.imageVersions.slice(0, 4);
      }
      return copy;
    });
  };

  // Push current scenes to undo history stack right before modifications (capped at 12 steps)
  const pushToHistory = (customScenes?: StoryboardScene[]) => {
    const snapshot = sanitizeSnapshot(customScenes || scenes);
    setHistory((prevHistory) => [...prevHistory.slice(-11), snapshot]);
    setRedoStack([]); // Clear redo stack on new action
  };

  // Revert the last modification on storyboard scenes
  const handleUndo = () => {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setRedoStack((prevRedo) => [...prevRedo.slice(-11), sanitizeSnapshot(scenes)]);
    setScenes(previous);
    setHistory((prevHistory) => prevHistory.slice(0, -1));
    setNotification("✓ Última alteração desfeita com sucesso!");
  };

  // Re-apply the last undone modification
  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const nextState = redoStack[redoStack.length - 1];
    setHistory((prevHistory) => [...prevHistory.slice(-11), sanitizeSnapshot(scenes)]);
    setScenes(nextState);
    setRedoStack((prevRedo) => prevRedo.slice(0, -1));
    setNotification("✓ Última alteração refeita com sucesso!");
  };
  const [activeView, setActiveView] = useState<"storyboard" | "config">("storyboard");
  const [isGenerating, setIsGenerating] = useState(false);
  const [regeneratingCardIndex, setRegeneratingCardIndex] = useState<number | null>(null);
  
  // Interactive Art Studio active scene tracker and floating notifications
  const [activeStudioSceneId, setActiveStudioSceneId] = useState<string | null>(null);
  const activeStudioSceneIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeStudioSceneIdRef.current = activeStudioSceneId;
  }, [activeStudioSceneId]);

  // Global Keyboard Shortcuts Active Focused Scene Tracker
  const [focusedSceneId, setFocusedSceneId] = useState<string | null>(null);
  const prevViewRef = useRef<string>("storyboard");

  // References and states for the Super Scroll zone and visible scene tracker
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const superScrollPadRef = useRef<HTMLDivElement | null>(null);
  const [visibleSceneIndex, setVisibleSceneIndex] = useState<number>(0);
  const activeSceneIndex = Math.min(Math.max(0, visibleSceneIndex), Math.max(0, scenes.length - 1));

  // Mouse wheel 7x accelerated scroll for the storyboard scenes grid (excluding config, studio, inputs & modals)
  useEffect(() => {
    const handleGlobalWheel = (e: WheelEvent) => {
      // Do not accelerate scroll if not in storyboard mode
      if (activeView !== "storyboard") return;

      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Completely block wheel scrolling on background scenes if mouse is over Gerar Cenas Vazias panel or trigger
      const emptyScenesPanel = document.getElementById("empty-scenes-dropdown");
      if (
        target.closest("#empty-scenes-dropdown") ||
        target.closest("[data-empty-scenes-panel='true']") ||
        (emptyScenesPanel && target.closest("[data-empty-scenes-wrapper='true']"))
      ) {
        e.preventDefault();
        return;
      }

      // Ignore 7x acceleration if scrolling inside dialogs, modals, or config drawer
      if (
        target.closest("[role='dialog']") ||
        target.closest(".no-super-scroll") ||
        target.closest("#config-panel") ||
        target.closest("#studio-modal")
      ) {
        return;
      }

      // Check if mouse cursor is over a storyboard card
      const cardEl = target.closest('[data-scene-card="true"]') as HTMLElement | null;
      if (cardEl) {
        const rect = cardEl.getBoundingClientRect();
        const midX = rect.left + rect.width / 2;
        // If mouse is on the right side of the card (text/inputs area), use 1x normal scroll
        if (e.clientX >= midX) {
          return;
        }
      }

      e.preventDefault();
      const scrollAmount = e.deltaY * 7;
      const container = mainScrollRef.current;
      
      if (container && container.scrollHeight > container.clientHeight && window.getComputedStyle(container).overflowY !== 'visible') {
        container.scrollTop += scrollAmount;
      } else {
        window.scrollBy({ top: scrollAmount, behavior: 'auto' });
      }
    };

    window.addEventListener('wheel', handleGlobalWheel, { passive: false });
    return () => {
      window.removeEventListener('wheel', handleGlobalWheel);
    };
  }, [activeView]);

  // Track the currently visible scene index dynamically based on scroll position
  useEffect(() => {
    const handleScroll = () => {
      const cards = document.querySelectorAll('[data-scene-card="true"]');
      if (cards.length === 0) return;

      let closestIndex = 0;
      let minDistance = Infinity;

      // Measure distance from the viewport's top with offset for the sticky header (approx 180px)
      cards.forEach((card) => {
        const rect = card.getBoundingClientRect();
        const distance = Math.abs(rect.top - 180);
        if (distance < minDistance) {
          minDistance = distance;
          const indexAttr = card.getAttribute('data-scene-index');
          if (indexAttr !== null) {
            closestIndex = parseInt(indexAttr, 10);
          }
        }
      });

      setVisibleSceneIndex(closestIndex);
    };

    // Listen to both window and container scroll events
    window.addEventListener('scroll', handleScroll, { passive: true });
    
    const container = mainScrollRef.current;
    if (container) {
      container.addEventListener('scroll', handleScroll, { passive: true });
    }

    handleScroll();

    const observer = new MutationObserver(handleScroll);
    if (container) {
      observer.observe(container, { childList: true, subtree: true });
    } else {
      observer.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (container) {
        container.removeEventListener('scroll', handleScroll);
      }
      observer.disconnect();
    };
  }, [scenes]);

  interface FloatingNotification {
    id: string;
    sceneId: string;
    sceneNumber: string;
    type: "image" | "text";
    imageUrl?: string;
    message: string;
  }
  const [floatingNotifications, setFloatingNotifications] = useState<FloatingNotification[]>([]);

  const addFloatingNotification = (notification: Omit<FloatingNotification, "id">) => {
    const randomSuffix = Math.random().toString(36).substring(2, 9);
    const id = `${notification.type}-${notification.sceneId}-${Date.now()}-${randomSuffix}`;
    const newNotif = { ...notification, id };
    
    setFloatingNotifications((prev) => [newNotif, ...prev]);
    
    // Automatically remove after 8 seconds
    setTimeout(() => {
      setFloatingNotifications((prev) => prev.filter((n) => n.id !== id));
    }, 8000);
  };

  const [stylePreference, setStylePreference] = useState<StylePreference>(() => {
    try {
      const saved = localStorage.getItem("ethos_storyboard_style");
      return (saved as StylePreference) || "auto";
    } catch {
      return "auto";
    }
  });
  const [scriptText, setScriptText] = useState(() => {
    try {
      const saved = localStorage.getItem("ethos_storyboard_script_text");
      return saved || "";
    } catch {
      return "";
    }
  });
  const [selectedStyle, setSelectedStyle] = useState<StylePreference>(() => {
    try {
      const saved = localStorage.getItem("ethos_storyboard_selected_style");
      return (saved as StylePreference) || "auto";
    } catch {
      return "auto";
    }
  });
   const [activeApiTab, setActiveApiTab] = useState<"gemini" | "chatgpt" | "ollama">("gemini");
  const [showScriptModal, setShowScriptModal] = useState(false);
  const [showQueuePanel, setShowQueuePanel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notification, setNotification] = useState<string | null>(null);

  // Custom Confirmation States to avoid browser alert/confirm iframe blockage
  const [showClearCacheModal, setShowClearCacheModal] = useState(false);
  const [showConfirmClearCache, setShowConfirmClearCache] = useState(false);
  const [showConfirmClearProjectCache, setShowConfirmClearProjectCache] = useState(false);
  const [confirmRestoreBackup, setConfirmRestoreBackup] = useState<"main" | "autosave" | null>(null);
  const [showConfirmPurgeDiscarded, setShowConfirmPurgeDiscarded] = useState(false);
  const [newProjectModalError, setNewProjectModalError] = useState<string | null>(null);

  const [ollamaUrl, setOllamaUrl] = useState(() => {
    try {
      return localStorage.getItem("ethos_ollama_url") || "http://localhost:11434";
    } catch {
      return "http://localhost:11434";
    }
  });

  const [ollamaModel, setOllamaModel] = useState(() => {
    try {
      return localStorage.getItem("ethos_ollama_model") || "llama3";
    } catch {
      return "llama3";
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem("ethos_ollama_url", ollamaUrl);
    } catch (e) {}
  }, [ollamaUrl]);

  useEffect(() => {
    try {
      localStorage.setItem("ethos_ollama_model", ollamaModel);
    } catch (e) {}
  }, [ollamaModel]);

  const [customApiKey, setCustomApiKey] = useState(() => {
    try {
      return localStorage.getItem("custom_gemini_key") || "";
    } catch {
      return "";
    }
  });
  const [showApiKey, setShowApiKey] = useState(false);

  // OpenAI Integration States
  const [openAiKey, setOpenAiKey] = useState(() => {
    try {
      return localStorage.getItem("custom_openai_key") || "";
    } catch {
      return "";
    }
  });
  const [useOpenAiForPrompts, setUseOpenAiForPrompts] = useState(() => {
    try {
      return localStorage.getItem("use_openai_for_prompts") === "true";
    } catch {
      return false;
    }
  });
  const [openAiModel, setOpenAiModel] = useState(() => {
    try {
      return localStorage.getItem("openai_model") || "gpt-4o-mini";
    } catch {
      return "gpt-4o-mini";
    }
  });
  const [openAiDalleModel, setOpenAiDalleModel] = useState(() => {
    try {
      return localStorage.getItem("ethos_openai_dalle_model") || "dall-e-3";
    } catch {
      return "dall-e-3";
    }
  });
  const [openAiAudioModel, setOpenAiAudioModel] = useState(() => {
    try {
      return localStorage.getItem("ethos_openai_audio_model") || "whisper-1";
    } catch {
      return "whisper-1";
    }
  });
  const [showOpenAiKey, setShowOpenAiKey] = useState(false);
  const [showConfirmClear, setShowConfirmClear] = useState(false);
  const [resetTrigger, setResetTrigger] = useState(0);
  const [isTestingKey, setIsTestingKey] = useState(false);
  const [keyTestResult, setKeyTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);

  // Safety Backup and 1-minute Auto-save states
  interface BackupItem {
    type: "main" | "autosave";
    name: string;
    updatedAt: string;
    size: number;
  }
  const [availableBackups, setAvailableBackups] = useState<BackupItem[]>([]);
  const [lastAutosaveTime, setLastAutosaveTime] = useState<string | null>(() => {
    try {
      return localStorage.getItem("ethos_last_autosave_time") || null;
    } catch {
      return null;
    }
  });
  const [availableModels, setAvailableModels] = useState<{
    gemini: { text: string[]; image: string[]; audio: string[] };
    openai: { text: string[]; image: string[]; audio: string[] };
  }>({
    gemini: {
      text: ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-pro", "gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash-lite", "gemini-1.5-flash", "gemini-1.5-pro"],
      image: ["imagen-3.0-generate-002", "imagen-3.0-fast-001"],
      audio: ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-pro", "gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash-lite", "gemini-1.5-flash", "gemini-1.5-pro"]
    },
    openai: {
      text: ["gpt-4o-mini", "gpt-4o", "gpt-4.5-preview", "o1-mini", "o3-mini"],
      image: ["gpt-image-2", "gpt-image-1.5", "gpt-image-1", "gpt-image-1-mini", "dall-e-3", "dall-e-2"],
      audio: ["whisper-1"]
    }
  });

  const [geminiSearchStatus, setGeminiSearchStatus] = useState<"idle" | "searching" | "success" | "error">("idle");
  const [openaiSearchStatus, setOpenaiSearchStatus] = useState<"idle" | "searching" | "success" | "error">("idle");

  const fetchAvailableModels = async (provider: "gemini" | "openai" | "all" = "all") => {
    const isGemini = provider === "gemini" || provider === "all";
    const isOpenai = provider === "openai" || provider === "all";

    if (isGemini) setGeminiSearchStatus("searching");
    if (isOpenai) setOpenaiSearchStatus("searching");

    try {
      const queryParams = new URLSearchParams();
      if (customApiKey) queryParams.append("customApiKey", customApiKey);
      if (openAiKey) queryParams.append("openAiKey", openAiKey);
      const res = await fetch(`/api/storyboard/available-models?${queryParams.toString()}`);
      if (res.ok) {
        const data = await res.json();
        if (data && (data.gemini || data.openai)) {
          const rawOpenAiText = data.openai?.text || [];
          const rawOpenAiImage = data.openai?.image || [];
          const rawOpenAiAudio = data.openai?.audio || [];
          
          const allOpenAi = Array.from(new Set([...rawOpenAiText, ...rawOpenAiImage, ...rawOpenAiAudio]));

          const cleanOpenAiText = allOpenAi.filter(m => !m.includes("image") && !m.startsWith("dall-e") && !m.includes("whisper") && !m.includes("transcribe"));
          const cleanOpenAiImage = allOpenAi.filter(m => m.includes("image") || m.startsWith("dall-e"));
          const cleanOpenAiAudio = allOpenAi.filter(m => m.includes("whisper") || m.includes("transcribe"));

          const finalGeminiText = sortByPrice(data.gemini?.text || []);
          const finalGeminiImage = sortByPrice(data.gemini?.image || []);
          const finalGeminiAudio = sortByPrice(data.gemini?.audio || []);
          
          const finalOpenAiText = sortByPrice(cleanOpenAiText.length > 0 ? cleanOpenAiText : ["gpt-4o-mini", "gpt-4o", "gpt-4.5-preview", "o1-mini", "o3-mini"]);
          const finalOpenAiImage = sortByPrice(cleanOpenAiImage.length > 0 ? cleanOpenAiImage : ["gpt-image-2", "gpt-image-1.5", "gpt-image-1", "gpt-image-1-mini", "dall-e-3", "dall-e-2"]);
          const finalOpenAiAudio = sortByPrice(cleanOpenAiAudio.length > 0 ? cleanOpenAiAudio : ["whisper-1"]);

          setAvailableModels({
            gemini: {
              text: finalGeminiText,
              image: finalGeminiImage,
              audio: finalGeminiAudio
            },
            openai: {
              text: finalOpenAiText,
              image: finalOpenAiImage,
              audio: finalOpenAiAudio
            }
          });
          if (isGemini) {
            setGeminiSearchStatus("success");
            setTimeout(() => setGeminiSearchStatus("idle"), 3000);
          }
          if (isOpenai) {
            setOpenaiSearchStatus("success");
            setTimeout(() => setOpenaiSearchStatus("idle"), 3000);
          }
        }
      } else {
        if (isGemini) {
          setGeminiSearchStatus("error");
          setTimeout(() => setGeminiSearchStatus("idle"), 3000);
        }
        if (isOpenai) {
          setOpenaiSearchStatus("error");
          setTimeout(() => setOpenaiSearchStatus("idle"), 3000);
        }
      }
    } catch (err: any) {
      console.warn("Failed to fetch available models:", err);
      if (isGemini) {
        setGeminiSearchStatus("error");
        setTimeout(() => setGeminiSearchStatus("idle"), 3000);
      }
      if (isOpenai) {
        setOpenaiSearchStatus("error");
        setTimeout(() => setOpenaiSearchStatus("idle"), 3000);
      }
    }
  };

  useEffect(() => {
    fetchAvailableModels("all");
  }, [customApiKey, openAiKey]);

  // Ollama local models integration
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [isFetchingOllamaModels, setIsFetchingOllamaModels] = useState(false);

  const fetchOllamaModels = async () => {
    setIsFetchingOllamaModels(true);
    try {
      const activeUrl = ollamaUrl.trim().replace(/\/$/, "");
      const res = await fetch(`${activeUrl}/api/tags`);
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.models)) {
          const names = data.models.map((m: any) => m.name);
          setOllamaModels(names);
          if (names.length > 0 && !names.includes(ollamaModel)) {
            setOllamaModel(names[0]);
          }
          setNotification(`✓ Conexão com Ollama bem-sucedida! ${names.length} modelos locais encontrados.`);
        } else {
          throw new Error("Formato de resposta inesperado do Ollama.");
        }
      } else {
        throw new Error(`Erro HTTP ${res.status}`);
      }
    } catch (err: any) {
      console.warn("Failed to fetch Ollama models:", err);
      setError(`Não foi possível conectar ao Ollama: ${err.message || err}. Verifique se o Ollama está rodando e configurado com OLLAMA_ORIGINS="*"`);
    } finally {
      setIsFetchingOllamaModels(false);
    }
  };

  useEffect(() => {
    if (ollamaUrl) {
      fetchOllamaModels().catch(() => {});
    }
  }, []);

  const [isAutosaving, setIsAutosaving] = useState(false);

  const fetchAvailableBackups = async () => {
    try {
      const response = await fetch("/api/storyboard/backups/list");
      if (response.ok) {
        const data = await response.json();
        setAvailableBackups(data);
      }
    } catch (err) {
      console.warn("Failed to fetch available backups:", err);
    }
  };

  const handleRestoreBackup = async (type: "main" | "autosave") => {
    try {
      pushToHistory();
      const response = await fetch("/api/storyboard/backups/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type })
      });
      if (response.ok) {
        const result = await response.json();
        if (result.success && result.data && Array.isArray(result.data.scenes)) {
          const hydrated = await hydrateScenes(result.data.scenes);
          setScenes(hydrated);
          if (result.data.stylePreference) {
            setStylePreference(result.data.stylePreference);
          }
          if (result.data.projectName) {
            setProjectName(result.data.projectName);
          }
          if (result.data.scriptText) {
            setScriptText(result.data.scriptText);
          }
          if (result.data.scriptReferenceImage !== undefined) {
            setScriptReferenceImage(result.data.scriptReferenceImage || undefined);
          }
          if (result.data.connectionGroups) {
            setConnectionGroups(result.data.connectionGroups);
          }
          if (result.data.selectedStyle) {
            setSelectedStyle(result.data.selectedStyle);
          }
          if (result.data.consecutiveNumbering !== undefined) {
            setConsecutiveNumbering(result.data.consecutiveNumbering);
          }
          setNotification(`✓ Backup "${type === "main" ? "Sessão Principal" : "Auto-Save de Segurança"}" restaurado com sucesso!`);
          setActiveView("storyboard");
        } else {
          setError("Falha ao ler os dados do backup.");
        }
      } else {
        const errData = await response.json();
        setError(`Erro ao restaurar backup: ${errData.error || "Erro desconhecido"}`);
      }
    } catch (err: any) {
      setError(`Erro de rede ao restaurar backup: ${err.message}`);
    }
  };

  // Debounced Lightweight Safety Backup to server (waits 1.2s after last modification)
  const autosaveTimeoutRef = useRef<any>(null);
  const triggerAutosave = (_customScenes?: StoryboardScene[]) => { /* The document coordinator observes state changes. */ };

  // Fetch backups on config view entrance
  useEffect(() => {
    if (activeView === "config") {
      fetchAvailableBackups();
    }
  }, [activeView, lastAutosaveTime]);

  const [connectionGroups, setConnectionGroups] = useState<ConnectionGroup[]>(() => {
    try {
      const saved = localStorage.getItem("ethos_connection_groups");
      if (saved) return JSON.parse(saved);
    } catch {}
    // Default initial groups if empty, with beautiful colors
    return [
      { id: "group-1", name: "Grupo Alfa", color: "#D4AF37", description: "Consistência de personagens e estilo" },
      { id: "group-2", name: "Grupo Beta", color: "#3B82F6", description: "Continuidade de cenários secundários" },
      { id: "group-3", name: "Grupo Gama", color: "#10B981", description: "Esquema cromático complementar" },
    ];
  });

  useEffect(() => {
    try {
      localStorage.setItem("ethos_connection_groups", JSON.stringify(connectionGroups));
    } catch (e) {
      console.warn("Failed to persist connection groups", e);
    }
  }, [connectionGroups]);

  const [audioNarrationUrl, setAudioNarrationUrl] = useState<string | undefined>();
  const [originalAudioPath, setOriginalAudioPath] = useState<string | undefined>(() => {
    return localStorage.getItem("ethos_storyboard_original_audio_path") || undefined;
  });
  const [audioTimedWords, setAudioTimedWords] = useState<TimedWord[]>([]);
  const [isAudioMissing, setIsAudioMissing] = useState(false);
  const midProjectAudioInputRef = useRef<HTMLInputElement>(null);



  const [isConnectionMode, setIsConnectionMode] = useState(false);
  const [selectedSceneIdsForConnection, setSelectedSceneIdsForConnection] = useState<string[]>([]);
  const [selectedConnectionGroupId, setSelectedConnectionGroupId] = useState("group-1");
  const [selectedStyleTab, setSelectedStyleTab] = useState<string>("caravaggio");
  const [showEmptyScenesSubMenu, setShowEmptyScenesSubMenu] = useState(false);
  const [batchSelectedPromptModel, setBatchSelectedPromptModel] = useState<string>(() => {
    return localStorage.getItem("ethos_batch_prompt_model") || "gemini-3.5-flash";
  });
  const [batchSelectedImageModel, setBatchSelectedImageModel] = useState<string>(() => {
    return localStorage.getItem("ethos_batch_image_model") || "gemini-2.5-flash-image";
  });
  
  const [batchSelectedStyle, setBatchSelectedStyle] = useState<string>(() => {
    return localStorage.getItem("ethos_batch_selected_style") || "keep";
  });
  const [batchSelectedPromptTargetTool, setBatchSelectedPromptTargetTool] = useState<string>(() => {
    return localStorage.getItem("ethos_batch_target_tool") || "Nano Banana";
  });
  const [batchGeneralInstructions, setBatchGeneralInstructions] = useState<string>(() => {
    return localStorage.getItem("ethos_batch_instructions") || "Sem letreiros";
  });
  const [batchForceGeneratePrompts, setBatchForceGeneratePrompts] = useState<boolean>(() => {
    return localStorage.getItem("ethos_batch_force_prompts") === "true";
  });
  const [batchForceGenerateImages, setBatchForceGenerateImages] = useState<boolean>(() => {
    return localStorage.getItem("ethos_batch_force_images") === "true";
  });

  const updateBatchPromptModel = (model: string) => {
    setBatchSelectedPromptModel(model);
    setLocalStorageItemSafely("ethos_batch_prompt_model", model);
    fetch("/api/storyboard/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batchSelectedPromptModel: model })
    }).catch((e) => console.warn("Failed to persist batch prompt model:", e));
  };

  const updateBatchImageModel = (model: string) => {
    setBatchSelectedImageModel(model);
    setLocalStorageItemSafely("ethos_batch_image_model", model);
    fetch("/api/storyboard/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batchSelectedImageModel: model })
    }).catch((e) => console.warn("Failed to persist batch image model:", e));
  };

  const emptyScenesPanelRef = useRef<HTMLDivElement | null>(null);

  // Isolate wheel scroll on the Gerar Cenas Vazias panel so background scenes NEVER move
  useEffect(() => {
    const panel = emptyScenesPanelRef.current;
    if (!panel || !showEmptyScenesSubMenu) return;

    const handlePanelWheel = (e: WheelEvent) => {
      // 1. Immediately prevent native window/background scrolling
      e.preventDefault();
      // 2. Stop event from bubbling to window listeners
      e.stopPropagation();

      // Normalize deltaY (handles pixel mode 0, line mode 1, page mode 2)
      const deltaY = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * 300 : e.deltaY;

      // 3. Find if cursor is over an inner scrollable container (e.g. Prompt/Image model lists or textarea)
      let targetEl = e.target as HTMLElement | null;
      let scrollable: HTMLElement | null = null;

      while (targetEl && targetEl !== panel.parentElement) {
        const style = window.getComputedStyle(targetEl);
        const canScrollY =
          (style.overflowY === "auto" || style.overflowY === "scroll" || targetEl.tagName === "TEXTAREA") &&
          targetEl.scrollHeight > targetEl.clientHeight;
        if (canScrollY && (deltaY > 0 ? targetEl.scrollTop + targetEl.clientHeight < targetEl.scrollHeight - 1 : targetEl.scrollTop > 0)) {
          scrollable = targetEl;
          break;
        }
        if (targetEl === panel) break;
        targetEl = targetEl.parentElement;
      }

      if (scrollable) {
        scrollable.scrollTop += deltaY;
      } else if (panel.scrollHeight > panel.clientHeight) {
        panel.scrollTop += deltaY;
      }
    };

    panel.addEventListener("wheel", handlePanelWheel, { passive: false });
    return () => {
      panel.removeEventListener("wheel", handlePanelWheel);
    };
  }, [showEmptyScenesSubMenu]);

  const [enabledPromptModels, setEnabledPromptModels] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("ethos_enabled_prompt_models");
      if (saved) return JSON.parse(saved);
    } catch (_) {}
    return ["gemini-3.6-flash", "gemini-3.5-flash", "gpt-4o-mini", "gpt-4o", "gpt-5.6-terra", "gpt-5.6-sol"];
  });

  const [enabledImageModels, setEnabledImageModels] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("ethos_enabled_image_models");
      if (saved) return JSON.parse(saved);
    } catch (_) {}
    return ["nano_banana", "nano_banana_pro", "nano_banana_2", "chatgpt_dalle3"];
  });

  const toggleEnabledPromptModel = (modelKey: string) => {
    setEnabledPromptModels((prev) => {
      let updated: string[];
      if (prev.includes(modelKey)) {
        if (prev.length <= 1) return prev;
        updated = prev.filter((m) => m !== modelKey);
      } else {
        updated = [...prev, modelKey];
      }
      setLocalStorageItemSafely("ethos_enabled_prompt_models", JSON.stringify(updated));
      fetch("/api/storyboard/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabledPromptModels: updated })
      }).catch(() => {});
      return updated;
    });
  };

  const toggleEnabledImageModel = (modelKey: string) => {
    setEnabledImageModels((prev) => {
      let updated: string[];
      if (prev.includes(modelKey)) {
        if (prev.length <= 1) return prev;
        updated = prev.filter((m) => m !== modelKey);
      } else {
        updated = [...prev, modelKey];
      }
      setLocalStorageItemSafely("ethos_enabled_image_models", JSON.stringify(updated));
      fetch("/api/storyboard/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabledImageModels: updated })
      }).catch(() => {});
      return updated;
    });
  };

  const handleConfirmConnection = () => {
    if (selectedSceneIdsForConnection.length < 2) return;
    pushToHistory();
    setScenes((prev) =>
      prev.map((s) => {
        if (selectedSceneIdsForConnection.includes(s.id)) {
          return {
            ...s,
            connectionGroupId: selectedConnectionGroupId,
          };
        }
        return s;
      })
    );
    const activeGroup = connectionGroups.find((g) => g.id === selectedConnectionGroupId);
    setNotification(
      `✓ ${selectedSceneIdsForConnection.length} cenas conectadas com sucesso ao "${activeGroup?.name || "Grupo"}"!`
    );
    setIsConnectionMode(false);
    setSelectedSceneIdsForConnection([]);
  };

  const handleRemoveConnection = () => {
    if (selectedSceneIdsForConnection.length === 0) return;
    pushToHistory();
    setScenes((prev) =>
      prev.map((s) => {
        if (selectedSceneIdsForConnection.includes(s.id)) {
          return {
            ...s,
            connectionGroupId: undefined,
          };
        }
        return s;
      })
    );
    setNotification(`✓ Conexão removida das cenas selecionadas.`);
    setIsConnectionMode(false);
    setSelectedSceneIdsForConnection([]);
  };

  const handleToggleSceneSelection = (sceneId: string) => {
    setSelectedSceneIdsForConnection((prev) =>
      prev.includes(sceneId) ? prev.filter((id) => id !== sceneId) : [...prev, sceneId]
    );
  };
  
  const [projectName, setProjectName] = useState<string>(() => {
    try {
      return localStorage.getItem("ethos_storyboard_project_name") || "Meu Storyboard";
    } catch {
      return "Meu Storyboard";
    }
  });

  const [diaryDate, setDiaryDate] = useState<string>(() => {
    try {
      return localStorage.getItem("ethos_storyboard_diary_date") || "";
    } catch {
      return "";
    }
  });

  const [saveVersion, setSaveVersion] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("ethos_storyboard_save_version");
      return saved ? parseInt(saved, 10) : 1;
    } catch {
      return 1;
    }
  });

const getTodayDateYmd = (): string => {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}/${mm}/${dd}`;
};

const deriveFolderFromDate = (dateStr: string): string => {
  if (!dateStr) return "meu-projeto";
  const clean = dateStr.replace(/\//g, "-");
  const parts = clean.split("-");
  if (parts.length === 3 && parts[0].length >= 2 && parts[1] && parts[2]) {
    const yy = parts[0].slice(-2);
    const mm = parts[1].padStart(2, "0");
    const dd = parts[2].padStart(2, "0");
    return `${yy}${mm}${dd}`;
  }
  const digits = dateStr.replace(/[^0-9]/g, "");
  if (digits.length >= 6) {
    return digits.slice(-6);
  }
  return "meu-projeto";
};

  const [showNewProjectModal, setShowNewProjectModal] = useState(false);
  const [newProjectDate, setNewProjectDate] = useState(getTodayDateYmd());
  const [newProjectBaseDir, setNewProjectBaseDir] = useState<string>("");
  const [newProjectScript, setNewProjectScript] = useState("");
  const [newProjectAudioFile, setNewProjectAudioFile] = useState<File | null>(null);
  const [newProjectAudioFileName, setNewProjectAudioFileName] = useState<string | undefined>();
  const [newProjectAudioPath, setNewProjectAudioPath] = useState<string | undefined>();
  const newProjectAudioInputRef = useRef<HTMLInputElement>(null);
  const [newProjectStyle, setNewProjectStyle] = useState<StylePreference>("auto");
  const [newProjectStyleRefImage, setNewProjectStyleRefImage] = useState<string | undefined>(undefined);
  const [newProjectEngine, setNewProjectEngine] = useState<"gemini" | "openai">("gemini");

  const [showLogsModal, setShowLogsModal] = useState(false);
  const [logsText, setLogsText] = useState("");

  // Model Reconciliation State
  const [reconciliationModalData, setReconciliationModalData] = useState<{
    projectName: string;
    inactivePromptModels: string[];
    inactiveImageModels: string[];
    offlinePromptModels: string[];
    offlineImageModels: string[];
    targetScenes: StoryboardScene[];
    pendingLoadAction: () => void;
  } | null>(null);

  const [substitutePromptModel, setSubstitutePromptModel] = useState<string>("");
  const [substituteImageModel, setSubstituteImageModel] = useState<string>("");

  const checkProjectModelCompatibility = (
    loadedScenes: StoryboardScene[],
    loadedProjectName: string,
    onProceed: () => void
  ) => {
    const referencedPromptModels = new Set<string>();
    const referencedImageModels = new Set<string>();

    loadedScenes.forEach((s) => {
      if (s.promptAiModel) referencedPromptModels.add(s.promptAiModel);
      if (s.selectedModel) referencedImageModels.add(s.selectedModel);
    });

    const inactivePromptModels: string[] = [];
    const offlinePromptModels: string[] = [];
    const inactiveImageModels: string[] = [];
    const offlineImageModels: string[] = [];

    const allKnownPromptModels = [
      ...(availableModels?.gemini?.text || ["gemini-3.5-flash", "gemini-2.5-flash", "gemini-1.5-pro"]),
      ...(availableModels?.openai?.text || ["gpt-4o-mini", "gpt-4o"]),
      ...ollamaModels.map(m => `ollama:${m}`)
    ];

    const allKnownImageModels = [
      "nano_banana", "nano_banana_pro", "nano_banana_2", "chatgpt_dalle3",
      ...(availableModels?.gemini?.image || []),
      ...(availableModels?.openai?.image || [])
    ];

    referencedPromptModels.forEach((m) => {
      if (!m) return;
      const cleanM = m.replace(/^ollama:/, "");
      const isEnabled = enabledPromptModels.includes(m) || enabledPromptModels.includes(`ollama:${cleanM}`) || enabledPromptModels.includes(cleanM);
      if (!isEnabled) {
        const isKnown = allKnownPromptModels.includes(m) || m.startsWith("gemini-") || m.startsWith("gpt-") || m.startsWith("ollama:");
        if (isKnown) {
          inactivePromptModels.push(m);
        } else {
          offlinePromptModels.push(m);
        }
      }
    });

    referencedImageModels.forEach((m) => {
      if (!m) return;
      const isEnabled = enabledImageModels.includes(m);
      if (!isEnabled) {
        const isKnown = allKnownImageModels.includes(m) || m.startsWith("nano_banana") || m.includes("dalle");
        if (isKnown) {
          inactiveImageModels.push(m);
        } else {
          offlineImageModels.push(m);
        }
      }
    });

    const hasIssues = inactivePromptModels.length > 0 || offlinePromptModels.length > 0 || inactiveImageModels.length > 0 || offlineImageModels.length > 0;

    if (!hasIssues) {
      onProceed();
      return;
    }

    setSubstitutePromptModel(enabledPromptModels[0] || "gemini-3.5-flash");
    setSubstituteImageModel(enabledImageModels[0] || "nano_banana");

    setReconciliationModalData({
      projectName: loadedProjectName,
      inactivePromptModels,
      inactiveImageModels,
      offlinePromptModels,
      offlineImageModels,
      targetScenes: loadedScenes,
      pendingLoadAction: onProceed
    });
  };

  const handleFetchLogs = async () => {
    try {
      const res = await fetch("/api/storyboard/logs");
      const txt = await res.text();
      setLogsText(txt);
      setShowLogsModal(true);
    } catch (e: any) {
      setLogsText(`Erro ao buscar logs do servidor: ${e.message || e}`);
      setShowLogsModal(true);
    }
  };

  const [projectFolder, setProjectFolder] = useState<string>(() => {
    try {
      return localStorage.getItem("ethos_project_folder") || "meu-projeto";
    } catch {
      return "meu-projeto";
    }
  });

  const [serverProjectsList, setServerProjectsList] = useState<any[]>([]);
  const [isSavingToDisk, setIsSavingToDisk] = useState(false);
  const [lastDiskSaveTime, setLastDiskSaveTime] = useState<string | null>(null);

  const fetchServerProjectsList = async () => {
    try {
      const response = await fetch("/api/storyboard/projects/list");
      if (response.ok) {
        const data = await response.json();
        setServerProjectsList(data);
      }
    } catch (err) {
      console.warn("Erro ao listar diretórios de projeto no servidor:", err);
    }
  };

  useEffect(() => {
    fetchServerProjectsList();
  }, [projectFolder]);

  useEffect(() => {
    if (isHydrating) return;
    try {
      localStorage.setItem("ethos_project_folder", projectFolder);
      fetch("/api/storyboard/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectFolder })
      }).catch(() => {});
    } catch (e) {
      console.warn("Failed to persist project folder to local storage", e);
    }
  }, [projectFolder, isHydrating]);

  const [scriptReferenceImage, setScriptReferenceImage] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem("ethos_storyboard_script_reference_image") || undefined;
    } catch {
      return undefined;
    }
  });

  useEffect(() => {
    try {
      if (scriptReferenceImage) {
        localStorage.setItem("ethos_storyboard_script_reference_image", scriptReferenceImage);
      } else {
        localStorage.removeItem("ethos_storyboard_script_reference_image");
      }
    } catch (e) {
      console.warn("Failed to persist script reference image to local storage", e);
    }
  }, [scriptReferenceImage]);

  useEffect(() => {
    try {
      localStorage.setItem("ethos_storyboard_project_name", projectName);
    } catch (e) {
      console.warn("Failed to persist project name to local storage", e);
    }
  }, [projectName]);

  // Audio is restored from the document; legacy audio is migrated on load.

  // Sync audioNarrationUrl to localStorage whenever it changes
  useEffect(() => {
    if (audioNarrationUrl && projectName) {
      localStorage.setItem(`ethos_storyboard_audio_url_${projectName}`, audioNarrationUrl);
      localStorage.setItem("ethos_storyboard_audio_url", audioNarrationUrl);
    } else if (!audioNarrationUrl && projectName) {
      localStorage.removeItem(`ethos_storyboard_audio_url_${projectName}`);
      localStorage.removeItem("ethos_storyboard_audio_url");
    }
  }, [audioNarrationUrl, projectName]);

  // Sync originalAudioPath to localStorage whenever it changes
  useEffect(() => {
    if (originalAudioPath && projectName) {
      localStorage.setItem(`ethos_storyboard_original_audio_path_${projectName}`, originalAudioPath);
      localStorage.setItem("ethos_storyboard_original_audio_path", originalAudioPath);
    } else if (!originalAudioPath && projectName) {
      localStorage.removeItem(`ethos_storyboard_original_audio_path_${projectName}`);
      localStorage.removeItem("ethos_storyboard_original_audio_path");
    }
  }, [originalAudioPath, projectName]);

  // Verify if local original audio exists on disk (NLE link check)
  const checkAudioPathExists = async (targetPath?: string) => {
    const pathToTest = targetPath || originalAudioPath;
    if (!pathToTest) {
      setIsAudioMissing(false);
      return;
    }
    try {
      const res = await fetch("/api/storyboard/verify-audio-path", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: pathToTest })
      });
      if (res.ok) {
        const data = await res.json();
        setIsAudioMissing(!data.exists);
      }
    } catch (_) {}
  };

  useEffect(() => {
    if (originalAudioPath) {
      checkAudioPathExists(originalAudioPath);
    } else if (audioNarrationUrl?.includes("stream-local-audio?path=")) {
      const match = audioNarrationUrl.match(/[?&]path=([^&]+)/);
      if (match && match[1]) {
        const extracted = decodeURIComponent(match[1]);
        setOriginalAudioPath(extracted);
        checkAudioPathExists(extracted);
      }
    } else {
      setIsAudioMissing(false);
    }
  }, [originalAudioPath, audioNarrationUrl]);

  const handleRelinkAudio = async () => {
    try {
      const res = await fetch("/api/storyboard/browse-audio-file", { method: "POST" });
      const data = await res.json();
      if (data.success && data.filePath) {
        const newPath = data.filePath;
        const newStreamUrl = `/api/storyboard/stream-local-audio?path=${encodeURIComponent(newPath)}`;
        setOriginalAudioPath(newPath);
        setAudioNarrationUrl(newStreamUrl);
        setIsAudioMissing(false);
        try {
          if (projectName) {
            localStorage.setItem(`ethos_storyboard_original_audio_path_${projectName}`, newPath);
            localStorage.setItem(`ethos_storyboard_audio_url_${projectName}`, newStreamUrl);
          }
          localStorage.setItem("ethos_storyboard_original_audio_path", newPath);
          localStorage.setItem("ethos_storyboard_audio_url", newStreamUrl);
        } catch (_) {}
        setNotification(`✓ Áudio original revinculado: ${data.fileName}`);
      }
    } catch (err: any) {
      console.error("Erro ao relincar áudio:", err);
      setError(`Erro ao relincar áudio: ${err.message || err}`);
    }
  };

  const handleBrowseNewProjectAudio = async () => {
    try {
      const res = await fetch("/api/storyboard/browse-audio-file", { method: "POST" });
      const data = await res.json();
      if (data.success && data.filePath) {
        setNewProjectAudioPath(data.filePath);
        setNewProjectAudioFileName(data.fileName);
        setNewProjectAudioFile(null);
        if (newProjectAudioInputRef.current) newProjectAudioInputRef.current.value = "";
      }
    } catch (err) {
      console.warn("Falha ao abrir seletor nativo de áudio:", err);
    }
  };

  useEffect(() => {
    try {
      localStorage.setItem("ethos_storyboard_diary_date", diaryDate);
    } catch (e) {
      console.warn("Failed to persist diary date to local storage", e);
    }
  }, [diaryDate]);

  useEffect(() => {
    try {
      localStorage.setItem("ethos_storyboard_save_version", String(saveVersion));
    } catch (e) {
      console.warn("Failed to persist save version to local storage", e);
    }
  }, [saveVersion]);

  const [consecutiveNumbering, setConsecutiveNumbering] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("ethos_storyboard_consecutive_numbering");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem("ethos_storyboard_consecutive_numbering", String(consecutiveNumbering));
    } catch (e) {
      console.warn("Failed to persist consecutive numbering to local storage", e);
    }
  }, [consecutiveNumbering]);

  useEffect(() => {
    try {
      localStorage.setItem("ethos_local_cache_enabled", String(localCacheEnabled));
    } catch (e) {
      console.warn("Failed to persist local cache setting", e);
    }
  }, [localCacheEnabled]);

  useEffect(() => {
    try {
      localStorage.setItem("ethos_export_mode_option", exportModeOption);
    } catch (e) {
      console.warn("Failed to persist export mode setting", e);
    }
  }, [exportModeOption]);

  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

  // Immersive session image archive states
  const [sessionImageArchive, setSessionImageArchive] = useState<ArchivedImage[]>(() => {
    try {
      const saved = localStorage.getItem("ethos_storyboard_image_archive");
      return saved ? sanitizeArchiveArray(JSON.parse(saved)) : [];
    } catch {
      return [];
    }
  });
  const [isGalleryOpen, setIsGalleryOpen] = useState(false);
  const [zoomedImageUrl, setZoomedImageUrl] = useState<string | null>(null);
  const [isOpenAiTestingKey, setIsOpenAiTestingKey] = useState(false);
  const [saveAsTrigger, setSaveAsTrigger] = useState(0);

  const [recoveryCandidate, setRecoveryCandidate] = useState<any>(null);
  const [studioJobs, setStudioJobs] = useState<Set<string>>(new Set());
  useEffect(() => {
    const listener = (event: Event) => {
      const { id, active } = (event as CustomEvent).detail;
      setStudioJobs(previous => { const next = new Set(previous); active ? next.add(id) : next.delete(id); return next; });
    };
    window.addEventListener("diariomaker-job", listener);
    return () => window.removeEventListener("diariomaker-job", listener);
  }, []);


  const hasActiveJobs = isGenerating || studioJobs.size > 0 || scenes.some(s => s.renderStatus === "queued" || s.renderStatus === "rendering");
  const requireIdle = () => { if (hasActiveJobs) throw new Error("Aguarde a geração terminar antes de trocar ou transferir o projeto."); };

  const persistenceSnapshot = useMemo(() => ({
    scenes,
    stylePreference,
    projectName,
    scriptText,
    scriptReferenceImage,
    connectionGroups,
    selectedStyle,
    consecutiveNumbering,
    diaryDate,
    saveVersion,
    enabledPromptModels,
    enabledImageModels,
    openAiModel,
    openAiDalleModel,
    batchSelectedPromptModel,
    batchSelectedImageModel,
    audioNarrationUrl,
    originalAudioPath,
    audioTimedWords,
    sessionImageArchive,
  }), [scenes, stylePreference, projectName, scriptText, scriptReferenceImage, connectionGroups, selectedStyle, consecutiveNumbering, diaryDate, saveVersion, enabledPromptModels, enabledImageModels, openAiModel, openAiDalleModel, batchSelectedPromptModel, batchSelectedImageModel, audioNarrationUrl, originalAudioPath, audioTimedWords, sessionImageArchive]);

  const persistence = useProjectPersistence(
    persistenceSnapshot,
    !isHydrating && !isImporting && !recoveryCandidate,
    projectFolder
  );
  useEffect(() => {
    if (persistence.location) setProjectFolder(persistence.location.id);
  }, [persistence.location]);
  const [openAiKeyTestResult, setOpenAiKeyTestResult] = useState<{
    success: boolean;
    message: string;
    totalAllowed?: number;
    allowedImageModels?: string[];
    allowedTextModels?: string[];
    missingCatalogModels?: { id: string; name: string; category: string; description: string }[];
  } | null>(null);

  // Reset scroll to top when opening config view & update cache size tracker
  useEffect(() => {
    if (activeView === "config") {
      getCacheSizeMB().then(setCacheSizeMB).catch(() => {});
      window.scrollTo({ top: 0, behavior: "instant" });
      if (mainScrollRef.current) {
        mainScrollRef.current.scrollTop = 0;
      }
      const scrollContainer = document.querySelector("main") || document.documentElement;
      if (scrollContainer) scrollContainer.scrollTop = 0;
    }
  }, [activeView]);

  // Scroll locking mechanism when the Gallery or Script modal is open + ESC key close listener
  useEffect(() => {
    const isAnyModalOpen = isGalleryOpen || showScriptModal || !!zoomedImageUrl;
    if (isAnyModalOpen) {
      document.body.style.overflow = "hidden";
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          if (zoomedImageUrl) {
            e.preventDefault();
            e.stopImmediatePropagation();
            setZoomedImageUrl(null);
            return;
          }
          if (isGalleryOpen) {
            e.preventDefault();
            e.stopImmediatePropagation();
            setIsGalleryOpen(false);
            return;
          }
          if (showScriptModal) {
            e.preventDefault();
            e.stopImmediatePropagation();
            setShowScriptModal(false);
            return;
          }
        }
      };
      // Capture phase so global top-level modals always intercept Escape before card edit sessions
      window.addEventListener("keydown", handleKeyDown, true);
      return () => {
        document.body.style.overflow = "";
        window.removeEventListener("keydown", handleKeyDown, true);
      };
    } else {
      document.body.style.overflow = "";
    }
  }, [isGalleryOpen, showScriptModal, zoomedImageUrl]);

  useEffect(() => {
    const persistArchive = async () => {
      try {
        if (localCacheEnabled) {
          const dehydratedArchive = await Promise.all(sessionImageArchive.map(async (item) => {
            const cloned = { ...item };
            if (cloned.url && cloned.url.startsWith("data:")) {
              const key = `img_archive_${item.id}`;
              await setCachedImage(key, cloned.url);
              cloned.url = `idb://${key}`;
            }
            return cloned;
          }));
          setLocalStorageItemSafely("ethos_storyboard_image_archive", JSON.stringify(dehydratedArchive));
        } else {
          setLocalStorageItemSafely("ethos_storyboard_image_archive", JSON.stringify(sessionImageArchive));
        }
      } catch (err) {
        console.warn("Error during archive dehydration:", err);
      }
    };

    persistArchive();
  }, [sessionImageArchive, localCacheEnabled]);

  // Converts Base64 or idb:// images into physical disk URLs (/projects/<folder>/imagens/...) so V8 RAM stays at near 0 MB
  const ensureDiskImageUrl = async (url: string, folder: string, sceneId: string, sceneNum: string): Promise<string> => {
    if (!url) return "";
    if (url.startsWith("/projects/") || url.startsWith("/api/") || url.startsWith("http://") || url.startsWith("https://")) {
      return url;
    }
    let rawData = url;
    if (url.startsWith("idb://")) {
      const key = url.replace("idb://", "");
      const cached = await getCachedImage(key);
      if (cached) rawData = cached;
      else return "";
    }
    if (isImporting || !persistence.currentLocation()) return rawData;
    if (rawData.startsWith("data:") || rawData.length > 500) {
      try {
        const res = await fetch("/api/storyboard/projects/save-image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            folder: persistence.currentLocation()?.id || folder || projectFolder || "default",
            sceneId: sceneId || "scene",
            sceneNumber: sceneNum || "01",
            imageUrl: rawData
          })
        });
        if (res.ok) {
          const data = await res.json();
          if (data.success && data.url) {
            return data.url;
          }
        }
      } catch (err) {
        console.warn("Failed to convert image to server disk file:", err);
      }
    }
    return rawData;
  };

  const hydrateScenes = async (dehydrated: StoryboardScene[]): Promise<StoryboardScene[]> => {
    try {
      return await Promise.all(dehydrated.map(async (s) => {
        const cloned = { ...s };
        
        // Reset transient queue states to avoid infinite spinners or double triggers on restore
        if (cloned.renderStatus === "queued" || cloned.renderStatus === "rendering") {
          cloned.renderStatus = cloned.generatedImageUrl ? "completed" : "idle";
        }
        if (cloned.promptQueueStatus === "queued" || cloned.promptQueueStatus === "generating") {
          cloned.promptQueueStatus = undefined;
        }

        // Deep cleanse and eliminate "Midjourney" persistence as requested by the user
        if (cloned.promptTargetTool && (cloned.promptTargetTool === "Midjourney" || cloned.promptTargetTool === "midjourney" || cloned.promptTargetTool.toLowerCase() === "midjourney" || cloned.promptTargetTool.includes("midjourney"))) {
          cloned.promptTargetTool = "Nano Banana";
        }

        if (cloned.generatedImageUrl) {
          cloned.generatedImageUrl = await ensureDiskImageUrl(cloned.generatedImageUrl, projectFolder, cloned.id, cloned.sceneNumber || "");
        }
        
        if (cloned.imageVersions && cloned.imageVersions.length > 0) {
          const hydratedVersions = await Promise.all(cloned.imageVersions.map(async (v) => {
            const clonedV = { ...v };
            if (clonedV.url) {
              clonedV.url = await ensureDiskImageUrl(clonedV.url, projectFolder, cloned.id, cloned.sceneNumber || "");
            }
            return clonedV;
          }));
          cloned.imageVersions = sanitizeArchiveArray(hydratedVersions as any) as any;
        }
        return cloned;
      }));
    } catch (e) {
      console.warn("Hydration failed for scenes:", e);
      return dehydrated;
    }
  };

  const hydrateArchive = async (dehydrated: ArchivedImage[]): Promise<ArchivedImage[]> => {
    try {
      const processed = await Promise.all(dehydrated.map(async (item) => {
        const cloned = { ...item };
        if (cloned.url) {
          cloned.url = await ensureDiskImageUrl(cloned.url, projectFolder, cloned.sceneId || "scene", cloned.originalSceneNumber || "01");
        }
        return cloned;
      }));

      return sanitizeArchiveArray(processed);
    } catch (e) {
      console.warn("Hydration failed for archive:", e);
      return sanitizeArchiveArray(dehydrated);
    }
  };

  const applyLoadedDocument = async (result: DocumentResult) => {
    const data = result.data;
    if (!data) return;
    // Abort and invalidate any in-flight prompt, image, or visual-marker generations from the previous project
    renderOpControllerRef.current.cancelAll();
    promptOpControllerRef.current.cancelAll();
    cancelAllMarkerOps();
    activeRenderIdRef.current = null;
    activePromptIdRef.current = null;
    setActiveRenderId(null);
    setActivePromptId(null);
    if (result.location) {
      if (result.location.name) setProjectName(result.location.name);
      setProjectFolder(result.location.id);
    }
    setAudioNarrationUrl(data.audioNarrationUrl || undefined);
    const loadedAudioPath = data.originalAudioPath || (data.audioNarrationUrl?.includes("stream-local-audio?path=")
      ? decodeURIComponent(data.audioNarrationUrl.match(/[?&]path=([^&]+)/)?.[1] || "")
      : undefined);
    setOriginalAudioPath(loadedAudioPath);
    setAudioTimedWords(Array.isArray(data.audioTimedWords) ? data.audioTimedWords : []);
    if (loadedAudioPath) {
      checkAudioPathExists(loadedAudioPath);
    } else {
      setIsAudioMissing(false);
    }
    setSessionImageArchive(data.sessionImageArchive || []);
    setScriptReferenceImage(data.scriptReferenceImage || undefined);
    setConnectionGroups(data.connectionGroups || []);
    setDiaryDate(data.diaryDate || "");
    setHistory([]); setRedoStack([]);
    if (Array.isArray(data.scenes)) {
      const cleaned = data.scenes.map((s: any) => {
        if (s.renderStatus === "queued" || s.renderStatus === "rendering") {
          return { ...s, renderStatus: s.generatedImageUrl ? "completed" : "idle" };
        }
        return s;
      });
      const hydrated = await hydrateScenes(cleaned);
      setScenes(hydrated);
    }
    if (data.stylePreference) setStylePreference(data.stylePreference);
    if (data.projectName && !result.location?.name) setProjectName(data.projectName);
    if (data.scriptText !== undefined) setScriptText(data.scriptText);
    if (data.scriptReferenceImage !== undefined) setScriptReferenceImage(data.scriptReferenceImage || undefined);
    if (data.connectionGroups) setConnectionGroups(data.connectionGroups);
    if (data.selectedStyle) setSelectedStyle(data.selectedStyle);
    if (data.consecutiveNumbering !== undefined) setConsecutiveNumbering(data.consecutiveNumbering);
    if (Array.isArray(data.enabledPromptModels) && data.enabledPromptModels.length > 0) {
      setEnabledPromptModels(data.enabledPromptModels);
      setLocalStorageItemSafely("ethos_enabled_prompt_models", JSON.stringify(data.enabledPromptModels));
    }
    if (Array.isArray(data.enabledImageModels) && data.enabledImageModels.length > 0) {
      setEnabledImageModels(data.enabledImageModels);
      setLocalStorageItemSafely("ethos_enabled_image_models", JSON.stringify(data.enabledImageModels));
    }
    if (data.openAiModel) setOpenAiModel(data.openAiModel);
    if (data.openAiDalleModel) setOpenAiDalleModel(data.openAiDalleModel);
    if (data.batchSelectedPromptModel) setBatchSelectedPromptModel(data.batchSelectedPromptModel);
    if (data.batchSelectedImageModel) setBatchSelectedImageModel(data.batchSelectedImageModel);
    if (data.diaryDate) setDiaryDate(data.diaryDate);
    if (data.saveVersion !== undefined) setSaveVersion(Number(data.saveVersion));
  };

  const handleOpenNativeProject = async () => {
    try {
      requireIdle(); setIsImporting(true);
      const result = await persistence.open();
      if (result && result.data) {
        await applyLoadedDocument(result);
        setIsHydrating(false);
        setRecoveryCandidate(await persistence.recovery(result.location.id, result));
        if (result.warning) {
          setNotification(`⚠️ ${result.warning}`);
        } else {
          setNotification(`✓ Projeto aberto: "${result.location.name}"`);
        }
      }
    } catch (err: any) {
      setNotification(`Erro ao abrir projeto: ${err.message || err}`);
    } finally { setIsImporting(false); }
  };

  const handleRevealProjectFolder = async () => {
    try {
      if (persistence.location?.id) {
        await persistence.reveal();
      } else {
        const target = persistence.location?.root || projectFolder || "default";
        const response = await fetch("/api/storyboard/reveal-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folder: target })
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error || "Não foi possível abrir a pasta no Explorer.");
        }
      }
    } catch (err: any) {
      setError(err.message);
    }
  };

  // Helper robusto para converter imagens base64 ou URLs externas via proxy do backend em Blobs binários para o Zip
  const fetchImageAsBlob = async (url: string): Promise<Blob | null> => {
    if (!url) return null;
    if (url.startsWith("idb://")) {
      try {
        const key = url.slice(6);
        const cached = await getCachedImage(key);
        if (cached && typeof cached === "string" && cached.startsWith("data:")) {
          return fetchImageAsBlob(cached);
        }
      } catch (err) {
        console.warn("Failed to get cached image from idb", err);
      }
    }
    if (url.startsWith("data:")) {
      try {
        const parts = url.split(",");
        const byteString = atob(parts[1]);
        const mimeString = parts[0].split(":")[1].split(";")[0];
        const ab = new ArrayBuffer(byteString.length);
        const ia = new Uint8Array(ab);
        for (let i = 0; i < byteString.length; i++) {
          ia[i] = byteString.charCodeAt(i);
        }
        return new Blob([ab], { type: mimeString });
      } catch (err) {
        console.warn("Failed to parse inline base64 image data", err);
        return null;
      }
    }
    if (url.startsWith("/") || url.startsWith("blob:")) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          return await res.blob();
        }
      } catch (e) {
        console.warn("Failed to fetch local image:", e);
      }
    }
    if (/^https?:\/\//.test(url)) {
      try {
        const proxyUrl = `/api/storyboard/proxy-image?url=${encodeURIComponent(url)}`;
        const res = await fetch(proxyUrl);
        if (res.ok) {
          return await res.blob();
        }
      } catch (e) {
        console.warn("Failed to fetch proxy image:", e);
      }
      try {
        const res = await fetch(url);
        if (res.ok) {
          return await res.blob();
        }
      } catch (e) {
        console.error("Direct fetch failed too:", e);
      }
    }
    return null;
  };

  const fetchAudioAsBlob = async (url: string): Promise<Blob | null> => {
    if (!url) return null;
    if (url.startsWith("data:")) {
      try {
        const parts = url.split(",");
        const byteString = atob(parts[1]);
        const mimeString = parts[0].split(":")[1].split(";")[0] || "audio/wav";
        const ab = new ArrayBuffer(byteString.length);
        const ia = new Uint8Array(ab);
        for (let i = 0; i < byteString.length; i++) {
          ia[i] = byteString.charCodeAt(i);
        }
        return new Blob([ab], { type: mimeString });
      } catch (err) {
        console.warn("Failed to parse inline base64 audio data", err);
        return null;
      }
    }
    try {
      const res = await fetch(url);
      if (res.ok) {
        return await res.blob();
      }
    } catch (e) {
      console.warn("Failed to fetch audio as blob:", e);
    }
    return null;
  };

  // Synchronize state with LocalStorage and Server database for automatic session recovery
  useEffect(() => {
    try {
      localStorage.setItem("ethos_storyboard_script_text", scriptText);
    } catch (err) {
      console.warn("Could not save scriptText to localStorage:", err);
    }
  }, [scriptText]);

  useEffect(() => {
    try {
      localStorage.setItem("ethos_storyboard_selected_style", selectedStyle);
    } catch (err) {
      console.warn("Could not save selectedStyle to localStorage:", err);
    }
  }, [selectedStyle]);

  // Helper robusto para ler e fazer parse de respostas HTTP com segurança anti-falha de HTML/JSON
  const safeParseResponse = async (response: Response, defaultErrorContext: string): Promise<any> => {
    const text = await response.text();
    let data: any = null;
    let isJson = false;
    try {
      data = JSON.parse(text);
      isJson = true;
    } catch (_) {
      isJson = false;
    }

    if (!response.ok) {
      if (isJson && data && (data.error || data.message)) {
        throw new Error(data.error || data.message);
      }
      let htmlTitle = "";
      if (text.includes("<title>")) {
        const match = text.match(/<title>([\s\S]*?)<\/title>/i);
        if (match && match[1]) {
          htmlTitle = `: ${match[1].trim()}`;
        }
      }
      throw new Error(`${defaultErrorContext} (Status do Servidor: ${response.status}${htmlTitle})`);
    }

    if (!isJson) {
      throw new Error(`Resposta do servidor malformada: Não é um JSON válido`);
    }

    return data;
  };

  // Synchronize state with Server config file for automatic session recovery
  useEffect(() => {
    if (isHydrating) return;
    try {
      localStorage.setItem("custom_gemini_key", customApiKey);
      fetch("/api/storyboard/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customGeminiKey: customApiKey })
      }).catch(() => {});
    } catch (err) {
      console.warn("Could not save customApiKey to localStorage:", err);
    }
  }, [customApiKey, isHydrating]);

  useEffect(() => {
    if (isHydrating) return;
    try {
      localStorage.setItem("custom_openai_key", openAiKey);
      localStorage.setItem("use_openai_for_prompts", String(useOpenAiForPrompts));
      localStorage.setItem("openai_model", openAiModel);
      localStorage.setItem("openai_dalle_model", openAiDalleModel);
      fetch("/api/storyboard/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customOpenAiKey: openAiKey,
          useOpenAiForPrompts,
          openAiModel,
          openAiDalleModel
        })
      }).catch(() => {});
    } catch (err) {
      console.warn("Could not save OpenAI config to localStorage:", err);
    }
  }, [openAiKey, useOpenAiForPrompts, openAiModel, openAiDalleModel, isHydrating]);
  useEffect(() => {
    if (isHydrating || isImporting) return;

    const persistScenes = async () => {
      try {
        const nowStr = new Date().toISOString();
        localStorage.setItem("ethos_storyboard_updated_at", nowStr);

        if (localCacheEnabled) {
          const dehydratedScenes = await Promise.all(scenes.map(async (s) => {
            const cloned = { ...s };
            
            // Active image
            if (cloned.generatedImageUrl && cloned.generatedImageUrl.startsWith("data:")) {
              const key = `img_scene_${s.id}_active`;
              await setCachedImage(key, cloned.generatedImageUrl);
              cloned.generatedImageUrl = `idb://${key}`;
            }
            
            // Versions
            if (cloned.imageVersions && cloned.imageVersions.length > 0) {
              cloned.imageVersions = await Promise.all(cloned.imageVersions.map(async (v) => {
                const clonedV = { ...v };
                if (clonedV.url && clonedV.url.startsWith("data:")) {
                  const key = `img_version_${v.id}`;
                  await setCachedImage(key, clonedV.url);
                  clonedV.url = `idb://${key}`;
                }
                return clonedV;
              }));
            }
            return cloned;
          }));
          
          setLocalStorageItemSafely("ethos_storyboard_scenes", JSON.stringify(dehydratedScenes));
        } else {
          setLocalStorageItemSafely("ethos_storyboard_scenes", JSON.stringify(scenes));
        }
      } catch (err) {
        console.warn("Error during scenes dehydration:", err);
      }
    };

    persistScenes();

  }, [scenes, localCacheEnabled, isHydrating, isImporting]);

  // Robust Session Retrieval on mount from both server and local storage with IndexedDB hydration support
  useEffect(() => {
    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setInterval> | undefined;

    const loadSavedSession = async () => {
      if (cancelled) return;
      setIsHydrating(true);
      
      // Load configurations from server-side user_config.json
      let currentFolder = projectFolder;
      try {
        const configRes = await fetch("/api/storyboard/config");
        if (configRes.ok) {
          const configData = await configRes.json();
          if (configData.customGeminiKey !== undefined) setCustomApiKey(configData.customGeminiKey);
          if (configData.customOpenAiKey !== undefined) setOpenAiKey(configData.customOpenAiKey);
          if (configData.useOpenAiForPrompts !== undefined) setUseOpenAiForPrompts(configData.useOpenAiForPrompts);
          if (configData.openAiModel !== undefined) setOpenAiModel(configData.openAiModel);
          if (configData.openAiDalleModel !== undefined) setOpenAiDalleModel(configData.openAiDalleModel);
          if (configData.ollamaUrl !== undefined) setOllamaUrl(configData.ollamaUrl);
          if (configData.ollamaModel !== undefined) setOllamaModel(configData.ollamaModel);
          if (Array.isArray(configData.enabledPromptModels) && configData.enabledPromptModels.length > 0) {
            setEnabledPromptModels(configData.enabledPromptModels);
            setLocalStorageItemSafely("ethos_enabled_prompt_models", JSON.stringify(configData.enabledPromptModels));
          }
          if (Array.isArray(configData.enabledImageModels) && configData.enabledImageModels.length > 0) {
            setEnabledImageModels(configData.enabledImageModels);
            setLocalStorageItemSafely("ethos_enabled_image_models", JSON.stringify(configData.enabledImageModels));
          }
          if (configData.batchSelectedPromptModel !== undefined) setBatchSelectedPromptModel(configData.batchSelectedPromptModel);
          if (configData.batchSelectedImageModel !== undefined) setBatchSelectedImageModel(configData.batchSelectedImageModel);
          if (configData.projectFolder !== undefined) {
            setProjectFolder(configData.projectFolder);
            currentFolder = configData.projectFolder;
          }
        }
      } catch (err) {
        console.warn("Failed to load server configuration file:", err);
      }

      let loadedData: any = null;
      let loadedSource: "disk" | "legacy" | "none" = "none";

      // A registered document is authoritative, including an empty one.
      // Uses automatic retries and background /api/health reconnection if the local server is still booting or offline.
      try {
        const currentDoc: DocumentResult | null = await documentRequest("/api/project-documents/current");
        if (cancelled) return;
        if (currentDoc) {
          persistence.adopt(currentDoc);
          await applyLoadedDocument(currentDoc);
          setRecoveryCandidate(await persistence.recovery(currentDoc.location.id, currentDoc));
          setError(null);
          setIsHydrating(false);
          window.dispatchEvent(new CustomEvent("diariomaker-server-reconnected"));
          return;
        }
      } catch (err: any) {
        if (cancelled) return;
        if (isNetworkFetchError(err)) {
          setError("Servidor local desconectado (http://localhost:3000). Inicie o DiarioMaker_Dev.bat — assim que o servidor iniciar, seu projeto e todas as imagens serão recarregados automaticamente.");
          if (!reconnectTimer) {
            reconnectTimer = setInterval(async () => {
              if (cancelled) return;
              try {
                const health = await fetch("/api/health", { cache: "no-store" });
                if (health.ok && !cancelled) {
                  clearInterval(reconnectTimer);
                  reconnectTimer = undefined;
                  setError(null);
                  void loadSavedSession();
                }
              } catch {}
            }, 2500);
          }
          return;
        }
        setError(err.message);
        return;
      }

      // 1. Tenta carregar o projeto ativo do servidor
      try {
        if (!loadedData) {
          const response = await fetch(`/api/storyboard/projects/load?folder=${encodeURIComponent(currentFolder)}`);
        if (response.ok) {
          const resJson = await response.json();
          if (resJson.success && resJson.data && Array.isArray(resJson.data.scenes)) {
            loadedData = resJson.data;
            loadedSource = "disk";
          }
        }
        }
      } catch (err) {
        console.warn("Física do projeto não pôde ser carregada do disco:", err);
      }

      // 2. Se não encontrou projeto físico, tenta a sessão legada para retrocompatibilidade
      if (!loadedData) {
        try {
          const response = await fetch("/api/storyboard/session");
          if (response.ok) {
            const data = await response.json();
            if (data && data.scenes && data.scenes.length > 0) {
              loadedData = data;
              loadedSource = "legacy";
            }
          }
        } catch (err) {
          console.warn("Sessão legada do servidor não disponível:", err);
        }
      }

      // 3. Verifica se o localStorage tem uma versão mais recente para evitar perdas pós-reload
      let finalData = loadedData;
      let usedLocalOverServer = false;

      try {
        const localSavedScenes = localStorage.getItem("ethos_storyboard_scenes");
        const localUpdatedAtStr = localStorage.getItem("ethos_storyboard_updated_at");

        if (localSavedScenes) {
          const parsedLocalScenes = JSON.parse(localSavedScenes);
          if (Array.isArray(parsedLocalScenes) && parsedLocalScenes.length > 0) {
            // LocalStorage fallback comparison is skipped unless server file has no scenes or fails.
            // This ensures browser caching does not corrupt correct physical server assets.
            if (!loadedData) {
              // Se não há dados no servidor, restaura local diretamente
              finalData = {
                scenes: parsedLocalScenes,
                stylePreference: localStorage.getItem("ethos_storyboard_style") || "auto",
                projectName: localStorage.getItem("ethos_storyboard_project_name") || "Meu Storyboard",
                scriptText: localStorage.getItem("ethos_storyboard_script_text") || "",
                selectedStyle: localStorage.getItem("ethos_storyboard_selected_style") || "auto",
                connectionGroups: JSON.parse(localStorage.getItem("ethos_storyboard_connection_groups") || "[]"),
                consecutiveNumbering: localStorage.getItem("ethos_storyboard_consecutive_numbering") !== "false",
                diaryDate: localStorage.getItem("ethos_storyboard_diary_date") || "",
                saveVersion: localStorage.getItem("ethos_storyboard_save_version") ? Number(localStorage.getItem("ethos_storyboard_save_version")) : 1,
                updatedAt: localUpdatedAtStr || new Date().toISOString()
              };
            }
          }
        }
      } catch (localErr) {
        console.warn("Erro ao comparar com cache do localStorage:", localErr);
      }

      // 4. Aplica os dados hidratados
      if (finalData && Array.isArray(finalData.scenes)) {
        try {
          const cleaned = finalData.scenes.map((s: any) => {
            if (s.renderStatus === "queued" || s.renderStatus === "rendering") {
              return {
                ...s,
                renderStatus: s.generatedImageUrl ? "completed" : "idle"
              };
            }
            return s;
          });
          const hydrated = await hydrateScenes(cleaned);

          const applyLoadedSession = () => {
            setScenes(hydrated);
            setAudioNarrationUrl(finalData.audioNarrationUrl || localStorage.getItem(`ethos_storyboard_audio_url_${finalData.projectName}`) || undefined);
            const loadedAudioPath = finalData.originalAudioPath || localStorage.getItem(`ethos_storyboard_original_audio_path_${finalData.projectName}`) || (finalData.audioNarrationUrl?.includes("stream-local-audio?path=")
              ? decodeURIComponent(finalData.audioNarrationUrl.match(/[?&]path=([^&]+)/)?.[1] || "")
              : undefined);
            setOriginalAudioPath(loadedAudioPath);
            if (loadedAudioPath) {
              checkAudioPathExists(loadedAudioPath);
            } else {
              setIsAudioMissing(false);
            }

            if (finalData.stylePreference) setStylePreference(finalData.stylePreference);
            if (finalData.projectName) setProjectName(finalData.projectName);
            if (finalData.scriptText) setScriptText(finalData.scriptText);
            if (finalData.scriptReferenceImage !== undefined) setScriptReferenceImage(finalData.scriptReferenceImage || undefined);
            if (finalData.connectionGroups) setConnectionGroups(finalData.connectionGroups);
            if (finalData.selectedStyle) setSelectedStyle(finalData.selectedStyle);
            if (finalData.consecutiveNumbering !== undefined) setConsecutiveNumbering(finalData.consecutiveNumbering);
            if (Array.isArray(finalData.enabledPromptModels) && finalData.enabledPromptModels.length > 0) {
              setEnabledPromptModels(finalData.enabledPromptModels);
              setLocalStorageItemSafely("ethos_enabled_prompt_models", JSON.stringify(finalData.enabledPromptModels));
            }
            if (Array.isArray(finalData.enabledImageModels) && finalData.enabledImageModels.length > 0) {
              setEnabledImageModels(finalData.enabledImageModels);
              setLocalStorageItemSafely("ethos_enabled_image_models", JSON.stringify(finalData.enabledImageModels));
            }
            if (finalData.openAiModel) setOpenAiModel(finalData.openAiModel);
            if (finalData.openAiDalleModel) setOpenAiDalleModel(finalData.openAiDalleModel);
            if (finalData.batchSelectedPromptModel) setBatchSelectedPromptModel(finalData.batchSelectedPromptModel);
            if (finalData.batchSelectedImageModel) setBatchSelectedImageModel(finalData.batchSelectedImageModel);
            
            if (finalData.diaryDate) {
              setDiaryDate(finalData.diaryDate);
            } else {
              const localDiaryDate = localStorage.getItem("ethos_storyboard_diary_date");
              if (localDiaryDate) setDiaryDate(localDiaryDate);
            }
            if (finalData.saveVersion !== undefined) {
              setSaveVersion(Number(finalData.saveVersion));
            } else {
              const localSaveVersion = localStorage.getItem("ethos_storyboard_save_version");
              if (localSaveVersion) setSaveVersion(Number(localSaveVersion));
            }

            if (usedLocalOverServer) {
              setNotification("Restauração Inteligente: Recuperamos suas edições em tempo real mais recentes do navegador!");
            } else if (loadedSource === "disk") {
              setNotification(`✓ Projeto carregado do diretório do servidor: "projects/${projectFolder}"`);
            } else if (loadedSource === "legacy") {
              setNotification("Sessão legada restaurada do servidor com sucesso!");
            }
          };

          checkProjectModelCompatibility(hydrated, finalData.projectName || "Meu Storyboard", applyLoadedSession);
        } catch (hydrationErr) {
          console.error("Hydration failed during load:", hydrationErr);
        }
      }

      // Restaura acervo do localStorage
      try {
        const localSavedArchive = localStorage.getItem("ethos_storyboard_image_archive");
        if (localSavedArchive) {
          const parsedArchive = JSON.parse(localSavedArchive);
          if (Array.isArray(parsedArchive) && parsedArchive.length > 0) {
            const hydratedArc = await hydrateArchive(parsedArchive);
            setSessionImageArchive(hydratedArc);
          }
        }
      } catch (archiveErr) {
        console.warn("Falha ao restaurar acervo de imagens local:", archiveErr);
      }

      setRecoveryCandidate(await persistence.recovery("unsaved"));
      setIsHydrating(false);
    };

    loadSavedSession();
    return () => {
      cancelled = true;
      if (reconnectTimer) clearInterval(reconnectTimer);
    };
  }, []);

  // Synchronize all scene images (active or versioned) into the session image archive to ensure they are always present in the "Acervo Imagens"
  useEffect(() => {
    if (scenes.length === 0) return;
    
    setSessionImageArchive((prevArchive) => {
      const sanitizedPrev = sanitizeArchiveArray(prevArchive);
      const archiveMap = new Map<string, ArchivedImage>();
      
      // Preserve existing archive items using canonical key
      sanitizedPrev.forEach((item) => {
        if (!item.url) return;
        const key = getCanonicalImageKey(item);
        archiveMap.set(key, item);
      });

      let changed = false;
      
      scenes.forEach((scene) => {
        // Sync active image
        if (scene.generatedImageUrl) {
          const activeVersion = (scene.imageVersions || []).find(v => v.url === scene.generatedImageUrl);
          const activeLetter = activeVersion?.letter || "A";
          const activeItemObj = {
            id: `sync-act-${scene.id}-${activeLetter}`,
            url: scene.generatedImageUrl,
            timestamp: new Date().toLocaleTimeString(),
            sceneId: scene.id,
            originalSceneNumber: scene.sceneNumber || "",
            prompt: scene.prompt || "",
            text: scene.text || "",
            model: scene.selectedModel,
            engineName: scene.engineName,
            renderTimeSeconds: scene.renderTimeSeconds,
            letter: activeLetter
          };
          const key = getCanonicalImageKey(activeItemObj);
          if (!archiveMap.has(key)) {
            archiveMap.set(key, activeItemObj);
            changed = true;
          }
        }
        
        // Sync versioned images
        if (scene.imageVersions && scene.imageVersions.length > 0) {
          scene.imageVersions.forEach((v, vIdx) => {
            if (!v.url) return;
            const letter = v.letter || getLetterFromIndex(vIdx);
            const versionItemObj = {
              id: v.id || `sync-v-${scene.id}-${letter}`,
              url: v.url,
              timestamp: v.timestamp || new Date().toLocaleTimeString(),
              sceneId: scene.id,
              originalSceneNumber: scene.sceneNumber || "",
              prompt: v.prompt || scene.prompt || "",
              text: v.description || scene.text || "",
              model: v.model,
              engineName: v.engineName,
              renderTimeSeconds: v.renderTimeSeconds,
              letter: letter
            };
            const key = getCanonicalImageKey(versionItemObj);
            if (!archiveMap.has(key)) {
              archiveMap.set(key, versionItemObj);
              changed = true;
            }
          });
        }
      });
      
      const newArchiveList = Array.from(archiveMap.values());
      return changed || newArchiveList.length !== prevArchive.length ? newArchiveList : prevArchive;
    });
  }, [scenes]);

  // Dynamically renumber scenes to be consecutive if consecutiveNumbering option is enabled
  useEffect(() => {
    if (consecutiveNumbering && scenes.length > 0) {
      const needsRenumbering = scenes.some((s, idx) => s.sceneNumber !== String(idx + 1));
      if (needsRenumbering) {
        setScenes(prev => prev.map((s, idx) => ({ ...s, sceneNumber: String(idx + 1) })));
      }
    }
  }, [consecutiveNumbering, scenes]);

  // Download all generated storyboard images as a single ZIP, cleanly numbered
  const handleDownloadAllImages = async () => {
    const scenesWithImages = scenes.filter(s => s.generatedImageUrl);
    if (scenesWithImages.length === 0) {
      setNotification("Nenhum quadro possui imagem gerada ainda. Gere algumas imagens primeiro!");
      return;
    }

    setIsDownloadingZip(true);
    setNotification("Preparando compilação do arquivo ZIP...");

    try {
      const zip = new JSZip();

      const downloadImage = async (url: string, baseFilename: string) => {
        if (!url) return;
        try {
          const { blob, ext } = await prepareImageBlobForDownload(url);
          const buffer = await blob.arrayBuffer();
          zip.file(`${baseFilename}.${ext}`, buffer);
        } catch (err: any) {
          console.warn(`Erro ao baixar imagem (${baseFilename}):`, err);
          zip.file(
            `ERRO-${baseFilename}-imagem-indisponivel.txt`,
            `Não foi possível baixar a imagem.\nErro: ${err.message || err}\nURL: ${url}`
          );
        }
      };

      const downloadPromises = scenes.flatMap((scene, index) => {
        const sceneNum = consecutiveNumbering 
          ? String(index + 1).padStart(2, "0") 
          : (scene.sceneNumber || String(index + 1));

        // Extract a short, clean slug from the description/text for the filename
        const cleanTitle = (scene.text || "")
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "") // remove portuguese accents
          .replace(/[^a-z0-9]/g, "-")      // replace non-alphanumeric with hyphens
          .replace(/-+/g, "-")             // collapse duplicate hyphens
          .substring(0, 24)                // keep it concise
          .replace(/^-|-$/g, "");          // trim starting or ending hyphens

        if (scene.imageVersions && scene.imageVersions.length > 0) {
          return scene.imageVersions.map((v, vIdx) => {
            const letter = v.letter || getLetterFromIndex(vIdx);
            const baseFilename = `cena-${sceneNum}_${letter}${cleanTitle ? `-${cleanTitle}` : ""}`;
            return downloadImage(v.url, baseFilename);
          });
        } else if (scene.generatedImageUrl) {
          const baseFilename = `cena-${sceneNum}_A${cleanTitle ? `-${cleanTitle}` : ""}`;
          return [downloadImage(scene.generatedImageUrl, baseFilename)];
        }
        return [];
      });

      await Promise.all(downloadPromises);

      const zipContent = await zip.generateAsync({ type: "blob" });
      const downloadUrl = URL.createObjectURL(zipContent);
      
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = `storyboard-cenas-audio-art.zip`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(downloadUrl);

      setNotification("Arquivo ZIP com todas as imagens baixado com sucesso!");
    } catch (err: any) {
      console.error("Erro ao gerar arquivo compactado:", err);
      setError(`Não foi possível compilar o arquivo ZIP: ${err.message || err}`);
    } finally {
      setIsDownloadingZip(false);
    }
  };

  // Clear session to start fresh
  const handleClearSession = async () => {
    try { requireIdle(); await persistence.startNew(); } catch (err: any) { setError(err.message); return; }
    setAudioNarrationUrl(undefined); setHistory([]); setRedoStack([]);
    setScenes([]);
    setSessionImageArchive([]);
    setStylePreference("auto");
    setScriptText("");
    setScriptReferenceImage(undefined);
    setSelectedStyle("auto");
    setDiaryDate("");
    setSaveVersion(1);
    setProjectName("Meu Storyboard");
    setError(null);
    setResetTrigger(prev => prev + 1);
    
    // Preserve caches and recovery drafts belonging to other documents.

    try {
      localStorage.removeItem("ethos_storyboard_scenes");
      localStorage.removeItem("ethos_storyboard_style");
      localStorage.removeItem("ethos_storyboard_image_archive");
      localStorage.removeItem("ethos_storyboard_script_reference_image");
      localStorage.removeItem("ethos_storyboard_script_text");
      localStorage.removeItem("ethos_storyboard_selected_style");
      localStorage.removeItem("ethos_storyboard_project_name");
      localStorage.removeItem("ethos_storyboard_diary_date");
      localStorage.removeItem("ethos_storyboard_save_version");
    } catch (_) {}
    
    setNotification("Novo projeto iniciado. O projeto anterior foi preservado.");
    setShowConfirmClear(false);
  };

  // Test custom API Key connectivity and validity
  const handleTestApiKey = async () => {
    if (!customApiKey || !customApiKey.trim()) {
      setKeyTestResult({ success: false, message: "Insira uma chave válida no campo antes de testar." });
      return;
    }
    setIsTestingKey(true);
    setKeyTestResult(null);
    try {
      const response = await fetch("/api/storyboard/test-key", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-gemini-key": customApiKey
        },
        body: JSON.stringify({ customApiKey })
      });
      const data = await safeParseResponse(response, "Chave de API inválida ou erro na validação.");
      setKeyTestResult({ success: true, message: data.message });
      setNotification("Chave de API validada com sucesso!");
    } catch (err: any) {
      setKeyTestResult({ success: false, message: err.message || "Erro ao validar chave de API." });
    } finally {
      setIsTestingKey(false);
    }
  };

  // Test OpenAI API key validity
  const handleTestOpenAiKey = async () => {
    if (!openAiKey || !openAiKey.trim()) {
      setOpenAiKeyTestResult({ success: false, message: "Insira uma chave OpenAI válida no campo antes de testar." });
      return;
    }
    setIsOpenAiTestingKey(true);
    setOpenAiKeyTestResult(null);
    try {
      const response = await fetch("/api/storyboard/test-key", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-openai-key": openAiKey
        },
        body: JSON.stringify({ openAiKey, provider: "openai" })
      });
      const data = await safeParseResponse(response, "Chave de API OpenAI inválida ou erro na validação.");
      setOpenAiKeyTestResult({
        success: true,
        message: data.message,
        totalAllowed: data.totalAllowed,
        allowedImageModels: data.allowedImageModels,
        allowedTextModels: data.allowedTextModels,
        missingCatalogModels: data.missingCatalogModels
      });
      setNotification(`✓ Chave OpenAI verificada com sucesso! ${data.totalAllowed || 0} modelos liberados.`);
    } catch (err: any) {
      setOpenAiKeyTestResult({ success: false, message: err.message || "Erro ao validar chave de API OpenAI." });
    } finally {
      setIsOpenAiTestingKey(false);
    }
  };

  // Explicitly retrieve previous session from persistent server storage and localStorage
  const handleManualRestoreSession = async () => {
    try {
      const response = await fetch("/api/storyboard/session");
      if (response.ok) {
        const data = await safeParseResponse(response, "Erro ao recuperar sessão.");
        if (data.scenes && Array.isArray(data.scenes) && data.scenes.length > 0) {
          setScenes(data.scenes);
          if (data.stylePreference) {
            setStylePreference(data.stylePreference);
          }
          setNotification("A sua última sessão de filmagem foi restaurada com sucesso do servidor!");
        } else {
          setNotification("Nenhuma sessão de filmagem anterior foi encontrada no servidor.");
        }
      } else {
        setNotification("Não foi possível alcançar o servidor de rascunhos.");
      }
    } catch (err) {
      console.error(err);
      setError("Dificuldade técnica ao tentar ler a sessão salva.");
    }
  };

  // Auto-clear notifications
  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => setNotification(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  const detectStylePreference = (text: string): string => {
    const textLower = text.toLowerCase();
    let bestStyleId = "auto";
    let maxMatches = 0;
    
    artisticStyles.forEach((style) => {
      if (!style.autoDetectKeywords) return;
      const keywords = style.autoDetectKeywords
        .split(",")
        .map(k => k.trim().toLowerCase())
        .filter(k => k.length > 0);
        
      let matchCount = 0;
      keywords.forEach((kw) => {
        if (textLower.includes(kw)) {
          matchCount++;
        }
      });
      
      if (matchCount > maxMatches) {
        maxMatches = matchCount;
        bestStyleId = style.id;
      }
    });
    
    return bestStyleId;
  };

  const handleGenerateStoryboard = async (
    rawText: string, 
    preference: StylePreference, 
    referenceImage?: string,
    selectedEngine?: string,
    selectedTextModel?: string
  ) => {
    pushToHistory([]);
    setIsGenerating(true);
    setError(null);
    setStylePreference(preference);
    setActiveView("storyboard");

    const engineLower = (selectedEngine || "").toLowerCase();
    const isOllamaSelected = engineLower.startsWith("ollama:") || engineLower.includes("ollama");
    const isOpenAiSelected = engineLower.startsWith("gpt-") || engineLower.startsWith("o1") || engineLower.startsWith("o3") || engineLower.startsWith("openai:") || selectedEngine === "openai";

    // If an engine is explicitly specified, respect it. Otherwise fallback to the general toggle.
    const useOpenAi = selectedEngine ? isOpenAiSelected : (useOpenAiForPrompts && !!openAiKey);

    const resolvedStyleId = preference === "auto" ? detectStylePreference(rawText) : preference;
    const matchedStyle = artisticStyles.find(s => s.id === resolvedStyleId);
    const stylePrompt = matchedStyle ? matchedStyle.prompt : "";

    try {
      if (isOllamaSelected) {
        try {
          const activeOllamaUrl = ollamaUrl.trim().replace(/\/$/, "");
          const systemInstruction = `You are an expert film director and AI storyboard prompt engineer. Your task is to analyze the narrative script and segment it into logical, pacing-appropriate sequential scenes. You MUST map 100% of the input text into sequential scenes verbatim in the "text" field.
Output MUST be valid JSON only, matching this schema exactly:
{
  "scenes": [
    {
      "text": "verbatim narration segment from the script",
      "description": "visual scene description in Brazilian Portuguese",
      "prompt": "detailed image prompt in English ending with 16:9 aspect ratio"
    }
  ]
}`;
          const userPromptText = `Script:\n"""\n${rawText}\n"""\n\nStyle guidelines:\n${stylePrompt || resolvedStyleId}`;
          
          const ollamaResponse = await fetch(`${activeOllamaUrl}/api/generate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: ollamaModel,
              prompt: `${systemInstruction}\n\n${userPromptText}`,
              stream: false,
              options: { temperature: 0.3 }
            })
          });
          
          if (!ollamaResponse.ok) {
            throw new Error(`Ollama returned HTTP error ${ollamaResponse.status}`);
          }
          
          const ollamaData = await ollamaResponse.json();
          const responseText = ollamaData.response;
          
          const jsonMatch = responseText.match(/\{[\s\S]*\}/);
          const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : responseText);
          
          if (parsed && Array.isArray(parsed.scenes)) {
            const initializedScenes = parsed.scenes.map((s: any, idx: number) => ({
              id: `scene-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 7)}`,
              text: s.text || "",
              description: s.description || "",
              prompt: s.prompt || "",
              sceneNumber: String(idx + 1),
              generationGuidelines: s.generationGuidelines || "",
              sceneStylePreference: s.sceneStylePreference || "auto",
              promptAiModel: "ollama",
              promptAiModelUsed: "ollama",
              promptTargetTool: "Nano Banana",
            }));
            setScenes(initializedScenes);
            setNotification("✓ Storyboard gerado com sucesso localmente via Ollama!");
            return initializedScenes;
          } else {
            throw new Error("Ollama returned invalid format.");
          }
          
        } catch (ollamaErr: any) {
          console.error("Ollama segmentation failed, using deterministic local segmenter:", ollamaErr);
          const segments = rawText.split(/\n+/).map(p => p.trim()).filter(p => p.length > 0);
          const initializedScenes = segments.map((text, idx) => ({
            id: `scene-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 7)}`,
            text: text,
            description: "Cena de meditação contemplativa.",
            prompt: `Scenic landscape cinematography: ${text}, 16:9 aspect ratio`,
            sceneNumber: String(idx + 1),
            generationGuidelines: "",
            sceneStylePreference: "auto",
            promptAiModel: "ollama",
            promptTargetTool: "Nano Banana",
          }));
          setScenes(initializedScenes);
          setError(`⚠️ Conexão com Ollama falhou (${ollamaErr.message || "Erro de rede"}). O roteiro foi segmentado usando o algoritmo local inteligente.`);
          return initializedScenes;
        } finally {
          setIsGenerating(false);
        }
        return;
      }

      const response = await fetch("/api/storyboard/generate", {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
          ...(useOpenAi ? {
            "x-use-openai": "true",
            "x-openai-key": openAiKey,
            "x-openai-model": selectedTextModel || openAiModel
          } : {})
        },
        body: JSON.stringify({ rawText, stylePreference: preference, customApiKey, scriptReferenceImage: referenceImage, stylePrompt }),
      });

      const data = await safeParseResponse(response, "Algo deu errado durante a geração do storyboard.");
      if (data.scenes && Array.isArray(data.scenes)) {
        const initializedScenes = data.scenes.map((s: any, idx: number) => ({
          id: `scene-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 7)}`,
          text: s.text || "",
          description: s.description || "",
          prompt: s.prompt || "",
          sceneNumber: String(idx + 1),
          generationGuidelines: s.generationGuidelines || "",
          sceneStylePreference: s.sceneStylePreference || "auto",
          promptAiModel: s.promptAiModel || "gemini-3.5-flash",
          promptAiModelUsed: s.promptAiModelUsed,
          promptTargetTool: s.promptTargetTool || "Nano Banana",
        }));
        setScenes(initializedScenes);
        if (data.isFallbackActive) {
          setError(`⚠️ Aviso do Diretor: ${data.fallbackReason || "Devido à alta demanda ou cota saturada nos servidores públicos do Gemini, o seu roteiro foi estruturado perfeitamente pelo Diretor de Arte local offline. O estúdio continua 100% operacional!"}`);
        } else {
          setNotification("Storyboard gerado com sucesso pelo Art Director AI!");
        }
        return initializedScenes;
      } else {
        throw new Error("Formato de resposta inválido recebido da IA.");
      }
    } catch (err: any) {
      setError(err.message || "Erro de conexão com o servidor.");
      return [];
    } finally {
      setIsGenerating(false);
    }
  };

  // Regenerate prompts and description for a single Scene row (queued)
  const handleRegenerateScene = (index: number, andGenerateImage?: boolean) => {
    if (index < 0 || index >= scenes.length) return;
    const targetScene = scenes[index];

    handleUpdateScene(targetScene.id, {
      promptQueueStatus: "queued",
      generateImageAfterPrompt: !!andGenerateImage,
      ...(andGenerateImage ? { disableImageStatus: false } : {})
    });
    setShowQueuePanel(true);
  };

  // Update specific fields of a scene, dynamically tracking prompt modifications and image version histories
  const handleUpdateScene = (
    id: string,
    fields: Partial<StoryboardScene>,
    isEventAutosaveTrigger = false,
    versionMetadata?: { prompt?: string }
  ) => {
    const scene = scenes.find(s => s.id === id);
    if (!scene) return;

    const hasOwn = (key: keyof StoryboardScene) => Object.prototype.hasOwnProperty.call(fields, key);

    // Skip pure no-op updates (e.g. debounce followed by onBlur with identical text) to prevent redundant Undo levels
    const hasFieldChange = (Object.keys(fields) as Array<keyof StoryboardScene>).some((key) => {
      const nextVal = fields[key];
      const prevVal = scene[key];
      if (key === "generationGuidelines" || key === "globalGenerationGuidelines") {
        return (nextVal ?? "") !== (prevVal ?? "");
      }
      return nextVal !== prevVal;
    });
    if (!isEventAutosaveTrigger && !hasFieldChange) {
      return;
    }

    // Only push to history if a user-edited text field, guideline (including explicit removal via undefined), or image URL actually changed value
    const isUserEdit =
      (hasOwn("text") && fields.text !== scene.text) ||
      (hasOwn("prompt") && fields.prompt !== scene.prompt) ||
      (hasOwn("description") && fields.description !== scene.description) ||
      (hasOwn("generatedImageUrl") && (fields.generatedImageUrl ?? "") !== (scene.generatedImageUrl ?? "")) ||
      (hasOwn("generationGuidelines") && (fields.generationGuidelines ?? "") !== (scene.generationGuidelines ?? "")) ||
      (hasOwn("globalGenerationGuidelines") && (fields.globalGenerationGuidelines ?? "") !== (scene.globalGenerationGuidelines ?? ""));
    if (isUserEdit) {
      pushToHistory();
    }

    // Calculate updated image versions and letters
    let currentCount = scene.imageCount !== undefined ? scene.imageCount : 0;
    let updatedVersions = fields.imageVersions !== undefined ? fields.imageVersions : (scene.imageVersions || []);

    // Ensure existing versions have letters
    updatedVersions = updatedVersions.map((v, vIdx) => {
      if (!v.letter) {
        const letter = getLetterFromIndex(vIdx);
        if (vIdx + 1 > currentCount) {
          currentCount = vIdx + 1;
        }
        return { ...v, letter };
      }
      return v;
    });

    let oldLetter = "A";
    let newLetter = "A";

    const matchedOld = updatedVersions.find(v => v.url === scene.generatedImageUrl);
    if (matchedOld?.letter) {
      oldLetter = matchedOld.letter;
    }

    // If there is an old active generated image that isn't in versions yet, we will push it first
    if (scene.generatedImageUrl && fields.generatedImageUrl && !isSameImage(fields.generatedImageUrl, scene.generatedImageUrl)) {
      if (!updatedVersions.some(v => isSameImage(v.url, scene.generatedImageUrl))) {
        const letter = getLetterFromIndex(currentCount);
        oldLetter = letter;
        currentCount += 1;
        const oldVersion = {
          id: Math.random().toString(36).substring(2, 9),
          url: scene.generatedImageUrl,
          timestamp: new Date().toLocaleTimeString(),
          prompt: scene.prompt,
          model: scene.selectedModel || "Desconhecido",
          engineName: scene.engineName || "Geração",
          renderTimeSeconds: scene.renderTimeSeconds,
          description: scene.description,
          letter: letter,
          chatHistory: scene.chatHistory || []
        };
        updatedVersions = [oldVersion, ...updatedVersions];
      }
    }

    // Effective prompt to persist in image version history & archive (uses the exact rendered prompt when provided)
    const effectiveVersionPrompt = versionMetadata?.prompt || fields.prompt || scene.prompt;

    // If the new active image is set and is not yet in versions
    if (fields.generatedImageUrl && !updatedVersions.some(v => isSameImage(v.url, fields.generatedImageUrl))) {
      const letter = getLetterFromIndex(currentCount);
      newLetter = letter;
      currentCount += 1;
      const newVersion = {
        id: Math.random().toString(36).substring(2, 9),
        url: fields.generatedImageUrl,
        timestamp: new Date().toLocaleTimeString(),
        prompt: effectiveVersionPrompt,
        model: fields.selectedModel || scene.selectedModel || "Desconhecido",
        engineName: fields.engineName || scene.engineName || "Geração",
        renderTimeSeconds: fields.renderTimeSeconds || scene.renderTimeSeconds,
        description: fields.description || scene.description,
        letter: letter,
        chatHistory: fields.chatHistory || []
      };
      updatedVersions = [newVersion, ...updatedVersions].slice(0, 6);
    } else if (fields.generatedImageUrl) {
      updatedVersions = updatedVersions.slice(0, 6);
      const matchedNew = updatedVersions.find(v => isSameImage(v.url, fields.generatedImageUrl));
      if (matchedNew?.letter) {
        newLetter = matchedNew.letter;
      }
    }

    // Sanitize image versions to purge any duplicate entries
    updatedVersions = sanitizeArchiveArray(updatedVersions as any) as any;

    // Update image archive
    if (fields.generatedImageUrl) {
      setSessionImageArchive((prevArchive) => {
        let updatedArchive = [...prevArchive];
        
        // Add old image with its oldLetter
        if (scene.generatedImageUrl && !isSameImage(scene.generatedImageUrl, fields.generatedImageUrl)) {
          if (!updatedArchive.some(item => isSameImage(item.url, scene.generatedImageUrl))) {
            updatedArchive.push({
              id: Math.random().toString(36).substring(2, 9),
              url: scene.generatedImageUrl,
              timestamp: new Date().toLocaleTimeString(),
              sceneId: id,
              originalSceneNumber: scene.sceneNumber || "",
              prompt: scene.prompt || "",
              text: scene.text || "",
              model: scene.selectedModel,
              engineName: scene.engineName,
              renderTimeSeconds: scene.renderTimeSeconds,
              letter: oldLetter
            });
          }
        }
        
        // Add new image with its newLetter
        if (!updatedArchive.some(item => isSameImage(item.url, fields.generatedImageUrl))) {
          updatedArchive.push({
            id: Math.random().toString(36).substring(2, 9),
            url: fields.generatedImageUrl!,
            timestamp: new Date().toLocaleTimeString(),
            sceneId: id,
            originalSceneNumber: scene.sceneNumber || "",
            prompt: effectiveVersionPrompt || "",
            text: fields.text || scene.text || "",
            model: fields.selectedModel || scene.selectedModel,
            engineName: fields.engineName || scene.engineName,
            renderTimeSeconds: fields.renderTimeSeconds || scene.renderTimeSeconds,
            letter: newLetter
          });
        }
        return sanitizeArchiveArray(updatedArchive);
      });
    }

    // Trigger notifications based on changes from previous state (outside of the setScenes callback to prevent strict-mode double triggers)
    if (fields.renderStatus === "completed" && fields.generatedImageUrl && scene.renderStatus !== "completed") {
      const sceneIndex = scenes.findIndex((s) => s.id === id);
      const sceneNum = fields.sceneNumber || scene.sceneNumber || String(sceneIndex + 1).padStart(2, "0");
      if (activeStudioSceneIdRef.current !== id) {
        addFloatingNotification({
          sceneId: id,
          sceneNumber: sceneNum,
          type: "image",
          imageUrl: fields.generatedImageUrl,
          message: `O render da cena ${sceneNum} foi efetuado no Estúdio AI.`
        });
      }
    }

    if ((fields.promptQueueStatus === "completed" || (fields.promptQueueStatus === undefined && scene.promptQueueStatus === "generating")) && fields.prompt && scene.promptQueueStatus !== "completed") {
      const sceneIndex = scenes.findIndex((s) => s.id === id);
      const sceneNum = fields.sceneNumber || scene.sceneNumber || String(sceneIndex + 1).padStart(2, "0");
      addFloatingNotification({
        sceneId: id,
        sceneNumber: sceneNum,
        type: "text",
        message: `O prompt da cena ${sceneNum} foi refinado com sucesso.`
      });
    }

    // Now update scenes state
    setScenes((prev) => {
      const nextScenes = prev.map((s) => {
        if (s.id === id) {
          const isPromptChanging = fields.prompt !== undefined && fields.prompt !== s.prompt;
          const isGuidelinesChangingOnEmpty =
            ((hasOwn("generationGuidelines") && (fields.generationGuidelines ?? "") !== (s.generationGuidelines ?? "")) ||
              (hasOwn("globalGenerationGuidelines") && (fields.globalGenerationGuidelines ?? "") !== (s.globalGenerationGuidelines ?? ""))) &&
            (!s.generatedImageUrl || !!s.disableImageStatus);
          return {
            ...s,
            ...fields,
            imageVersions: updatedVersions,
            imageCount: currentCount,
            isPromptModified: isPromptChanging
              ? true
              : (fields.isPromptModified !== undefined
                  ? fields.isPromptModified
                  : (isGuidelinesChangingOnEmpty ? false : s.isPromptModified))
          };
        }
        return s;
      });
      if (isEventAutosaveTrigger || isUserEdit) {
        setTimeout(() => triggerAutosave(nextScenes), 0);
      }
      return nextScenes;
    });
  };

  const handleSelectSceneImage = (id: string, fields: Partial<StoryboardScene>) => {
    setScenes((prev) => {
      const nextScenes = prev.map((s) => {
        if (s.id === id) {
          return {
            ...s,
            ...fields,
            isPromptModified: false
          };
        }
        return s;
      });
      setTimeout(() => triggerAutosave(nextScenes), 0);
      return nextScenes;
    });
  };

  // State and Ref for sequential image rendering queue
  const [activeRenderId, setActiveRenderId] = useState<string | null>(null);
  const activeRenderIdRef = React.useRef<string | null>(null);
  const renderOpControllerRef = React.useRef(createQueueOperationController());

  // State and Ref for sequential prompt generation queue
  const [activePromptId, setActivePromptId] = useState<string | null>(null);
  const activePromptIdRef = React.useRef<string | null>(null);
  const promptOpControllerRef = React.useRef(createQueueOperationController());

  // Background-safe Visual Marker (Direção Visual) runners per scene — survive closing Estúdio AI,
  // never auto-replace scene.generatedImageUrl, and invalidate strictly on scene delete / project switch / unmount.
  const markerOpControllersRef = React.useRef<Map<string, ReturnType<typeof createQueueOperationController>>>(new Map());
  const [markerGeneratingScenes, setMarkerGeneratingScenes] = useState<Record<string, boolean>>({});
  const [markerErrors, setMarkerErrors] = useState<Record<string, string>>({});

  const cancelAllMarkerOps = () => {
    markerOpControllersRef.current.forEach((ctrl) => ctrl.cancelAll());
    markerOpControllersRef.current.clear();
    setMarkerGeneratingScenes({});
    setMarkerErrors({});
  };

  const cancelMarkerOpForScene = (sceneId: string) => {
    const ctrl = markerOpControllersRef.current.get(sceneId);
    if (ctrl) {
      ctrl.cancelAll();
      markerOpControllersRef.current.delete(sceneId);
    }
    setMarkerGeneratingScenes((prev) => {
      if (!prev[sceneId]) return prev;
      const next = { ...prev };
      delete next[sceneId];
      return next;
    });
  };

  const handleUpdateMarkerDraft = (sceneId: string, nextDraft: VisualMarkerDraft | undefined) => {
    handleUpdateScene(sceneId, { visualMarkerDraft: nextDraft }, true);
  };

  const handleRunVisualMarkerGeneration = async (
    sceneId: string,
    payload: UnifiedStudioGeneratePayload
  ) => {
    let controller = markerOpControllersRef.current.get(sceneId);
    if (!controller) {
      controller = createQueueOperationController();
      markerOpControllersRef.current.set(sceneId, controller);
    }
    const op = controller.start(sceneId);
    const originFolder = persistence.currentLocation()?.id || projectFolder;

    setMarkerGeneratingScenes((prev) => ({ ...prev, [sceneId]: true }));
    setMarkerErrors((prev) => {
      if (!prev[sceneId]) return prev;
      const next = { ...prev };
      delete next[sceneId];
      return next;
    });
    window.dispatchEvent(new CustomEvent("diariomaker-job", { detail: { id: `marker-${sceneId}`, active: true } }));

    const resolveIdbIfNeeded = async (url?: string): Promise<string | undefined> => {
      if (!url) return undefined;
      if (!url.startsWith("idb://")) return url;
      const cached = await getCachedImage(url.slice(6));
      if (!cached) {
        throw new Error("Uma imagem em cache local não foi encontrada. Recarregue a cena antes de gerar.");
      }
      return cached;
    };

    try {
      const sceneSnapshot = scenes.find((s) => s.id === sceneId);
      const requestBaseImageUrl = await resolveIdbIfNeeded(payload.baseImageUrl);

      const resolvedGeneralRefs: VisualReferenceImage[] = [];
      for (const ref of payload.generalReferences || []) {
        const resolvedUrl = await resolveIdbIfNeeded(ref.url);
        if (resolvedUrl) {
          resolvedGeneralRefs.push({ ...ref, url: resolvedUrl });
        }
      }

      const resolvedAnnotations: VisualAnnotation[] = [];
      for (const ann of payload.annotations || []) {
        if (ann.referenceImage?.url) {
          const resolvedRefUrl = await resolveIdbIfNeeded(ann.referenceImage.url);
          resolvedAnnotations.push({
            ...ann,
            referenceImage: resolvedRefUrl ? { ...ann.referenceImage, url: resolvedRefUrl } : undefined,
          });
        } else {
          resolvedAnnotations.push(ann);
        }
      }

      // Optional Prompt AI refinement when a prompt LLM model (not "direct") is selected AND there is a general chat message
      let effectivePrompt = payload.prompt;
      let refinedDescription: string | undefined = undefined;
      let directorReasoning: string | undefined = undefined;

      if (payload.promptModel && payload.promptModel !== "direct" && payload.generalPrompt.trim()) {
        try {
          const chatRouting = resolvePromptModelRouting({
            scenePromptModel: payload.promptModel,
            useOpenAiForPrompts,
            defaultOpenAiModel: openAiModel,
            defaultGeminiModel: "gemini-2.5-flash",
            hasOpenAiKey: Boolean(openAiKey),
          });
          const isUsingOpenAi = chatRouting.provider === "openai";
          const connectedScenes = sceneSnapshot?.connectionGroupId
            ? scenes
                .filter((s) => s.connectionGroupId === sceneSnapshot.connectionGroupId && s.id !== sceneId)
                .map((s) => ({
                  sceneNumber: s.sceneNumber,
                  text: s.text,
                  description: s.description,
                  prompt: s.prompt,
                  visualInstructionImage: s.visualInstructionImage,
                }))
            : [];

          const chatRes = await fetch("/api/storyboard/chat-edit", {
            method: "POST",
            signal: op.signal,
            headers: {
              "Content-Type": "application/json",
              ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
              ...(isUsingOpenAi
                ? {
                    "x-use-openai": "true",
                    ...(openAiKey ? { "x-openai-key": openAiKey } : {}),
                    "x-openai-model": chatRouting.model,
                  }
                : {}),
            },
            body: JSON.stringify({
              sceneText: sceneSnapshot?.text || "",
              chatHistory: (sceneSnapshot?.chatHistory || []).slice(-6),
              userMessage: payload.generalPrompt.trim(),
              currentDescription: sceneSnapshot?.description || "",
              currentPrompt: sceneSnapshot?.prompt || "",
              stylePreference,
              visualInstructionImage: resolvedGeneralRefs[0]?.url || sceneSnapshot?.visualInstructionImage,
              currentImageUrl: requestBaseImageUrl,
              customApiKey,
              connectedScenes,
              model: isUsingOpenAi ? `openai:${chatRouting.model}` : chatRouting.model,
            }),
          });
          if (!controller.isCurrent(op.token)) return;
          if (chatRes.ok) {
            const editResult = await chatRes.json();
            if (editResult?.newDescription) refinedDescription = editResult.newDescription;
            if (editResult?.reasoning) directorReasoning = editResult.reasoning;
            if (editResult?.newPrompt) {
              const enrichedGeneral = `${payload.generalPrompt.trim()}\nDireção artística refinada: ${editResult.newPrompt}`;
              effectivePrompt = buildVisualDirectionPrompt(payload.annotations, {
                preserveRest: payload.preserveRest,
                scenePrompt: editResult.newPrompt,
                generalPrompt: enrichedGeneral,
                generalReferences: payload.generalReferences,
                hasBaseImage: Boolean(payload.baseImageUrl),
              });
            }
          }
        } catch (promptErr: any) {
          if (!controller.isCurrent(op.token) || promptErr?.name === "AbortError") return;
          console.warn("Refinamento opcional de prompt falhou; seguindo com pedido direto:", promptErr);
        }
      }

      // Build strictly ordered & explicitly role-tagged reference manifest:
      // 1. base -> 2. annotation_map (if annotations > 0) -> 3..k general_reference -> k+1..m annotation_reference (#N)
      const referenceManifest = buildUnifiedReferenceManifest({
        baseImageUrl: requestBaseImageUrl,
        annotatedMapDataUrl: payload.annotatedMapDataUrl,
        annotations: resolvedAnnotations,
        generalReferences: resolvedGeneralRefs,
      });

      const response = await fetch("/api/storyboard/generate-image", {
        method: "POST",
        signal: op.signal,
        headers: {
          "Content-Type": "application/json",
          ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
          ...(openAiKey
            ? {
                "x-openai-key": openAiKey,
                "x-openai-dalle-model":
                  payload.model === "gpt-image-2" || payload.model === "dall-e-3"
                    ? payload.model
                    : openAiDalleModel || "gpt-image-2",
              }
            : {}),
        },
        body: JSON.stringify({
          prompt: effectivePrompt,
          model: payload.model || "nano_banana",
          referenceImages: referenceManifest.map((item) => ({
            url: item.url,
            role: item.role,
            label: item.label,
            ...(item.markerNumber ? { markerNumber: item.markerNumber } : {}),
          })),
          customApiKey,
        }),
      });

      const data = await safeParseResponse(response, "Falha ao gerar candidato no Estúdio AI.");
      if (!controller.isCurrent(op.token)) return;

      const base64ImageUrl = data.imageUrl;
      let serverDiskUrl = "";
      try {
        const imgSaveRes = await fetch("/api/storyboard/projects/save-image", {
          method: "POST",
          signal: op.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            folder: originFolder,
            sceneId,
            sceneNumber: sceneSnapshot?.sceneNumber || "",
            imageUrl: base64ImageUrl,
          }),
        });
        if (!controller.isCurrent(op.token)) return;
        if (imgSaveRes.ok) {
          const imgSaveData = await imgSaveRes.json();
          if (imgSaveData.success && imgSaveData.url) {
            serverDiskUrl = imgSaveData.url;
          }
        }
      } catch (saveErr) {
        if (!controller.isCurrent(op.token)) return;
        console.warn("Erro ao salvar candidato do Estúdio AI no disco:", saveErr);
      }

      if (!controller.isCurrent(op.token)) return;

      const finalCandidateUrl = serverDiskUrl || base64ImageUrl;
      const timestamp = new Date().toLocaleTimeString();
      const candidateId = `cand-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      // Store result ONLY as candidate (and in chat history) — NEVER auto-replace scene.generatedImageUrl!
      // Preserve current user draft (including an intentionally cleared `[]` annotations list!).
      setScenes((prev) => {
        const nextScenes = prev.map((s) => {
          if (s.id !== sceneId) return s;

          const candidateObj = {
            id: candidateId,
            url: finalCandidateUrl,
            model: payload.model,
            engineName: data.metadata?.engineName || payload.model,
            promptUsed: effectivePrompt,
            descriptionUsed: refinedDescription,
            reasoning: directorReasoning,
            timestamp,
            annotationsSnapshot: payload.annotations,
            preserveRest: payload.preserveRest,
            generalPrompt: payload.generalPrompt,
            generalReferencesSnapshot: payload.generalReferences,
          };

          const existingDraft = s.visualMarkerDraft;
          const isStudioOpenForThisScene =
            typeof activeStudioSceneIdRef === "undefined" || activeStudioSceneIdRef.current === sceneId;
          const draftMatchesOrigin =
            !existingDraft ||
            !existingDraft.baseImage?.url ||
            !payload.baseImageUrl ||
            isSameImage(existingDraft.baseImage.url, payload.baseImageUrl);

          const attemptObj = attemptFromCandidate(candidateObj, payload.baseImageUrl);
          const nextUnappliedAttempts = upsertUnappliedAttempt(existingDraft?.unappliedAttempts, attemptObj);

          const nextDraft: VisualMarkerDraft = draftMatchesOrigin
            ? {
                ...(existingDraft || createCleanMarkerDraft(payload.baseImageUrl || "", payload.preserveRest)),
                baseImage: existingDraft?.baseImage?.url
                  ? existingDraft.baseImage
                  : { url: payload.baseImageUrl || "" },
                // Strictly preserve existingDraft.annotations (even if user cleared it to `[]` while generating!)
                annotations: existingDraft ? existingDraft.annotations : payload.annotations,
                preserveRest: existingDraft ? existingDraft.preserveRest : payload.preserveRest,
                generalPrompt: existingDraft ? (existingDraft.generalPrompt ?? "") : payload.generalPrompt,
                generalReferences: existingDraft ? (existingDraft.generalReferences || []) : payload.generalReferences,
                // If Studio is open on this scene, show candidate in comparator immediately; if closed via Esc, keep it in unappliedAttempts so reopening stays on original base!
                candidate: isStudioOpenForThisScene ? candidateObj : undefined,
                unappliedAttempts: nextUnappliedAttempts,
                updatedAt: new Date().toISOString(),
              }
            : {
                ...existingDraft,
                // User already returned to original base (e.g. pressed Esc after continuing on candidate): keep original base intact and record late result in unappliedAttempts!
                unappliedAttempts: nextUnappliedAttempts,
                updatedAt: new Date().toISOString(),
              };

          const summaryParts: string[] = [];
          if (payload.generalPrompt.trim()) summaryParts.push("pedido geral");
          if (payload.annotations.length > 0) summaryParts.push(`${payload.annotations.length} marcação(ões)`);
          if (payload.generalReferences.length > 0) summaryParts.push(`${payload.generalReferences.length} ref. geral(is)`);

          const markerHistoryMsg = {
            id: `msg-studio-${Date.now()}`,
            role: "assistant" as const,
            text: `🎯 Candidato gerado no Estúdio AI (${summaryParts.join(" + ") || "edição visual"}). Compare Antes/Depois e aplique via '✓ Usar na Cena'.`,
            reasoning: directorReasoning,
            imageUrl: finalCandidateUrl,
            model: payload.model,
            promptUsed: effectivePrompt,
            descriptionUsed: refinedDescription,
            annotationsUsed: payload.annotations,
            baseImageUrl: payload.baseImageUrl,
            preserveRestUsed: payload.preserveRest,
            generalPromptUsed: payload.generalPrompt,
            generalReferencesUsed: payload.generalReferences,
            timestamp,
          };

          const nextChatHistory = [...(s.chatHistory || []), markerHistoryMsg];
          const nextImageVersions = (s.imageVersions || []).map((v) =>
            payload.baseImageUrl && isSameImage(v.url, payload.baseImageUrl)
              ? { ...v, chatHistory: [...(v.chatHistory || []), markerHistoryMsg] }
              : v
          );

          return {
            ...s,
            visualMarkerDraft: nextDraft,
            chatHistory: nextChatHistory,
            imageVersions: nextImageVersions,
          };
        });
        setTimeout(() => triggerAutosave(nextScenes), 0);
        return nextScenes;
      });

      const sceneIdx = scenes.findIndex((s) => s.id === sceneId);
      const sceneNum = scenes[sceneIdx]?.sceneNumber || String(sceneIdx + 1).padStart(2, "0");
      setNotification(`✓ Candidato do Estúdio AI pronto na cena #${sceneNum}! Compare Antes/Depois e aplique se desejar.`);
    } catch (err: any) {
      if (!controller.isCurrent(op.token) || err?.name === "AbortError") {
        return;
      }
      const msg = err?.message || "Erro ao gerar candidato no Estúdio AI.";
      setMarkerErrors((prev) => ({ ...prev, [sceneId]: msg }));
      setError(`Estúdio AI: ${msg}`);
    } finally {
      if (controller.release(op.token)) {
        setMarkerGeneratingScenes((prev) => {
          const next = { ...prev };
          delete next[sceneId];
          return next;
        });
        window.dispatchEvent(new CustomEvent("diariomaker-job", { detail: { id: `marker-${sceneId}`, active: false } }));
      }
    }
  };

  const handleApplyMarkerCandidate = (sceneId: string, explicitAttempt?: VisualStudioAttempt) => {
    const targetScene = scenes.find((s) => s.id === sceneId);
    const candidate = explicitAttempt
      ? {
          url: explicitAttempt.imageUrl,
          model: explicitAttempt.model,
          engineName: explicitAttempt.engineName,
          promptUsed: explicitAttempt.promptUsed,
        }
      : targetScene?.visualMarkerDraft?.candidate;
    if (!targetScene || !candidate?.url) return;

    const cleanedDraft = markAttemptApprovedInDraft(targetScene.visualMarkerDraft, candidate.url);

    handleUpdateScene(
      sceneId,
      {
        generatedImageUrl: candidate.url,
        selectedModel: candidate.model || targetScene.selectedModel,
        engineName: candidate.engineName || "Estúdio AI (Direção Visual)",
        renderStatus: "completed",
        renderError: undefined,
        disableImageStatus: false,
        isPromptModified: false,
        ...(cleanedDraft ? { visualMarkerDraft: cleanedDraft } : {}),
      },
      true,
      { prompt: candidate.promptUsed || targetScene.prompt }
    );
    setNotification("✓ Candidato do Estúdio AI aplicado como imagem ativa da cena!");
  };

  const handleContinueEditingMarkerCandidate = (sceneId: string) => {
    const targetScene = scenes.find((s) => s.id === sceneId);
    const draft = targetScene?.visualMarkerDraft;
    if (!targetScene || !draft?.candidate?.url) return;

    const nextDraft = beginContinueEditingOnCandidate(draft);
    handleUpdateScene(sceneId, { visualMarkerDraft: nextDraft }, true);
    setNotification("✓ Refinando sobre a tentativa (Esc volta à base original mantendo a tentativa recuperável).");
  };

  const handleDismissStudioDraft = (sceneId: string, latestDraft?: VisualMarkerDraft) => {
    const targetScene = scenes.find((s) => s.id === sceneId);
    const sourceDraft = latestDraft || targetScene?.visualMarkerDraft;
    if (!sourceDraft) return;
    const restoredDraft = dismissStudioDraftWithoutApproval(sourceDraft);
    handleUpdateScene(sceneId, { visualMarkerDraft: restoredDraft }, true);
  };

  useEffect(() => () => {
    renderOpControllerRef.current.cancelAll();
    promptOpControllerRef.current.cancelAll();
    cancelAllMarkerOps();
  }, []);

  useEffect(() => {
    if (activePromptIdRef.current) return;

    // Find first scene queued for prompt generation
    const nextToGenerate = scenes.find((s) => s.promptQueueStatus === "queued");
    
    if (!nextToGenerate) {
      // If we are not currently generating a prompt, but we have completed/failed ones,
      // let's transition them to image queue and reset promptQueueStatus
      const completedOrFailed = scenes.filter(s => s.promptQueueStatus === "completed" || s.promptQueueStatus === "failed");
      if (completedOrFailed.length > 0 && !activePromptId && !activePromptIdRef.current) {
        setScenes((prev) =>
          prev.map((s) => {
            if (s.promptQueueStatus === "completed" || s.promptQueueStatus === "failed") {
              const isCompleted = s.promptQueueStatus === "completed";
              const shouldQueueImage = isCompleted && !!s.generateImageAfterPrompt;
              return {
                ...s,
                promptQueueStatus: undefined,
                // Preserve pendingBatchGuidelines on failed prompt runs so retrying honors the original batch directives
                ...(isCompleted ? { pendingBatchGuidelines: undefined } : {}),
                generateImageAfterPrompt: undefined,
                renderStatus: shouldQueueImage ? "queued" : s.renderStatus,
                renderError: shouldQueueImage ? undefined : s.renderError
              };
            }
            return s;
          })
        );
        
        const queuedCount = completedOrFailed.filter(s => s.promptQueueStatus === "completed" && s.generateImageAfterPrompt).length;
        if (queuedCount > 0) {
          setNotification(`Geração de prompts finalizada! Enfileirando ${queuedCount} imagens para renderização.`);
        } else {
          setNotification("Geração de prompts finalizada!");
        }
      }
      return;
    }

    const promptOp = promptOpControllerRef.current.start(nextToGenerate.id);
    activePromptIdRef.current = nextToGenerate.id;
    setActivePromptId(nextToGenerate.id);

    // Update status to "generating"
    handleUpdateScene(nextToGenerate.id, { promptQueueStatus: "generating" });

    const runGeneratePrompt = async () => {
      try {
        let data;
        const promptRouting = resolvePromptModelRouting({
          scenePromptModel: nextToGenerate.promptAiModel,
          useOpenAiForPrompts,
          defaultOpenAiModel: openAiModel,
          defaultGeminiModel: "gemini-3.5-flash",
          hasOpenAiKey: Boolean(openAiKey),
        });
        const requestedModel = promptRouting.model;
        const activeStyle = nextToGenerate.sceneStylePreference && nextToGenerate.sceneStylePreference !== "auto" 
          ? nextToGenerate.sceneStylePreference 
          : stylePreference;
        const resolvedStyleId = activeStyle === "auto" ? detectStylePreference(nextToGenerate.text) : activeStyle;
        const matchedStyle = artisticStyles.find(s => s.id === resolvedStyleId);
        const stylePrompt = matchedStyle ? matchedStyle.prompt : "";
        const effectiveGlobalGuidelines = resolveEffectiveGlobalGuidelines(nextToGenerate);
        const effectiveGuidelines = mergeSceneAndGlobalGuidelines(
          nextToGenerate.generationGuidelines,
          effectiveGlobalGuidelines
        );

        const isOllama = promptRouting.provider === "ollama";

        if (isOllama) {
          // Local browser Ollama fetch!
          const activeOllamaUrl = ollamaUrl.trim().replace(/\/$/, "");
          let resolvedOllamaModel = ollamaModel;
          if (requestedModel.startsWith("ollama:")) {
            resolvedOllamaModel = requestedModel.replace(/^ollama:/, "");
          }
          const systemInstruction = `You are an expert film director and AI storyboard prompt engineer. Your task is to generate:
1. A descriptive cinematic art direction segment in Brazilian Portuguese (PT-BR) under 150 words ("description").
2. A matching high-quality English image prompt for an AI image generator, which MUST end with '16:9 aspect ratio' ("prompt").

Output MUST be valid JSON only, with no other text, markdown formatting or explanations. Matching this schema exactly:
{
  "description": "visual scene description in Brazilian Portuguese",
  "prompt": "detailed image prompt in English ending with 16:9 aspect ratio"
}`;

          const userPromptText = `Narration Segment: "${nextToGenerate.text}"
Style preference/Vibe: ${matchedStyle ? matchedStyle.name : (resolvedStyleId || "auto")}
${stylePrompt ? `Style Guidelines:\n${stylePrompt}` : ""}
Guidelines/Critiques: ${effectiveGuidelines}
Current Description: "${nextToGenerate.description || ""}"
Current Prompt: "${nextToGenerate.prompt || ""}"`;

          const ollamaResponse = await fetch(`${activeOllamaUrl}/api/generate`, {
            method: "POST",
            signal: promptOp.signal,
            headers: {
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: resolvedOllamaModel,
              prompt: `${systemInstruction}\n\n${userPromptText}`,
              stream: false,
              options: {
                temperature: 0.7
              }
            })
          });

          if (!ollamaResponse.ok) {
            throw new Error(`Ollama retornou erro HTTP ${ollamaResponse.status}. Certifique-se de que o Ollama está rodando e configurado com OLLAMA_ORIGINS="*"`);
          }

          const ollamaData = await ollamaResponse.json();
          const responseText = ollamaData.response || "";

          // Attempt robust extraction
          let parsed;
          try {
            parsed = JSON.parse(responseText);
          } catch (e) {
            const match = responseText.match(/\{[\s\S]*\}/);
            if (match) {
              parsed = JSON.parse(match[0]);
            } else {
              throw new Error("Resposta do Ollama não pôde ser parseada como JSON estruturado: " + responseText);
            }
          }

          data = {
            description: parsed.description || parsed.visual_description || parsed.cena || "Cena gerada por Ollama",
            prompt: parsed.prompt || parsed.image_prompt || parsed.english_prompt || "Scenic cinematography 16:9 aspect ratio"
          };
        } else {
          const otherConnectedScenes = nextToGenerate.connectionGroupId
            ? scenes
                .filter((s) => s.connectionGroupId === nextToGenerate.connectionGroupId && s.id !== nextToGenerate.id)
                .map((s) => ({
                  sceneNumber: s.sceneNumber || String(scenes.indexOf(s) + 1).padStart(2, "0"),
                  text: s.text,
                  description: s.description,
                  prompt: s.prompt,
                  generatedImageUrl: s.generatedImageUrl,
                  visualInstructionImage: s.visualInstructionImage,
                }))
            : [];

          const response = await fetch("/api/storyboard/regenerate-scene", {
            method: "POST",
            signal: promptOp.signal,
            headers: {
              "Content-Type": "application/json",
              ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
              ...(promptRouting.provider === "openai" ? {
                "x-use-openai": "true",
                ...(openAiKey ? { "x-openai-key": openAiKey } : {}),
                "x-openai-model": promptRouting.model
              } : {})
            },
            body: JSON.stringify({
              text: nextToGenerate.text,
              stylePreference,
              currentDescription: nextToGenerate.description,
              currentPrompt: nextToGenerate.prompt,
              generationGuidelines: effectiveGuidelines,
              sceneStylePreference: nextToGenerate.sceneStylePreference || "auto",
              promptAiModel: promptRouting.provider === "openai" ? `openai:${promptRouting.model}` : promptRouting.model,
              promptTargetTool: nextToGenerate.promptTargetTool || "Nano Banana",
              customApiKey,
              connectedScenes: otherConnectedScenes,
              stylePrompt
            }),
          });

          data = await safeParseResponse(response, "Fracasso na geração automática do prompt da cena.");
        }

        // Ignore late response if this prompt generation was invalidated (e.g. scene deleted or project switched)
        if (!promptOpControllerRef.current.isCurrent(promptOp.token)) return;

        const shouldQueueImage =
          !!nextToGenerate.generateImageAfterPrompt &&
          !promptOpControllerRef.current.isFollowUpSuppressed(promptOp.token);
        handleUpdateScene(nextToGenerate.id, {
          description: data.description || nextToGenerate.description,
          prompt: data.prompt || nextToGenerate.prompt,
          promptQueueStatus: undefined,
          promptError: undefined,
          pendingBatchGuidelines: undefined,
          applyDirectivesOnRender: undefined,
          batchStyleOverrideApplied: undefined,
          generateImageAfterPrompt: undefined,
          renderStatus: shouldQueueImage ? "queued" : nextToGenerate.renderStatus,
          renderError: shouldQueueImage ? undefined : nextToGenerate.renderError,
          promptAiModelUsed: isOllama ? requestedModel : data.promptAiModelUsed,
          isPromptModified: true, // Mark it so that "Gerar todos" transitions properly
        }, true);

        if (shouldQueueImage) {
          setNotification("✓ Prompt gerado com sucesso! Enfileirando imagem para criação.");
        } else {
          setNotification("✓ Prompt gerado com sucesso!");
        }
      } catch (err: any) {
        if (!promptOpControllerRef.current.isCurrent(promptOp.token) || err?.name === "AbortError") {
          return;
        }
        console.error(`Prompt queue generator fail for ${nextToGenerate.id}:`, err);
        const errMsg = err.message || String(err);
        handleUpdateScene(nextToGenerate.id, {
          promptQueueStatus: "failed",
          promptError: errMsg,
          generateImageAfterPrompt: undefined
        });
        const sceneIndex = scenes.findIndex((s) => s.id === nextToGenerate.id);
        setError(`Erro ao gerar prompt da cena #${sceneIndex !== -1 ? sceneIndex + 1 : "?"}: ${errMsg}`);
      } finally {
        if (promptOpControllerRef.current.release(promptOp.token)) {
          activePromptIdRef.current = null;
          setActivePromptId(null);
        }
      }
    };

    runGeneratePrompt();
  }, [scenes, customApiKey, stylePreference, artisticStyles, openAiKey, openAiModel, useOpenAiForPrompts, activePromptId]);

  // Cancel a pending (queued) prompt generation; if already generating at the AI provider, let it finish so work isn't wasted (suppressing follow-up image chaining)
  const handleCancelPromptQueue = (sceneId: string) => {
    const isInFlight =
      promptOpControllerRef.current.getActiveSceneId() === sceneId ||
      activePromptIdRef.current === sceneId ||
      activePromptId === sceneId;

    if (isInFlight) {
      promptOpControllerRef.current.suppressFollowUp(sceneId);
      setScenes((prev) =>
        prev.map((s) =>
          s.id === sceneId ? { ...s, generateImageAfterPrompt: undefined } : s
        )
      );
      setNotification("ℹ O prompt desta cena já está sendo gerado e será concluído (sem iniciar imagem em seguida).");
      return;
    }

    setScenes((prev) =>
      prev.map((s) => {
        if (s.id === sceneId && s.promptQueueStatus === "queued") {
          return {
            ...s,
            promptQueueStatus: undefined,
            pendingBatchGuidelines: undefined,
            generateImageAfterPrompt: undefined
          };
        }
        return s;
      })
    );
    setNotification("✓ Cena removida da fila de prompts.");
  };

  useEffect(() => {
    // If we're already rendering something according to our ref, do not start another one!
    if (activeRenderIdRef.current) return;

    // Find first scene queued
    const nextToRender = scenes.find((s) => s.renderStatus === "queued");
    if (!nextToRender) return;

    // Set as active in controller, ref and state immediately
    const renderOp = renderOpControllerRef.current.start(nextToRender.id);
    activeRenderIdRef.current = nextToRender.id;
    setActiveRenderId(nextToRender.id);

    // Update status to "rendering"
    handleUpdateScene(nextToRender.id, { renderStatus: "rendering", renderError: undefined });

    const runRender = async () => {
      try {
        let effectiveImagePrompt = nextToRender.prompt;
        if (nextToRender.applyDirectivesOnRender) {
          const activeStyle =
            nextToRender.sceneStylePreference && nextToRender.sceneStylePreference !== "auto"
              ? nextToRender.sceneStylePreference
              : stylePreference;
          const resolvedStyleId =
            activeStyle === "auto" ? detectStylePreference(nextToRender.text) : activeStyle;
          const matchedStyle = artisticStyles.find((st) => st.id === resolvedStyleId);
          const effectiveGlobal = resolveEffectiveGlobalGuidelines(nextToRender);
          const includeStyleDirective = Boolean(
            nextToRender.batchStyleOverrideApplied ||
              (nextToRender.sceneStylePreference && nextToRender.sceneStylePreference !== "auto")
          );
          effectiveImagePrompt = buildBatchImageRenderPrompt({
            basePrompt: nextToRender.prompt,
            sceneText: nextToRender.text,
            styleId: resolvedStyleId,
            styleName: matchedStyle?.name,
            stylePrompt: matchedStyle?.prompt,
            sceneGuidelines: nextToRender.generationGuidelines,
            globalGuidelines: effectiveGlobal,
            includeStyleDirective,
          });
        }

        const response = await fetch("/api/storyboard/generate-image", {
          method: "POST",
          signal: renderOp.signal,
          headers: {
            "Content-Type": "application/json",
            ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
            ...(openAiKey ? {
              "x-openai-key": openAiKey,
              "x-openai-dalle-model": (nextToRender.selectedModel === "gpt-image-2" || nextToRender.selectedModel === "dall-e-3") ? nextToRender.selectedModel : (openAiDalleModel || "gpt-image-2")
            } : {})
          },
          body: JSON.stringify({
            prompt: effectiveImagePrompt,
            model: nextToRender.selectedModel || "nano_banana",
            visualInstructionImage: nextToRender.visualInstructionImage,
            customApiKey
          })
        });

        const text = await response.text();
        let data: any;
        try {
          data = JSON.parse(text);
        } catch (err) {
          if (!response.ok) {
            let htmlTitle = "";
            if (text.includes("<title>")) {
              const match = text.match(/<title>([\s\S]*?)<\/title>/i);
              if (match && match[1]) htmlTitle = `: ${match[1].trim()}`;
            }
            throw new Error(`Erro de rede (Status: ${response.status}${htmlTitle})`);
          }
          throw new Error("Resposta de renderização inválida.");
        }

        if (!response.ok) {
          throw new Error(data.error || "Erro de processamento.");
        }

        // Ignore late response if this render was cancelled or superseded before finishing
        if (!renderOpControllerRef.current.isCurrent(renderOp.token)) return;

        // Salva a imagem fisicamente no diretório do projeto no servidor em segundo plano
        const base64ImageUrl = data.imageUrl;
        let serverDiskUrl = "";
        try {
          const imgSaveRes = await fetch("/api/storyboard/projects/save-image", {
            method: "POST",
            signal: renderOp.signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              folder: persistence.currentLocation()?.id || projectFolder,
              sceneId: nextToRender.id,
              sceneNumber: nextToRender.sceneNumber || "",
              imageUrl: base64ImageUrl
            })
          });
          if (!renderOpControllerRef.current.isCurrent(renderOp.token)) return;
          if (imgSaveRes.ok) {
            const imgSaveData = await imgSaveRes.json();
            if (imgSaveData.success && imgSaveData.url) {
              serverDiskUrl = imgSaveData.url;
            }
          }
        } catch (imgErr) {
          if (!renderOpControllerRef.current.isCurrent(renderOp.token)) return;
          console.warn("Erro ao salvar imagem fisicamente:", imgErr);
        }

        // Final staleness guard before committing image & version metadata to scene state
        if (!renderOpControllerRef.current.isCurrent(renderOp.token)) return;

        handleUpdateScene(nextToRender.id, {
          generatedImageUrl: serverDiskUrl || base64ImageUrl,
          selectedModel: nextToRender.selectedModel || "nano_banana",
          engineName: data.metadata?.engineName || "Nano Banana",
          renderTimeSeconds: data.metadata?.renderTimeSeconds,
          renderStatus: "completed",
          renderError: !data.isAiGenerated ? (data.generationError || "Rascunho de Diretriz Visual") : undefined,
          applyDirectivesOnRender: undefined,
          batchStyleOverrideApplied: undefined,
          pendingBatchGuidelines: undefined,
          isPromptModified: false
        }, true, { prompt: effectiveImagePrompt });
      } catch (err: any) {
        if (!renderOpControllerRef.current.isCurrent(renderOp.token) || err?.name === "AbortError") {
          return;
        }
        console.error(`Render fail for ${nextToRender.id}:`, err);
        // Preserve batch render directives (applyDirectivesOnRender, batchStyleOverrideApplied, pendingBatchGuidelines)
        // so directly re-queuing the failed scene faithfully replays the original style & instructions.
        handleUpdateScene(nextToRender.id, {
          renderStatus: "failed",
          renderError: err.message || "Erro de conexão ao servidor."
        });
      } finally {
        if (renderOpControllerRef.current.release(renderOp.token)) {
          activeRenderIdRef.current = null;
          setActiveRenderId(null);
        }
      }
    };

    runRender();
  }, [scenes, customApiKey, openAiKey, openAiDalleModel, projectFolder, stylePreference, artisticStyles, activeRenderId]);

  // Self-healing effect for orphaned queue states ("generating" or "rendering" but no active process lock)
  useEffect(() => {
    const orphanedGenerating = scenes.filter(s => s.promptQueueStatus === "generating" && s.id !== activePromptIdRef.current);
    const orphanedRendering = scenes.filter(s => s.renderStatus === "rendering" && s.id !== activeRenderIdRef.current);

    if (orphanedGenerating.length > 0 || orphanedRendering.length > 0) {
      setScenes((prev) =>
        prev.map((s) => {
          let updated = { ...s };
          if (s.promptQueueStatus === "generating" && s.id !== activePromptIdRef.current) {
            // Reset to queued so the active queue can pick it up and process it properly
            updated.promptQueueStatus = "queued";
          }
          if (s.renderStatus === "rendering" && s.id !== activeRenderIdRef.current) {
            // Reset to queued so the active queue can pick it up and process it properly
            updated.renderStatus = "queued";
          }
          return updated;
        })
      );
    }
  }, [scenes, activePromptId, activeRenderId]);

  // Cancel a pending (queued) image render; if already rendering at the AI provider, let the in-flight image finish so it isn't lost
  const handleCancelRender = (sceneId: string) => {
    const isInFlight =
      renderOpControllerRef.current.getActiveSceneId() === sceneId ||
      activeRenderIdRef.current === sceneId ||
      activeRenderId === sceneId;

    if (isInFlight) {
      setNotification("ℹ A imagem desta cena já está sendo gerada e será concluída para não ser perdida.");
      return;
    }

    setScenes((prev) =>
      prev.map((s) => {
        if (s.id === sceneId && s.renderStatus === "queued") {
          return {
            ...s,
            renderStatus: "idle",
            renderError: undefined,
            applyDirectivesOnRender: undefined,
            batchStyleOverrideApplied: undefined,
            pendingBatchGuidelines: undefined
          };
        }
        return s;
      })
    );

    setNotification("✓ Cena removida da fila de renderização.");
  };

  // Cancel all pending queued items (prompts and images) while letting any already in-flight operation finish and update its card
  const handleCancelPendingQueue = () => {
    const hasInFlightPrompt = Boolean(promptOpControllerRef.current.getActiveSceneId() || activePromptIdRef.current);
    const hasInFlightRender = Boolean(renderOpControllerRef.current.getActiveSceneId() || activeRenderIdRef.current);

    if (hasInFlightPrompt) {
      promptOpControllerRef.current.suppressFollowUp();
    }

    setScenes((prev) =>
      prev.map((s) => {
        const next = { ...s };
        if (s.renderStatus === "queued") {
          next.renderStatus = "idle";
          next.renderError = undefined;
          next.applyDirectivesOnRender = undefined;
          next.batchStyleOverrideApplied = undefined;
          next.pendingBatchGuidelines = undefined;
        }
        if (s.promptQueueStatus === "queued") {
          next.promptQueueStatus = undefined;
          next.pendingBatchGuidelines = undefined;
          next.generateImageAfterPrompt = undefined;
        } else if (s.promptQueueStatus === "generating" || s.promptQueueStatus === "completed") {
          // Keep the in-flight prompt running, but prevent it from chaining into a new image render
          next.generateImageAfterPrompt = undefined;
        }
        return next;
      })
    );

    if (hasInFlightPrompt || hasInFlightRender) {
      setNotification("✓ Fila cancelada! A operação já em andamento será concluída para não perder o resultado.");
    } else {
      setShowQueuePanel(false);
      setNotification("✓ Toda a fila de geração foi cancelada e limpa.");
    }
  };

  // Add all scenes without images to the render queue with optional explicit image model selection
  const handleQueueAllPendingImages = (selectedModel?: string) => {
    const hasBatchStyleOverride = batchSelectedStyle !== "keep";
    const trimmedGlobal = batchGeneralInstructions.trim();
    let pendingCount = 0;
    const newScenes = scenes.map((s) => {
      const needsImage = !s.generatedImageUrl || s.disableImageStatus || batchForceGenerateImages;
      if (needsImage) {
        pendingCount++;
        return { 
          ...s, 
          renderStatus: "queued", 
          renderError: undefined,
          applyDirectivesOnRender: true,
          batchStyleOverrideApplied: hasBatchStyleOverride || undefined,
          pendingBatchGuidelines: trimmedGlobal ? trimmedGlobal : undefined,
          ...(hasBatchStyleOverride ? { sceneStylePreference: batchSelectedStyle as StylePreference } : {}),
          ...(selectedModel ? { selectedModel: selectedModel, promptTargetTool: batchSelectedPromptTargetTool } : {})
        } as StoryboardScene;
      }
      return s;
    });

    if (pendingCount === 0) {
      setNotification("Todas as cenas já possuem imagens geradas.");
      return;
    }
    
    pushToHistory();
    setScenes(newScenes);
    setNotification(`${pendingCount} cenas foram adicionadas à fila de renderização (aplicando estilo e instruções ativas)!`);
    setShowQueuePanel(true);
  };

  // Generate prompts for empty scenes AND auto-queue images once prompts complete
  const handleGenerateAllEmptyPromptsAndImages = (promptModel?: string, imageModel?: string) => {
    const hasBatchStyleOverride = batchSelectedStyle !== "keep";
    const trimmedGlobal = batchGeneralInstructions.trim();
    let promptCount = 0;
    let imageOnlyCount = 0;

    pushToHistory();
    setScenes((prev) =>
      prev.map((s) => {
        const needsPrompt = shouldQueueScenePrompt(s, {
          forceGeneratePrompts: batchForceGeneratePrompts,
          hasBatchStyleOverride,
          hasGlobalGuidelines: Boolean(trimmedGlobal),
          promptsOnlyMode: false,
        });
        const needsImage = !s.generatedImageUrl || s.disableImageStatus || batchForceGenerateImages;

        if (needsPrompt) {
          promptCount++;
          return {
            ...s,
            promptQueueStatus: "queued",
            generateImageAfterPrompt: needsImage, // Will queue image after prompt is done
            // Preserve per-cell s.generationGuidelines intact; merge global instructions non-destructively during generation
            pendingBatchGuidelines: trimmedGlobal || undefined,
            ...(hasBatchStyleOverride ? { sceneStylePreference: batchSelectedStyle as StylePreference } : {}),
            ...(promptModel ? { promptAiModel: promptModel } : {}),
            ...(imageModel ? { selectedModel: imageModel, promptTargetTool: batchSelectedPromptTargetTool } : {})
          };
        } else if (needsImage) {
          imageOnlyCount++;
          return {
            ...s,
            renderStatus: "queued",
            renderError: undefined,
            applyDirectivesOnRender: true,
            batchStyleOverrideApplied: hasBatchStyleOverride || undefined,
            pendingBatchGuidelines: trimmedGlobal ? trimmedGlobal : undefined,
            ...(hasBatchStyleOverride ? { sceneStylePreference: batchSelectedStyle as StylePreference } : {}),
            ...(imageModel ? { selectedModel: imageModel, promptTargetTool: batchSelectedPromptTargetTool } : {})
          };
        }
        return s;
      })
    );
    setNotification(`✓ Lote enfileirado: ${promptCount} prompt(s) + imagens e ${imageOnlyCount} imagem(ns) direta(s) (instruções de cada célula preservadas)!`);
    setShowQueuePanel(true);
  };

  // Generate prompts ONLY for empty/placeholder scenes (without generating images)
  const handleGenerateAllEmptyPromptsOnly = (promptModel?: string) => {
    const hasBatchStyleOverride = batchSelectedStyle !== "keep";
    const trimmedGlobal = batchGeneralInstructions.trim();
    pushToHistory();
    let count = 0;
    setScenes((prev) =>
      prev.map((s) => {
        const needsPrompt = shouldQueueScenePrompt(s, {
          forceGeneratePrompts: batchForceGeneratePrompts,
          hasBatchStyleOverride,
          hasGlobalGuidelines: Boolean(trimmedGlobal),
          promptsOnlyMode: true,
        });

        if (needsPrompt) {
          count++;
          return {
            ...s,
            promptQueueStatus: "queued",
            generateImageAfterPrompt: false,
            // Preserve per-cell s.generationGuidelines intact; merge global instructions non-destructively during generation
            pendingBatchGuidelines: trimmedGlobal || undefined,
            ...(hasBatchStyleOverride ? { sceneStylePreference: batchSelectedStyle as StylePreference } : {}),
            promptTargetTool: batchSelectedPromptTargetTool,
            ...(promptModel ? { promptAiModel: promptModel } : {})
          };
        }
        return s;
      })
    );
    setNotification(`✓ Direção de Arte (Prompts) enfileirada para ${count} cena(s) (instruções de cada célula preservadas)!`);
    setShowQueuePanel(true);
  };

  // Apply selected style, prompt and image models as defaults to ALL scenes in the project
  const handleApplyBatchModelsToAllScenes = () => {
    if (!scenes || scenes.length === 0) return;
    const promptName = batchSelectedPromptModel.includes("gpt") || batchSelectedPromptModel.includes("openai")
      ? `OpenAI (${batchSelectedPromptModel.replace(/^openai:/i, "")})`
      : batchSelectedPromptModel.startsWith("ollama:")
      ? `Ollama (${batchSelectedPromptModel.replace(/^ollama:/i, "")})`
      : `Google (${batchSelectedPromptModel})`;
    const imageName = batchSelectedImageModel === "gpt-image-2"
      ? "OpenAI GPT-Image 2"
      : batchSelectedImageModel === "imagen-3.0-generate-002"
      ? "Google Imagen 3"
      : batchSelectedImageModel === "imagen-3.0-fast-generate-001"
      ? "Google Fast Imagen 3"
      : batchSelectedImageModel;
    const styleName = batchSelectedStyle === "keep"
      ? "Manter individual de cada cartela"
      : batchSelectedStyle === "auto"
      ? "Auto (Detectar do Projeto)"
      : (artisticStyles.find(st => st.id === batchSelectedStyle)?.name || batchSelectedStyle);

    const trimmedGlobal = batchGeneralInstructions.trim();
    const confirmApply = window.confirm(
      `Tem certeza que deseja aplicar estas configurações como padrão para TODAS as ${scenes.length} cartelas do projeto?\n\n• Estilo de Imagem: ${styleName}\n• Modelo de Prompt: ${promptName}\n• Modelo de Imagem: ${imageName}\n• Ferramenta de Destino: ${batchSelectedPromptTargetTool}\n• Instruções Globais: ${trimmedGlobal ? "Guardadas em campo separado (instruções individuais intactas e com prioridade máxima)" : "Limpar instrução global (mantém instruções individuais de cada cartela)"}`
    );
    if (!confirmApply) return;

    pushToHistory();
    if (batchSelectedStyle !== "keep") {
      setStylePreference(batchSelectedStyle as StylePreference);
    }
    setScenes((prev) =>
      prev.map((s) => ({
        ...s,
        promptAiModel: batchSelectedPromptModel,
        selectedModel: batchSelectedImageModel,
        promptTargetTool: batchSelectedPromptTargetTool,
        ...(batchSelectedStyle !== "keep" ? { sceneStylePreference: batchSelectedStyle as StylePreference } : {}),
        globalGenerationGuidelines: trimmedGlobal || undefined
      }))
    );
    setNotification(`✓ Padrão aplicado a todas as ${scenes.length} cartelas (instruções individuais e globais mantidas separadas)!`);
  };

  // Add all modified scenes or scenes needing rerun to the render queue
  const handleQueueAllModifiedImages = () => {
    pushToHistory();

    // Check for ungenerated prompts (typically after a scene split or empty manual transition frames)
    const ungeneratedScenes = scenes.filter(s => 
      !s.prompt || 
      s.prompt.trim() === "" || 
      s.prompt.includes("Aguardando") || 
      s.description.includes("Aguardando")
    );

    if (ungeneratedScenes.length > 0) {
      setScenes((prev) =>
        prev.map((s) => {
          const isUngenerated = !s.prompt || 
            s.prompt.trim() === "" || 
            s.prompt.includes("Aguardando") || 
            s.description.includes("Aguardando");
          if (isUngenerated) {
            return { ...s, promptQueueStatus: "queued" };
          }
          return s;
        })
      );
      setNotification(`${ungeneratedScenes.length} prompts aguardando geração foram adicionados à fila!`);
      setShowQueuePanel(true);
      return;
    }

    const modifiedCount = scenes.filter(s => s.isPromptModified).length;
    if (modifiedCount === 0) {
      // Fallback: if none are marked modified but user clicked, ask to render everything or do all
      setScenes((prev) =>
        prev.map((s) => ({ ...s, renderStatus: "queued", renderError: undefined }))
      );
      setNotification(`Todos os ${scenes.length} quadros foram adicionados à fila para regeração total!`);
      setShowQueuePanel(true);
      return;
    }
    setScenes((prev) =>
      prev.map((s) => {
        if (s.isPromptModified) {
          return { ...s, renderStatus: "queued", renderError: undefined };
        }
        return s;
      })
    );
    setNotification(`${modifiedCount} cenas modificadas foram adicionadas à fila de renderização de imagem!`);
    setShowQueuePanel(true);
  };

  const getNextSceneNumber = (currentNum: string): string => {
    if (!currentNum) return "1";
    const match = currentNum.match(/^(.*?)(\d+)$/);
    if (match) {
      const prefix = match[1];
      const num = parseInt(match[2], 10);
      return `${prefix}${num + 1}`;
    }
    return currentNum + "-next";
  };

  // Split scene at index into two rows with the provided split text (atomically preserving any unsaved draft edits in 1 Undo)
  const handleSplitScene = (index: number, part1: string, part2: string, draftEdits?: SplitDraftEdits) => {
    pushToHistory();
    const originalScene = scenes[index];
    const effectiveDraft = resolveSplitDraftFields(originalScene, draftEdits);
    const parentNum = originalScene.sceneNumber || String(index + 1);
    const isLastScene = index === scenes.length - 1;

    let scene1Num = "";
    let scene2Num = "";

    const naturalNext = getNextSceneNumber(parentNum);
    const subsequentScene = !isLastScene ? scenes[index + 1] : null;
    const hasConflict = subsequentScene && subsequentScene.sceneNumber === naturalNext;

    if (hasConflict) {
      scene1Num = `${parentNum}-1`;
      scene2Num = `${parentNum}-2`;
    } else {
      scene1Num = parentNum;
      scene2Num = naturalNext;
    }

    // Timecode split calculation
    const totalDuration = originalScene.duration || 3;
    const totalTextLength = (part1.length + part2.length) || 1;
    const ratio1 = Math.max(0.2, Math.min(0.8, part1.length / totalTextLength));
    
    let splitTime = originalScene.startTime !== undefined
      ? Number((originalScene.startTime + totalDuration * ratio1).toFixed(2))
      : undefined;

    if (originalScene.timedWords && originalScene.timedWords.length > 0) {
      const part1Words = part1.trim().split(/\s+/).filter(Boolean);
      if (part1Words.length > 0 && part1Words.length < originalScene.timedWords.length) {
        const firstWordOfPart2 = originalScene.timedWords[part1Words.length];
        if (firstWordOfPart2) {
          splitTime = Number(firstWordOfPart2.start.toFixed(2));
        } else {
          const lastWordOfPart1 = originalScene.timedWords[part1Words.length - 1];
          if (lastWordOfPart1) {
            splitTime = Number(lastWordOfPart1.end.toFixed(2));
          }
        }
      }
    }

    // Apply a 0.2s padding so the new IN point is slightly earlier, making playback start smoothly before the first word
    if (splitTime !== undefined) {
      splitTime = Math.max((originalScene.startTime || 0), splitTime - 0.2);
      splitTime = Number(splitTime.toFixed(2));
    }

    const startWIdx = originalScene.wordStartIndex;
    const endWIdx = originalScene.wordEndIndex;
    let splitWIdx: number | undefined = undefined;

    if (startWIdx !== undefined && endWIdx !== undefined && endWIdx >= startWIdx) {
      const totalWords = endWIdx - startWIdx + 1;
      const part1WordCount = Math.max(1, Math.min(totalWords - 1, Math.round(totalWords * ratio1)));
      splitWIdx = startWIdx + part1WordCount - 1;
    }
    
    const newScene1: StoryboardScene = {
      id: `scene-split-${Date.now()}-1`,
      text: part1,
      description: effectiveDraft.description ? `(Parte 1) ${effectiveDraft.description}` : "Diretrizes visuais para a primeira parte do split.",
      prompt: effectiveDraft.prompt || "",
      sceneNumber: scene1Num,
      generationGuidelines: originalScene.generationGuidelines || "",
      globalGenerationGuidelines: originalScene.globalGenerationGuidelines,
      sceneStylePreference: originalScene.sceneStylePreference || "auto",
      promptAiModel: originalScene.promptAiModel || "gemini-3.5-flash",
      promptTargetTool: originalScene.promptTargetTool || "Nano Banana",
      generatedImageUrl: originalScene.generatedImageUrl,
      imageVersions: originalScene.imageVersions || [],
      renderStatus: originalScene.renderStatus || "idle",
      renderError: originalScene.renderError,
      selectedModel: originalScene.selectedModel,
      engineName: originalScene.engineName,
      renderTimeSeconds: originalScene.renderTimeSeconds,
      isPromptModified: false,
      chatHistory: originalScene.chatHistory || [],
      startTime: originalScene.startTime,
      endTime: splitTime,
      duration: (originalScene.startTime !== undefined && splitTime !== undefined)
        ? Math.max(0.5, Number((splitTime - originalScene.startTime).toFixed(2)))
        : undefined,
      wordStartIndex: startWIdx,
      wordEndIndex: splitWIdx ?? endWIdx,
      timedWords: originalScene.timedWords ? originalScene.timedWords.slice(0, Math.ceil(originalScene.timedWords.length * ratio1)) : undefined
    };

    const newScene2: StoryboardScene = {
      id: `scene-split-${Date.now()}-2`,
      text: part2,
      description: effectiveDraft.description ? `(Parte 2) ${effectiveDraft.description}` : "Diretrizes visuais para a segunda parte do split.",
      prompt: effectiveDraft.prompt || "Aguardando novo prompt de imagem para a cena dividida...",
      sceneNumber: scene2Num,
      generationGuidelines: originalScene.generationGuidelines || "",
      globalGenerationGuidelines: originalScene.globalGenerationGuidelines,
      sceneStylePreference: originalScene.sceneStylePreference || "auto",
      promptAiModel: originalScene.promptAiModel || "gemini-3.5-flash",
      promptTargetTool: originalScene.promptTargetTool || "Nano Banana",
      selectedModel: originalScene.selectedModel,
      generatedImageUrl: undefined,
      isPromptModified: false,
      startTime: splitTime,
      endTime: originalScene.endTime,
      duration: (splitTime !== undefined && originalScene.endTime !== undefined)
        ? Math.max(0.5, Number((originalScene.endTime - splitTime).toFixed(2)))
        : undefined,
      wordStartIndex: splitWIdx !== undefined ? splitWIdx + 1 : startWIdx,
      wordEndIndex: endWIdx,
      timedWords: originalScene.timedWords ? originalScene.timedWords.slice(Math.ceil(originalScene.timedWords.length * ratio1)) : undefined
    };

    const updated = [...scenes];
    updated.splice(index, 1, newScene1, newScene2);
    setScenes(updated);
    setFocusedSceneId(newScene2.id); // Preserve focus to newly split block
    setTimeout(() => triggerAutosave(updated), 0);
    setNotification(`Cena dividida com êxito em dois quadros (${scene1Num} e ${scene2Num}).`);
  };

  // Merge scene at index with the scene right below it (index + 1), atomically incorporating draft edits in 1 Undo
  const handleMergeScene = (index: number, draftEdits?: MergeDraftEdits) => {
    if (index < 0 || index >= scenes.length - 1) return;
    pushToHistory();
    const current = scenes[index];
    const next = scenes[index + 1];

    const { mergedText, mergedDescription, mergedPrompt } = resolveMergeDraftFields(current, next, draftEdits);

    const num1 = current.sceneNumber || String(index + 1);
    const num2 = next.sceneNumber || String(index + 2);

    const start = current.startTime !== undefined ? Math.max(0, current.startTime - 0.2) : undefined;
    const end = next.endTime ?? (next.startTime !== undefined ? next.startTime + (next.duration || 3) : undefined);
    const duration = (start !== undefined && end !== undefined) ? Math.max(0.5, Number((end - start).toFixed(2))) : undefined;

    // Combine image versions from both current and next scene
    const currentVersions = current.imageVersions && current.imageVersions.length > 0
      ? current.imageVersions
      : (current.generatedImageUrl ? [{
          id: `v-curr-${Date.now()}`,
          url: current.generatedImageUrl,
          timestamp: new Date().toLocaleTimeString(),
          prompt: current.prompt,
          description: current.description,
          engineName: current.engineName,
          renderTimeSeconds: current.renderTimeSeconds
        }] : []);

    const nextVersions = next.imageVersions && next.imageVersions.length > 0
      ? next.imageVersions
      : (next.generatedImageUrl ? [{
          id: `v-next-${Date.now()}`,
          url: next.generatedImageUrl,
          timestamp: new Date().toLocaleTimeString(),
          prompt: next.prompt,
          description: next.description,
          engineName: next.engineName,
          renderTimeSeconds: next.renderTimeSeconds
        }] : []);

    const combinedVersions: ImageVersion[] = [];
    const urlSet = new Set<string>();

    [...currentVersions, ...nextVersions].forEach((v) => {
      if (v && v.url && !urlSet.has(v.url)) {
        urlSet.add(v.url);
        combinedVersions.push(v);
      }
    });

    const letterMap = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
    const finalVersions = combinedVersions.map((v, vIdx) => ({
      ...v,
      letter: letterMap[vIdx] || String.fromCharCode(65 + (vIdx % 26))
    }));

    const activeImageUrl = current.generatedImageUrl || next.generatedImageUrl;

    const mergedScene: StoryboardScene = {
      id: `scene-merge-${Date.now()}`,
      text: mergedText,
      description: mergedDescription,
      prompt: mergedPrompt,
      sceneNumber: num1,
      generationGuidelines: current.generationGuidelines || next.generationGuidelines || "",
      globalGenerationGuidelines: current.globalGenerationGuidelines || next.globalGenerationGuidelines,
      sceneStylePreference: current.sceneStylePreference || next.sceneStylePreference || "auto",
      promptAiModel: current.promptAiModel || next.promptAiModel || "gemini-3.5-flash",
      promptTargetTool: current.promptTargetTool || next.promptTargetTool || "Nano Banana",
      generatedImageUrl: activeImageUrl,
      imageVersions: finalVersions,
      renderStatus: current.renderStatus || next.renderStatus || "idle",
      renderError: current.renderError || next.renderError,
      selectedModel: current.selectedModel || next.selectedModel,
      engineName: current.engineName || next.engineName,
      renderTimeSeconds: current.renderTimeSeconds || next.renderTimeSeconds,
      isPromptModified: false,
      startTime: start,
      endTime: end,
      duration: duration,
      wordStartIndex: current.wordStartIndex ?? next.wordStartIndex,
      wordEndIndex: next.wordEndIndex ?? current.wordEndIndex,
      timedWords: [
        ...(current.timedWords || []),
        ...(next.timedWords || [])
      ]
    };

    const updated = [...scenes];
    updated.splice(index, 2, mergedScene);
    setScenes(updated);
    setFocusedSceneId(mergedScene.id); // Preserve focus to newly merged block
    setTimeout(() => triggerAutosave(updated), 0);
    setNotification(`Cenas #${num1} e #${num2} fundidas em um único quadro.`);
  };

  // Delete scene
  const handleDeleteScene = (index: number) => {
    const deletedScene = scenes[index];
    if (deletedScene) {
      if (renderOpControllerRef.current.cancel(deletedScene.id) || activeRenderIdRef.current === deletedScene.id) {
        activeRenderIdRef.current = null;
        setActiveRenderId(null);
      }
      if (promptOpControllerRef.current.cancel(deletedScene.id) || activePromptIdRef.current === deletedScene.id) {
        activePromptIdRef.current = null;
        setActivePromptId(null);
      }
      cancelMarkerOpForScene(deletedScene.id);
    }
    pushToHistory();
    const updated = scenes.filter((_, idx) => idx !== index);
    setScenes(updated);
    const adjacentScene = updated[Math.min(index, updated.length - 1)];
    if (adjacentScene) {
      setFocusedSceneId(adjacentScene.id); // Preserve focus to adjacent block
    } else {
      setFocusedSceneId(null);
    }
    setTimeout(() => triggerAutosave(updated), 0);
    setNotification("Segmento de cena excluído do rascunho de gravação.");
  };

  // Move scene upward
  const handleMoveUp = (index: number) => {
    if (index === 0) return;
    pushToHistory();
    const updated = [...scenes];
    const temp = updated[index];
    updated[index] = updated[index - 1];
    updated[index - 1] = temp;
    setScenes(updated);
    setTimeout(() => triggerAutosave(updated), 0);
  };

  // Move scene downward
  const handleMoveDown = (index: number) => {
    if (index === scenes.length - 1) return;
    pushToHistory();
    const updated = [...scenes];
    const temp = updated[index];
    updated[index] = updated[index + 1];
    updated[index + 1] = temp;
    setScenes(updated);
    setTimeout(() => triggerAutosave(updated), 0);
  };

  // Add a blank new scene manually at the bottom
  const handleAddBlankScene = () => {
    pushToHistory();
    const lastScene = scenes.length > 0 ? scenes[scenes.length - 1] : undefined;
    const newScene: StoryboardScene = {
      id: `scene-manual-${Date.now()}`,
      text: "",
      description: "",
      prompt: "",
      sceneNumber: String(scenes.length + 1),
      promptAiModel: lastScene?.promptAiModel || "gemini-3.5-flash",
      selectedModel: lastScene?.selectedModel || "fal-ai/nano-banana",
      promptTargetTool: lastScene?.promptTargetTool || "Nano Banana",
    };
    const updated = [...scenes, newScene];
    setScenes(updated);
    setFocusedSceneId(newScene.id); // Focus new scene
    setTimeout(() => triggerAutosave(updated), 0);
    setNotification("Quadro de cena adicional inserido temporariamente.");
  };

  // Export fully designed storyboard sequence to a pristine human-readable CSV formatted file
  const handleExportToCSV = () => {
    if (scenes.length === 0) return;

    const headers = ["Sequencia", "Narracao", "Direcao de Arte (Visual)", "Prompt de Imagem (English)", "Aspecto"];
    
    const rows = scenes.map((s, idx) => {
      // Escape inner quotes inside cells for perfect CSV compliance
      const cleanText = s.text.replace(/"/g, '""');
      const cleanDesc = s.description.replace(/"/g, '""');
      const cleanPrompt = s.prompt.replace(/"/g, '""');
      return [
        `Cena ${idx + 1}`,
        `"${cleanText}"`,
        `"${cleanDesc}"`,
        `"${cleanPrompt}"`,
        "16:9"
      ];
    });

    // Construct perfect CSV payload with UTF-8 byte order mark to display Portuguese characters flawlessly in Excel
    const csvContent = "\uFEFF" + [headers.join(","), ...rows.map(e => e.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "storyboard-ethos-meditativo.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setNotification("CSV de filmagem exportado com sucesso!");
  };

  // Export only the prompts to a single plain text file, one prompt per line, consecutive
  const handleExportToTXT = () => {
    if (scenes.length === 0) return;

    const list = scenes
      .map((s) => s.prompt.trim())
      .filter(Boolean);

    if (list.length === 0) {
      setNotification("Nenhum prompt disponível para exportar no momento.");
      return;
    }

    const txtContent = list.join("\n");
    const blob = new Blob([txtContent], { type: "text/plain;charset=utf-8;" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "storyboard_prompts.txt");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setNotification("Arquivo de texto dos prompts exportado com sucesso!");
  };

  const handleBrowseFolder = async () => {
    try {
      const res = await fetch("/api/storyboard/browse-folder", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.folderName) {
          setProjectFolder(data.folderName);
          setNotification(`✓ Pasta do projeto alterada no Explorer: ${data.folderName}`);
        }
      }
    } catch (err) {
      console.warn("Failed to open Explorer folder browser:", err);
    }
  };

  const compressAudioFile = async (file: File): Promise<File> => {
    // Large audio optimization is handled safely server-side to prevent browser Out-of-Memory crashes
    return file;
  };

  // Handle project creation with audio narration
  const handleGenerateStoryboardWithAudio = async (params: {
    text: string;
    style: StylePreference;
    referenceImage?: string;
    selectedEngine?: string;
    transcriptionEngine?: "gemini" | "openai";
    audioFile?: File | null;
    audioBase64?: string;
    audioMimeType?: string;
    audioFileName?: string;
    audioPath?: string;
    explicitProjectName?: string;
    openAiAudioModel?: string;
    openAiTextModel?: string;
  }) => {
    const { text, style, referenceImage, selectedEngine, transcriptionEngine, audioFile, audioBase64, audioMimeType, audioPath, explicitProjectName } = params;
    const effectiveAudioModel = params.openAiAudioModel || openAiAudioModel || "whisper-1";
    if (params.openAiAudioModel && params.openAiAudioModel !== openAiAudioModel) {
      setOpenAiAudioModel(params.openAiAudioModel);
      try { localStorage.setItem("ethos_openai_audio_model", params.openAiAudioModel); } catch {}
    }

    if (!audioFile && !audioBase64 && !audioPath) {
      await handleGenerateStoryboard(text, style, referenceImage, selectedEngine, params.openAiTextModel);
      return;
    }

    setIsGenerating(true);
    setNotification("🎙️ Transcrevendo narração em áudio via IA... Aguarde.");
    setActiveView("storyboard");
    setShowScriptModal(false);

    try {
      const activeProjectName = explicitProjectName || projectName || "meu-projeto";
      let response: Response;

      const audioEngine = transcriptionEngine || (selectedEngine === "openai" ? "openai" : selectedEngine === "gemini" ? "gemini" : (useOpenAiForPrompts ? "openai" : "gemini"));
      const isOpenAiEngine = audioEngine === "openai";

      if (audioPath) {
        const streamUrl = `/api/storyboard/stream-local-audio?path=${encodeURIComponent(audioPath)}`;
        setAudioNarrationUrl(streamUrl);
        setOriginalAudioPath(audioPath);
        setIsAudioMissing(false);
        try {
          if (activeProjectName) {
            localStorage.setItem(`ethos_storyboard_original_audio_path_${activeProjectName}`, audioPath);
            localStorage.setItem(`ethos_storyboard_audio_url_${activeProjectName}`, streamUrl);
          }
          localStorage.setItem("ethos_storyboard_original_audio_path", audioPath);
          localStorage.setItem("ethos_storyboard_audio_url", streamUrl);
        } catch (_) {}

        response = await fetch("/api/storyboard/transcribe-audio", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
            ...(isOpenAiEngine ? {
              "x-use-openai": "true",
              "x-openai-key": openAiKey,
              "x-openai-model": openAiModel,
              "x-openai-audio-model": effectiveAudioModel
            } : {})
          },
          body: JSON.stringify({
            audioPath,
            projectName: activeProjectName,
            documentId: persistence.currentLocation()?.id,
            engine: audioEngine,
            audioModel: effectiveAudioModel
          })
        });
      } else if (audioFile) {
        // Set instant HD object URL for full quality local audio playback
        try {
          const localHdUrl = URL.createObjectURL(audioFile);
          setAudioNarrationUrl(localHdUrl);
        } catch (_) {}

        const fileToUpload = await compressAudioFile(audioFile);
        const formData = new FormData();
        formData.append("audio", fileToUpload);
        formData.append("projectName", activeProjectName);
        if (persistence.currentLocation()) formData.append("documentId", persistence.currentLocation()!.id);
        formData.append("engine", audioEngine);
        formData.append("audioModel", effectiveAudioModel);

        response = await fetch("/api/storyboard/transcribe-audio", {
          method: "POST",
          headers: {
            ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
            ...(isOpenAiEngine ? {
              "x-use-openai": "true",
              "x-openai-key": openAiKey,
              "x-openai-model": openAiModel,
              "x-openai-audio-model": effectiveAudioModel
            } : {})
          },
          body: formData
        });
      } else {
        response = await fetch("/api/storyboard/transcribe-audio", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
            ...(isOpenAiEngine ? {
              "x-use-openai": "true",
              "x-openai-key": openAiKey,
              "x-openai-model": openAiModel,
              "x-openai-audio-model": effectiveAudioModel
            } : {})
          },
          body: JSON.stringify({
            audioBase64,
            audioMimeType,
            projectName: activeProjectName,
            documentId: persistence.currentLocation()?.id,
            engine: audioEngine,
            audioModel: effectiveAudioModel
          })
        });
      }

      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.error || "Falha ao processar o áudio.");
      }

      const audioData = await response.json();
      if (audioData.audioUrl) {
        setAudioNarrationUrl(audioData.audioUrl);
      }
      if (audioData.originalAudioPath) {
        setOriginalAudioPath(audioData.originalAudioPath);
        setIsAudioMissing(false);
        try {
          if (activeProjectName) {
            localStorage.setItem(`ethos_storyboard_original_audio_path_${activeProjectName}`, audioData.originalAudioPath);
          }
          localStorage.setItem("ethos_storyboard_original_audio_path", audioData.originalAudioPath);
        } catch (_) {}
      }

      const scriptToUse = ((text && text.trim()) || audioData.fullScript || (audioData.scenes || []).map((s: any) => s.text).join("\n\n") || "").trim();
      if (!scriptToUse) throw new Error("A transcrição não retornou texto. Confira o áudio antes de tentar novamente.");
      setScriptText(scriptToUse);

      const createdScenes = await handleGenerateStoryboard(scriptToUse, style, referenceImage, selectedEngine, params.openAiTextModel);
      if (!createdScenes?.length) return;

      // Align timecodes safely in memory
      if (Array.isArray(audioData.timedWords) && audioData.timedWords.length > 0 && Array.isArray(createdScenes) && createdScenes.length > 0) {
        if (typeof setAudioTimedWords === "function") setAudioTimedWords(audioData.timedWords);
        const aligned = alignAudioToExistingScenes(createdScenes, audioData.timedWords);
        setScenes(aligned);
        setNotification("✓ Narração transcrevida e timecodes sincronizados com sucesso!");
      } else if (Array.isArray(createdScenes) && createdScenes.length > 0) {
        setScenes(createdScenes);
        setNotification("✓ Narração transcrita e cenas geradas. Este resultado não contém marcações de tempo por palavra.");
      }
      setActiveView("storyboard");
    } catch (err: any) {
      console.error("Audio generation fail:", err);
      setError(`Erro na transcrição do áudio: ${err.message || err}`);
    } finally {
      setIsGenerating(false);
    }
  };

  // Handle mid-project audio upload & alignment
  const handleMidProjectAudioUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || !e.target.files[0]) return;
    const file = e.target.files[0];
    setIsGenerating(true);

    setNotification(`🎙️ Enviando áudio "${file.name}" para alinhamento de timecodes...`);

    try {
      const formData = new FormData();
      formData.append("audio", file);
      formData.append("projectName", projectName || "meu-projeto");
      if (persistence.currentLocation()) formData.append("documentId", persistence.currentLocation()!.id);

      const response = await fetch("/api/storyboard/transcribe-audio", {
        method: "POST",
        headers: {
          ...(customApiKey ? { "x-gemini-key": customApiKey } : {})
        },
        body: formData
      });

      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.error || "Falha ao processar áudio.");
      }

      const data = await response.json();
      if (data.audioUrl) setAudioNarrationUrl(data.audioUrl);

      if (data.timedWords && scenes.length > 0) {
        setAudioTimedWords(data.timedWords);
        const alignedScenes = alignAudioToExistingScenes(scenes, data.timedWords);
        setScenes(alignedScenes);
        setNotification("✓ Narração em áudio alinhada com sucesso! Timecodes gerados para todas as cenas.");
      } else {
        setNotification("✓ Arquivo de áudio anexado ao projeto.");
      }
    } catch (err: any) {
      console.error("Mid-project audio fail:", err);
      setError(`Erro ao alinhar áudio: ${err.message || err}`);
    } finally { setIsGenerating(false); }
  };

  // Handle mid-project audio link (NLE Mode)
  const handleMidProjectBrowseAudioFile = async () => {
    try {
      const response = await fetch("/api/storyboard/browse-audio-file", { method: "POST" });
      const data = await response.json();
      if (data.success && data.filePath) {
        const streamUrl = `/api/storyboard/stream-local-audio?path=${encodeURIComponent(data.filePath)}`;
        
        // NLE Check: Validate duration before applying
        const tempAudio = new Audio(streamUrl);
        tempAudio.onloadedmetadata = () => {
          const newDuration = tempAudio.duration;
          let maxSceneEnd = 0;
          if (scenes && scenes.length > 0) {
            maxSceneEnd = Math.max(...scenes.map(s => s.endTime ?? 0));
          }
          
          if (maxSceneEnd > 0 && Math.abs(newDuration - maxSceneEnd) > 5) {
            const confirmed = window.confirm(`⚠️ Atenção (Modo NLE) ⚠️\n\nO arquivo de áudio selecionado tem duração de ${newDuration.toFixed(1)}s, mas o seu projeto atual termina em ${maxSceneEnd.toFixed(1)}s.\n\nSubstituir o áudio por um com duração muito diferente pode desalinhar as falas com os timecodes atuais.\n\nTem certeza que deseja substituir o arquivo de áudio?`);
            if (!confirmed) {
              setNotification("Ação cancelada pelo usuário.");
              return;
            }
          }
          
          setAudioNarrationUrl(streamUrl);
          setOriginalAudioPath(data.filePath);
          setAudioTimedWords([]);
          setIsAudioMissing(false);
          try {
            if (projectName) {
              localStorage.setItem(`ethos_storyboard_original_audio_path_${projectName}`, data.filePath);
              localStorage.setItem(`ethos_storyboard_audio_url_${projectName}`, streamUrl);
            }
            localStorage.setItem("ethos_storyboard_original_audio_path", data.filePath);
            localStorage.setItem("ethos_storyboard_audio_url", streamUrl);
          } catch (_) {}
          setNotification("✓ Arquivo de áudio (NLE) vinculado e substituído com sucesso! (Nenhuma re-transcrição foi feita).");
        };
        
        tempAudio.onerror = () => {
          setError("Erro ao carregar os metadados do arquivo de áudio. Verifique se o formato é suportado.");
        };
      }
    } catch (err: any) {
      console.error("Erro ao abrir seletor nativo de áudio (Mid-project):", err);
      setError(`Erro ao linkar áudio NLE: ${err.message || err}`);
    }
  };

  // Re-sync all current scene timecodes with audio narration using locality-first sequence alignment
  const handleResyncCurrentProjectAudio = async () => {
    if (!scenes || scenes.length === 0) {
      setNotification("Nenhuma cena disponível para re-sincronizar.");
      return;
    }
    setIsGenerating(true);

    try {
      const cleanedScenes = scenes.map(s => ({
        ...s,
        wordStartIndex: undefined,
        wordEndIndex: undefined,
        startTime: undefined,
        endTime: undefined
      }));

      // Fast path: if full word-level timestamps are already cached in this project, re-align immediately
      if (Array.isArray(audioTimedWords) && audioTimedWords.length > 0) {
        const aligned = alignAudioToExistingScenes(cleanedScenes, audioTimedWords);
        setScenes(aligned);
        setTimeout(() => triggerAutosave(aligned), 0);
        setNotification("✓ Timecodes re-sincronizados instantaneamente com base nas palavras transcritas do projeto!");
        return;
      }

      setNotification("🎙️ Re-processando áudio do projeto e recalculando timecodes exatos...");

      const projName = projectName || "meu-projeto";
      const currentAudioUrl = audioNarrationUrl || localStorage.getItem(`ethos_storyboard_audio_url_${projName}`) || localStorage.getItem("ethos_storyboard_audio_url");
      const resolvedAudioPath =
        originalAudioPath ||
        (currentAudioUrl && currentAudioUrl.includes("stream-local-audio?path=")
          ? decodeURIComponent(currentAudioUrl.match(/[?&]path=([^&]+)/)?.[1] || "")
          : undefined);

      const useOpenAiForResync = Boolean(useOpenAiForPrompts || openAiKey);
      const audioEngine = useOpenAiForResync ? "openai" : "gemini";
      const resyncHeaders: Record<string, string> = {
        ...(customApiKey ? { "x-gemini-key": customApiKey } : {}),
        ...(useOpenAiForResync ? {
          "x-use-openai": "true",
          ...(openAiKey ? { "x-openai-key": openAiKey } : {}),
          "x-openai-model": openAiModel,
          "x-openai-audio-model": "whisper-1"
        } : {})
      };

      let response: Response;

      if (resolvedAudioPath) {
        response = await fetch("/api/storyboard/transcribe-audio", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...resyncHeaders
          },
          body: JSON.stringify({
            audioPath: resolvedAudioPath,
            projectName: projName,
            documentId: persistence.currentLocation()?.id,
            engine: audioEngine,
            audioModel: "whisper-1"
          })
        });
      } else {
        const formData = new FormData();
        formData.append("projectName", projName);
        if (persistence.currentLocation()) formData.append("documentId", persistence.currentLocation()!.id);
        formData.append("engine", audioEngine);
        formData.append("audioModel", "whisper-1");

        if (currentAudioUrl) {
          if (currentAudioUrl.startsWith("data:audio")) {
            try {
              const parts = currentAudioUrl.split(",");
              const mimeMatch = parts[0].match(/:(.*?);/);
              const mime = mimeMatch ? mimeMatch[1] : "audio/wav";
              const bstr = atob(parts[1]);
              let n = bstr.length;
              const u8arr = new Uint8Array(n);
              while (n--) {
                u8arr[n] = bstr.charCodeAt(n);
              }
              const audioBlob = new Blob([u8arr], { type: mime });
              formData.append("audio", audioBlob, "narration.wav");
            } catch (e) {
              console.warn("Failed to parse data URL audio blob:", e);
            }
          } else if (currentAudioUrl.startsWith("blob:") || currentAudioUrl.startsWith("/api/projects") || currentAudioUrl.startsWith("/api/project-documents/")) {
            try {
              const blobRes = await fetch(currentAudioUrl);
              if (blobRes.ok) {
                const audioBlob = await blobRes.blob();
                formData.append("audio", audioBlob, "narration.wav");
              }
            } catch (blobErr) {
              console.warn("Failed to fetch audio blob for re-sync:", blobErr);
            }
          }
        }

        response = await fetch("/api/storyboard/transcribe-audio", {
          method: "POST",
          headers: resyncHeaders,
          body: formData
        });
      }

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error || `Falha ao re-transcrever áudio (HTTP ${response.status}).`);
      }

      const audioData = await response.json();
      if (audioData.audioUrl) {
        setAudioNarrationUrl(audioData.audioUrl);
        localStorage.setItem(`ethos_storyboard_audio_url_${projName}`, audioData.audioUrl);
      }
      if (audioData.timedWords && Array.isArray(audioData.timedWords) && audioData.timedWords.length > 0) {
        setAudioTimedWords(audioData.timedWords);
        const aligned = alignAudioToExistingScenes(cleanedScenes, audioData.timedWords);
        setScenes(aligned);
        setTimeout(() => triggerAutosave(aligned), 0);
        setNotification("✓ Todos os timecodes do projeto foram re-sincronizados com precisão e salvos!");
        return;
      }

      throw new Error("A transcrição não retornou marcações de tempo por palavra. Verifique se o modelo Whisper está habilitado.");
    } catch (err: any) {
      console.warn("Re-sync audio failed:", err);
      setError(`Erro ao re-sincronizar timecodes: ${err?.message || err}`);
    } finally {
      setIsGenerating(false);
    }
  };

  // Export FCPXML / Premiere XML
  const handleExportXML = async () => {
    if (scenes.length === 0) return;
    const projName = projectName || "meu-projeto";
    
    setNotification("🔍 Analisando focos faciais para Ken Burns inteligente...");

    // Enrich scenes with face detection focal points
    const enrichedScenes = await Promise.all(
      scenes.map(async (scene) => {
        if (scene.generatedImageUrl && !scene.focalPoint) {
          const focal = await detectFaceFocalPoint(scene.generatedImageUrl);
          if (focal) {
            return { ...scene, focalPoint: focal };
          }
        }
        return scene;
      })
    );

    let audioName = "narration.mp3";
    if (audioNarrationUrl) {
      if (audioNarrationUrl.includes("path=")) {
        const match = audioNarrationUrl.match(/[?&]path=([^&]+)/);
        if (match && match[1]) {
          audioName = decodeURIComponent(match[1]).split(/[\\/]/).pop() || "narration.mp3";
        }
      } else {
        audioName = audioNarrationUrl.split("/").pop()?.split("?")[0] || "narration.mp3";
      }
    }

    const xmlStr = generateFCPXML(enrichedScenes, audioName, 24, projName);
    const blob = new Blob([xmlStr], { type: "application/xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${projName.replace(/\s+/g, "_")}_premiere_davinci.xml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setNotification("✓ Timeline XML (Premiere / DaVinci) exportada com sucesso!");
  };

  // Export VEGAS Pro XML
  const handleExportVegasXML = async () => {
    if (scenes.length === 0) return;
    const projName = projectName || "meu-projeto";
    
    let audioName = "narration.mp3";
    if (audioNarrationUrl) {
      if (audioNarrationUrl.includes("path=")) {
        const match = audioNarrationUrl.match(/[?&]path=([^&]+)/);
        if (match && match[1]) {
          audioName = decodeURIComponent(match[1]).split(/[\\/]/).pop() || "narration.mp3";
        }
      } else {
        audioName = audioNarrationUrl.split("/").pop()?.split("?")[0] || "narration.mp3";
      }
    }

    const xmlStr = generateVegasXML(scenes, audioName, 24, projName);
    const unrenderedScenes = scenes.filter(s => !s.generatedImageUrl);

    if (unrenderedScenes.length > 0) {
      setNotification("📦 Criando pacote VEGAS Pro (XML + Placeholders para mídias ausentes)...");
      const zip = new JSZip();
      
      // 1. Add XML file
      zip.file(`${projName.replace(/\s+/g, "_")}_vegas.xml`, xmlStr);
      
      // 2. Add 1-pixel transparent PNG placeholders (68 bytes each) for unrendered scenes
      const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
      scenes.forEach((scene, idx) => {
        if (!scene.generatedImageUrl) {
          const fname = getSceneFilename(scene, idx);
          zip.file(fname, TINY_PNG, { base64: true });
        }
      });

      const zipBlob = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${projName.replace(/\s+/g, "_")}_vegas_pack.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNotification("✓ Pacote VEGAS Pro (.zip com XML + Placeholders) exportado com sucesso!");
    } else {
      // All scenes rendered: download XML directly
      const blob = new Blob([xmlStr], { type: "application/xml" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${projName.replace(/\s+/g, "_")}_vegas.xml`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNotification("✓ Timeline XML (VEGAS Pro) exportada com sucesso!");
    }
  };

  // Export CMX 3600 EDL
  const handleExportEDL = () => {
    if (scenes.length === 0) return;
    const projName = projectName || "meu-projeto";
    
    let audioName = "narration.mp3";
    if (audioNarrationUrl) {
      if (audioNarrationUrl.includes("path=")) {
        const match = audioNarrationUrl.match(/[?&]path=([^&]+)/);
        if (match && match[1]) {
          audioName = decodeURIComponent(match[1]).split(/[\\/]/).pop() || "narration.mp3";
        }
      } else {
        audioName = audioNarrationUrl.split("/").pop()?.split("?")[0] || "narration.mp3";
      }
    }

    const edlStr = generateEDL(scenes, audioName, 24, projName);
    const blob = new Blob([edlStr], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${projName.replace(/\s+/g, "_")}_timeline.edl`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setNotification("✓ Timeline EDL exportada com sucesso!");
  };

  // Export full project file (.dmaker) containing all text, state, prompts, and generated base64/remote images and audio in a zip package
  const handleSaveProject = async () => {
    if (scenes.length === 0) return;
    setIsExporting(true);
    setNotification("Empacotando projeto portátil, fotos e áudio... Por favor, aguarde.");
    
    try {
      const zip = new JSZip();
      const activeSceneIds = new Set(scenes.map((s) => s.id));
      const projectArchive = sessionImageArchive.filter((item) => activeSceneIds.has(item.sceneId));

      // 1. Pack all scene images and visual instructions
      const exportedScenes = await Promise.all(scenes.map(async (s) => {
        const clonedScene = { ...s };
        
        if (s.generatedImageUrl) {
          const blob = await fetchImageAsBlob(s.generatedImageUrl);
          if (blob) {
            const fileName = `images/${s.id}_active.png`;
            zip.file(fileName, blob);
            clonedScene.generatedImageUrl = fileName;
          }
        }
        
        if (s.imageVersions && s.imageVersions.length > 0) {
          clonedScene.imageVersions = await Promise.all(s.imageVersions.map(async (v) => {
            const clonedVersion = { ...v };
            if (v.url) {
              const blob = await fetchImageAsBlob(v.url);
              if (blob) {
                const fileName = `images/${s.id}_version_${v.id}.png`;
                zip.file(fileName, blob);
                clonedVersion.url = fileName;
              }
            }
            return clonedVersion;
          }));
        }

        if (s.visualInstructionImage) {
          const viBlob = await fetchImageAsBlob(s.visualInstructionImage);
          if (viBlob) {
            const fileName = `images/${s.id}_visual_instruction.png`;
            zip.file(fileName, viBlob);
            clonedScene.visualInstructionImage = fileName;
          }
        }

        // Pack visualMarkerDraft media (base, candidate, general refs, per-marker refs)
        const packUrl = async (url: string | undefined, suffix: string): Promise<string | undefined> => {
          if (!url) return url;
          const b = await fetchImageAsBlob(url);
          if (!b) return url;
          const fileName = `images/${s.id}_${suffix}.png`;
          zip.file(fileName, b);
          return fileName;
        };

        if (s.visualMarkerDraft) {
          const draftCopy: any = { ...s.visualMarkerDraft };
          if (draftCopy.baseImage?.url) {
            draftCopy.baseImage = {
              ...draftCopy.baseImage,
              url: (await packUrl(draftCopy.baseImage.url, "marker_base")) || draftCopy.baseImage.url,
            };
          }
          if (draftCopy.candidate?.url) {
            draftCopy.candidate = {
              ...draftCopy.candidate,
              url: (await packUrl(draftCopy.candidate.url, "marker_candidate")) || draftCopy.candidate.url,
            };
          }
          if (Array.isArray(draftCopy.generalReferences)) {
            draftCopy.generalReferences = await Promise.all(
              draftCopy.generalReferences.map(async (ref: any, rIdx: number) => ({
                ...ref,
                url: (await packUrl(ref.url, `marker_gref_${rIdx}`)) || ref.url,
              }))
            );
          }
          if (Array.isArray(draftCopy.annotations)) {
            draftCopy.annotations = await Promise.all(
              draftCopy.annotations.map(async (ann: any, aIdx: number) =>
                ann.referenceImage?.url
                  ? {
                      ...ann,
                      referenceImage: {
                        ...ann.referenceImage,
                        url: (await packUrl(ann.referenceImage.url, `marker_aref_${aIdx}`)) || ann.referenceImage.url,
                      },
                    }
                  : ann
              )
            );
          }
          if (draftCopy.originCheckpoint) {
            const oc = { ...draftCopy.originCheckpoint };
            if (oc.baseImage?.url) oc.baseImage = { ...oc.baseImage, url: (await packUrl(oc.baseImage.url, "marker_oc_base")) || oc.baseImage.url };
            if (Array.isArray(oc.generalReferences)) {
              oc.generalReferences = await Promise.all(oc.generalReferences.map(async (ref: any, rIdx: number) => ({ ...ref, url: (await packUrl(ref.url, `marker_oc_gref_${rIdx}`)) || ref.url })));
            }
            if (Array.isArray(oc.annotations)) {
              oc.annotations = await Promise.all(oc.annotations.map(async (ann: any, aIdx: number) => ann.referenceImage?.url ? { ...ann, referenceImage: { ...ann.referenceImage, url: (await packUrl(ann.referenceImage.url, `marker_oc_aref_${aIdx}`)) || ann.referenceImage.url } } : ann));
            }
            draftCopy.originCheckpoint = oc;
          }
          if (Array.isArray(draftCopy.unappliedAttempts)) {
            draftCopy.unappliedAttempts = await Promise.all(
              draftCopy.unappliedAttempts.map(async (att: any, uIdx: number) => {
                const copyAtt = { ...att };
                if (copyAtt.imageUrl) copyAtt.imageUrl = (await packUrl(copyAtt.imageUrl, `marker_att_${uIdx}`)) || copyAtt.imageUrl;
                if (copyAtt.baseImageUrl) copyAtt.baseImageUrl = (await packUrl(copyAtt.baseImageUrl, `marker_att_base_${uIdx}`)) || copyAtt.baseImageUrl;
                if (Array.isArray(copyAtt.generalReferencesUsed)) {
                  copyAtt.generalReferencesUsed = await Promise.all(copyAtt.generalReferencesUsed.map(async (ref: any, rIdx: number) => ({ ...ref, url: (await packUrl(ref.url, `marker_att_${uIdx}_gref_${rIdx}`)) || ref.url })));
                }
                if (Array.isArray(copyAtt.annotationsUsed)) {
                  copyAtt.annotationsUsed = await Promise.all(copyAtt.annotationsUsed.map(async (ann: any, aIdx: number) => ann.referenceImage?.url ? { ...ann, referenceImage: { ...ann.referenceImage, url: (await packUrl(ann.referenceImage.url, `marker_att_${uIdx}_aref_${aIdx}`)) || ann.referenceImage.url } } : ann));
                }
                return copyAtt;
              })
            );
          }
          clonedScene.visualMarkerDraft = draftCopy;
        }

        if (Array.isArray(s.chatHistory) && s.chatHistory.length > 0) {
          clonedScene.chatHistory = await Promise.all(
            s.chatHistory.map(async (msg: any, mIdx: number) => {
              const msgCopy = { ...msg };
              if (msgCopy.imageUrl) msgCopy.imageUrl = (await packUrl(msgCopy.imageUrl, `chat_img_${mIdx}`)) || msgCopy.imageUrl;
              if (msgCopy.baseImageUrl) msgCopy.baseImageUrl = (await packUrl(msgCopy.baseImageUrl, `chat_base_${mIdx}`)) || msgCopy.baseImageUrl;
              if (Array.isArray(msgCopy.generalReferencesUsed)) {
                msgCopy.generalReferencesUsed = await Promise.all(
                  msgCopy.generalReferencesUsed.map(async (ref: any, rIdx: number) => ({
                    ...ref,
                    url: (await packUrl(ref.url, `chat_${mIdx}_gref_${rIdx}`)) || ref.url,
                  }))
                );
              }
              if (Array.isArray(msgCopy.annotationsUsed)) {
                msgCopy.annotationsUsed = await Promise.all(
                  msgCopy.annotationsUsed.map(async (ann: any, aIdx: number) =>
                    ann.referenceImage?.url
                      ? {
                          ...ann,
                          referenceImage: {
                            ...ann.referenceImage,
                            url: (await packUrl(ann.referenceImage.url, `chat_${mIdx}_aref_${aIdx}`)) || ann.referenceImage.url,
                          },
                        }
                      : ann
                  )
                );
              }
              return msgCopy;
            })
          );
        }
        
        return clonedScene;
      }));

      // 2. Pack archived images
      const exportedArchive = await Promise.all(projectArchive.map(async (item) => {
        const clonedItem = { ...item };
        if (item.url) {
          const blob = await fetchImageAsBlob(item.url);
          if (blob) {
            const fileName = `images/archive_${item.id}.png`;
            zip.file(fileName, blob);
            clonedItem.url = fileName;
          }
        }
        return clonedItem;
      }));

      // 3. Pack script reference image
      let exportedScriptRef: string | undefined = undefined;
      if (scriptReferenceImage) {
        const refBlob = await fetchImageAsBlob(scriptReferenceImage);
        if (refBlob) {
          const fileName = "images/script_reference.png";
          zip.file(fileName, refBlob);
          exportedScriptRef = fileName;
        }
      }

      // 4. Pack audio narration binary
      let exportedAudioPath: string | undefined = undefined;
      if (audioNarrationUrl) {
        try {
          const audioBlob = await fetchAudioAsBlob(audioNarrationUrl);
          if (audioBlob) {
            const ext = audioNarrationUrl.includes(".mp3") ? "mp3" : "wav";
            const audioFileName = `audio/narration.${ext}`;
            zip.file(audioFileName, audioBlob);
            exportedAudioPath = audioFileName;
          }
        } catch (e) {
          console.warn("Could not bundle audio into package:", e);
        }
      }

      const projectData = {
        version: "1.2",
        appName: "DiárioMaker",
        projectName,
        diaryDate,
        saveVersion,
        timestamp: new Date().toISOString(),
        scenes: exportedScenes,
        sessionImageArchive: exportedArchive,
        scriptText,
        selectedStyle,
        stylePreference,
        isLightweight: false,
        audioNarrationUrl: exportedAudioPath || audioNarrationUrl,
        originalAudioPath: originalAudioPath || undefined,
        scriptReferenceImage: exportedScriptRef || scriptReferenceImage
      };

      zip.file("project.json", JSON.stringify(projectData, null, 2));

      const zipBlob = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(zipBlob);
      
      const link = document.createElement("a");
      link.href = url;
      
      // Helper to format YYYY-MM-DD into AAMMDD
      const formatDiaryDate = (dateStr: string): string => {
        if (!dateStr) return "";
        const parts = dateStr.split("-");
        if (parts.length === 3) {
          const year = parts[0].slice(-2);
          const month = parts[1];
          const day = parts[2];
          return `${year}${month}${day}`;
        }
        return "";
      };

      // Compute download filename
      let downloadFilename = "";
      if (diaryDate) {
        const formattedDate = formatDiaryDate(diaryDate);
        const versionStr = String(saveVersion).padStart(2, "0");
        downloadFilename = `DEMB_${formattedDate}_V${versionStr}.dmaker`;
        
        // Auto increment save version for the NEXT save
        const nextVersion = saveVersion + 1;
        setSaveVersion(nextVersion);
        try {
          localStorage.setItem("ethos_storyboard_save_version", String(nextVersion));
        } catch (_) {}

        // Update the project name to reflect the next version
        const nextProjectName = `DEMB_${formattedDate}_V${String(nextVersion).padStart(2, "0")}`;
        setProjectName(nextProjectName);
        try {
          localStorage.setItem("ethos_storyboard_project_name", nextProjectName);
        } catch (_) {}
      } else {
        const safeProjectName = projectName.trim().toLowerCase().replace(/[^a-z0-9à-ú- ]/g, "").replace(/\s+/g, "-") || "meu-storyboard";
        downloadFilename = `${safeProjectName}.dmaker`;
      }
      
      link.download = downloadFilename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      // Delay revocation so Chrome/Edge can finish streaming the full file to disk
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      
      setNotification(`✓ Pacote portátil "${projectName}" exportado com sucesso (.dmaker completo com fotos e áudio)!`);
    } catch (err: any) {
      console.error("Save project error:", err);
      setError(`Falha ao salvar o projeto: ${err.message}`);
    } finally {
      setIsExporting(false);
    }
  };

  // Import full project file (.dmaker or older .json) and restore state instantly
  const handleLoadProject = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    setIsImporting(true);
    setNotification("Lendo arquivo do projeto... Por favor, aguarde.");
    const fileName = file.name;

    // Synchronously read buffer immediately to avoid browser permission revocation
    let fileBuffer: ArrayBuffer;
    try {
      fileBuffer = await file.arrayBuffer();
    } catch (readErr: any) {
      console.error("Browser failed to read file from input:", readErr);
      setError(`O navegador não conseguiu ler o arquivo (${readErr.message || "Permissão expirada"}). Dica: use 'Abrir ▾' -> 'Abrir projeto no computador…' para abrir diretamente pelo Windows.`);
      setIsImporting(false);
      e.target.value = "";
      return;
    }

    try {
      if (fileName.toLowerCase().endsWith(".json")) {
        // Handle legacy raw json format
        const content = new TextDecoder("utf-8").decode(fileBuffer);
        const data = JSON.parse(content);
        
        if (!data || !Array.isArray(data.scenes)) {
          throw new Error("O arquivo não parece ser um projeto válido do DiárioMaker (campo 'scenes' ausente ou inválido).");
        }

        requireIdle(); await persistence.startNew();
        setAudioNarrationUrl(undefined); setSessionImageArchive([]);
        
        const rawScenes = data.scenes.map((scene: any) => {
          if (scene) {
            if (scene.generatedImageUrl && scene.generatedImageUrl.startsWith("images/")) {
              scene.generatedImageUrl = `/projects/260802/imagens/${scene.generatedImageUrl.replace("images/", "")}`;
            }
            if (Array.isArray(scene.imageVersions)) {
              scene.imageVersions = scene.imageVersions.map((v: any) => {
                if (v && v.url && v.url.startsWith("images/")) {
                  v.url = `/projects/260802/imagens/${v.url.replace("images/", "")}`;
                }
                return v;
              });
            }
          }
          return scene;
        });
        const rawArchive = (data.sessionImageArchive || []).map((item: any) => {
          if (item && item.url && item.url.startsWith("images/")) {
            item.url = `/projects/260802/imagens/${item.url.replace("images/", "")}`;
          }
          return item;
        });

        const hydratedScenes = await hydrateScenes(rawScenes);
        const hydratedArchive = await hydrateArchive(rawArchive);

        pushToHistory();
        setScenes(hydratedScenes);
        if (hydratedArchive.length > 0) {
          setSessionImageArchive(hydratedArchive);
        }
        if (data.projectName !== undefined) setProjectName(data.projectName);
        else {
          // Guess project name from file name
          const guessedName = fileName.replace(/\.json$/i, "").replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
          setProjectName(guessedName);
        }
        setProjectFolder("");
        if (data.scriptText !== undefined) setScriptText(data.scriptText);
        if (data.selectedStyle !== undefined) setSelectedStyle(data.selectedStyle);
        if (data.stylePreference !== undefined) setStylePreference(data.stylePreference);
        if (data.audioNarrationUrl !== undefined) setAudioNarrationUrl(data.audioNarrationUrl);
        const importedAudioPath = data.originalAudioPath || (data.audioNarrationUrl?.includes("stream-local-audio?path=")
          ? decodeURIComponent(data.audioNarrationUrl.match(/[?&]path=([^&]+)/)?.[1] || "")
          : undefined);
        setOriginalAudioPath(importedAudioPath);
        if (importedAudioPath) {
          checkAudioPathExists(importedAudioPath);
        } else {
          setIsAudioMissing(false);
        }
        
        if (data.diaryDate !== undefined) {
          setDiaryDate(data.diaryDate);
          setLocalStorageItemSafely("ethos_storyboard_diary_date", data.diaryDate);
        } else {
          setDiaryDate("");
          localStorage.removeItem("ethos_storyboard_diary_date");
        }
        if (data.saveVersion !== undefined) {
          setSaveVersion(data.saveVersion);
          setLocalStorageItemSafely("ethos_storyboard_save_version", String(data.saveVersion));
        } else {
          setSaveVersion(1);
          setLocalStorageItemSafely("ethos_storyboard_save_version", "1");
        }
        
        // Sync with local storage immediately for auto-recovery safety
        setLocalStorageItemSafely("ethos_storyboard_scenes", JSON.stringify(hydratedScenes));
        if (hydratedArchive.length > 0) {
          setLocalStorageItemSafely("ethos_storyboard_image_archive", JSON.stringify(hydratedArchive));
        }
        if (data.scriptText !== undefined) setLocalStorageItemSafely("ethos_storyboard_script_text", data.scriptText);
        if (data.selectedStyle !== undefined) setLocalStorageItemSafely("ethos_storyboard_selected_style", data.selectedStyle);
        
        setNotification("✓ Projeto DiárioMaker legado carregado com sucesso!");
        setIsImporting(false);
      } else {
        // Load with JSZip for self-contained packages (.dmaker / .diariomaker / .zip)
        const zip = await JSZip.loadAsync(fileBuffer);
        const jsonFile = zip.file("project.json");
        
        if (!jsonFile) {
          throw new Error("O pacote não contém o arquivo 'project.json' de definição do projeto.");
        }
        
        const jsonText = await jsonFile.async("text");
        const data = JSON.parse(jsonText);
        
        if (!data || !Array.isArray(data.scenes)) {
          throw new Error("O arquivo 'project.json' interno é inválido ou não possui o campo 'scenes'.");
        }

        requireIdle(); await persistence.startNew();
        setAudioNarrationUrl(undefined); setSessionImageArchive([]);
        
        // Unpack scenes and extract images back into Base64 URLs
        const unpackedScenes = await Promise.all(data.scenes.map(async (s: any) => {
          const clonedScene = { ...s };
          
          // Reset any transient queued/rendering statuses on import
          if (clonedScene.renderStatus === "queued" || clonedScene.renderStatus === "rendering") {
            clonedScene.renderStatus = clonedScene.generatedImageUrl ? "completed" : "idle";
          }
          
          // 1. Unpack active image
          if (clonedScene.generatedImageUrl && clonedScene.generatedImageUrl.startsWith("images/")) {
            const imgFile = zip.file(clonedScene.generatedImageUrl);
            if (imgFile) {
              const base64 = await imgFile.async("base64");
              clonedScene.generatedImageUrl = `data:image/png;base64,${base64}`;
            }
          }
          
          // 2. Unpack version list
          if (clonedScene.imageVersions && clonedScene.imageVersions.length > 0) {
            clonedScene.imageVersions = await Promise.all(clonedScene.imageVersions.map(async (v: any) => {
              const clonedVersion = { ...v };
              if (clonedVersion.url && clonedVersion.url.startsWith("images/")) {
                const imgFile = zip.file(clonedVersion.url);
                if (imgFile) {
                  const base64 = await imgFile.async("base64");
                  clonedVersion.url = `data:image/png;base64,${base64}`;
                }
              }
              return clonedVersion;
            }));
          }

          // 3. Unpack visual instruction image
          if (clonedScene.visualInstructionImage && clonedScene.visualInstructionImage.startsWith("images/")) {
            const viFile = zip.file(clonedScene.visualInstructionImage);
            if (viFile) {
              const base64 = await viFile.async("base64");
              clonedScene.visualInstructionImage = `data:image/png;base64,${base64}`;
            }
          }

          // 4. Unpack visualMarkerDraft & chatHistory reference images
          const unpackUrl = async (url: string | undefined): Promise<string | undefined> => {
            if (!url || !url.startsWith("images/")) return url;
            const f = zip.file(url);
            if (!f) return url;
            const b64 = await f.async("base64");
            return `data:image/png;base64,${b64}`;
          };

          if (clonedScene.visualMarkerDraft) {
            const draftCopy = { ...clonedScene.visualMarkerDraft };
            if (draftCopy.baseImage?.url) {
              draftCopy.baseImage = { ...draftCopy.baseImage, url: await unpackUrl(draftCopy.baseImage.url) };
            }
            if (draftCopy.candidate?.url) {
              draftCopy.candidate = { ...draftCopy.candidate, url: await unpackUrl(draftCopy.candidate.url) };
            }
            if (Array.isArray(draftCopy.generalReferences)) {
              draftCopy.generalReferences = await Promise.all(
                draftCopy.generalReferences.map(async (ref: any) => ({ ...ref, url: await unpackUrl(ref.url) }))
              );
            }
            if (Array.isArray(draftCopy.annotations)) {
              draftCopy.annotations = await Promise.all(
                draftCopy.annotations.map(async (ann: any) =>
                  ann.referenceImage?.url
                    ? { ...ann, referenceImage: { ...ann.referenceImage, url: await unpackUrl(ann.referenceImage.url) } }
                    : ann
                )
              );
            }
            if (draftCopy.originCheckpoint) {
              const oc = { ...draftCopy.originCheckpoint };
              if (oc.baseImage?.url) oc.baseImage = { ...oc.baseImage, url: await unpackUrl(oc.baseImage.url) };
              if (Array.isArray(oc.generalReferences)) {
                oc.generalReferences = await Promise.all(oc.generalReferences.map(async (ref: any) => ({ ...ref, url: await unpackUrl(ref.url) })));
              }
              if (Array.isArray(oc.annotations)) {
                oc.annotations = await Promise.all(oc.annotations.map(async (ann: any) => ann.referenceImage?.url ? { ...ann, referenceImage: { ...ann.referenceImage, url: await unpackUrl(ann.referenceImage.url) } } : ann));
              }
              draftCopy.originCheckpoint = oc;
            }
            if (Array.isArray(draftCopy.unappliedAttempts)) {
              draftCopy.unappliedAttempts = await Promise.all(
                draftCopy.unappliedAttempts.map(async (att: any) => {
                  const copyAtt = { ...att };
                  if (copyAtt.imageUrl) copyAtt.imageUrl = await unpackUrl(copyAtt.imageUrl);
                  if (copyAtt.baseImageUrl) copyAtt.baseImageUrl = await unpackUrl(copyAtt.baseImageUrl);
                  if (Array.isArray(copyAtt.generalReferencesUsed)) {
                    copyAtt.generalReferencesUsed = await Promise.all(copyAtt.generalReferencesUsed.map(async (ref: any) => ({ ...ref, url: await unpackUrl(ref.url) })));
                  }
                  if (Array.isArray(copyAtt.annotationsUsed)) {
                    copyAtt.annotationsUsed = await Promise.all(copyAtt.annotationsUsed.map(async (ann: any) => ann.referenceImage?.url ? { ...ann, referenceImage: { ...ann.referenceImage, url: await unpackUrl(ann.referenceImage.url) } } : ann));
                  }
                  return copyAtt;
                })
              );
            }
            clonedScene.visualMarkerDraft = draftCopy;
          }

          if (Array.isArray(clonedScene.chatHistory)) {
            clonedScene.chatHistory = await Promise.all(
              clonedScene.chatHistory.map(async (msg: any) => {
                const msgCopy = { ...msg };
                if (msgCopy.imageUrl) msgCopy.imageUrl = await unpackUrl(msgCopy.imageUrl);
                if (msgCopy.baseImageUrl) msgCopy.baseImageUrl = await unpackUrl(msgCopy.baseImageUrl);
                if (Array.isArray(msgCopy.generalReferencesUsed)) {
                  msgCopy.generalReferencesUsed = await Promise.all(
                    msgCopy.generalReferencesUsed.map(async (ref: any) => ({ ...ref, url: await unpackUrl(ref.url) }))
                  );
                }
                if (Array.isArray(msgCopy.annotationsUsed)) {
                  msgCopy.annotationsUsed = await Promise.all(
                    msgCopy.annotationsUsed.map(async (ann: any) =>
                      ann.referenceImage?.url
                        ? { ...ann, referenceImage: { ...ann.referenceImage, url: await unpackUrl(ann.referenceImage.url) } }
                        : ann
                    )
                  );
                }
                return msgCopy;
              })
            );
          }
          
          return clonedScene;
        }));

        // Unpack script reference image if present
        if (data.scriptReferenceImage && data.scriptReferenceImage.startsWith("images/")) {
          const refFile = zip.file(data.scriptReferenceImage);
          if (refFile) {
            const base64 = await refFile.async("base64");
            setScriptReferenceImage(`data:image/png;base64,${base64}`);
          }
        }

        // Unpack audio narration binary if present
        let importedAudioUrl: string | undefined = undefined;
        const audioFile = zip.file("audio/narration.wav") ||
          zip.file("audio/narration.mp3") ||
          (data.audioNarrationUrl && zip.file(data.audioNarrationUrl)) ||
          Object.values(zip.files).find(f => !f.dir && /^audio\/.+\.(wav|mp3|ogg|m4a|aac|flac)$/i.test(f.name));

        if (audioFile) {
          const audioBase64 = await audioFile.async("base64");
          const isMp3 = audioFile.name.endsWith(".mp3");
          importedAudioUrl = `data:audio/${isMp3 ? "mp3" : "wav"};base64,${audioBase64}`;
          setAudioNarrationUrl(importedAudioUrl);
          setOriginalAudioPath(undefined);
          setIsAudioMissing(false);
        } else if (data.audioNarrationUrl) {
          setAudioNarrationUrl(data.audioNarrationUrl);
          const importedAudioPath = data.originalAudioPath || (data.audioNarrationUrl.includes("stream-local-audio?path=")
            ? decodeURIComponent(data.audioNarrationUrl.match(/[?&]path=([^&]+)/)?.[1] || "")
            : undefined);
          setOriginalAudioPath(importedAudioPath);
          if (importedAudioPath) checkAudioPathExists(importedAudioPath);
          else setIsAudioMissing(false);
        }

        // 4. Unpack archive images back into Base64 URLs
        let unpackedArchive: ArchivedImage[] = [];
        if (data.sessionImageArchive && Array.isArray(data.sessionImageArchive)) {
          unpackedArchive = await Promise.all(data.sessionImageArchive.map(async (item: any) => {
            const clonedItem = { ...item };
            if (clonedItem.url && clonedItem.url.startsWith("images/")) {
              const imgFile = zip.file(clonedItem.url);
              if (imgFile) {
                const base64 = await imgFile.async("base64");
                clonedItem.url = `data:image/png;base64,${base64}`;
              }
            }
            return clonedItem;
          }));
        } else {
          // Fallback: If no archive exists in the file (older version), build it from scenes
          unpackedScenes.forEach((s) => {
            if (s.generatedImageUrl) {
              unpackedArchive.push({
                id: `act-${s.id}`,
                url: s.generatedImageUrl,
                timestamp: new Date().toLocaleTimeString(),
                sceneId: s.id,
                originalSceneNumber: s.sceneNumber || "",
                prompt: s.prompt || "",
                text: s.text || "",
                model: s.selectedModel,
                engineName: s.engineName,
                renderTimeSeconds: s.renderTimeSeconds
              });
            }
            if (s.imageVersions) {
              s.imageVersions.forEach((v: any) => {
                if (v.url && !unpackedArchive.some(img => img.url === v.url)) {
                  unpackedArchive.push({
                    id: v.id,
                    url: v.url,
                    timestamp: v.timestamp || new Date().toLocaleTimeString(),
                    sceneId: s.id,
                    originalSceneNumber: s.sceneNumber || "",
                    prompt: v.prompt || s.prompt || "",
                    text: v.description || s.text || "",
                    model: v.model,
                    engineName: v.engineName,
                    renderTimeSeconds: v.renderTimeSeconds
                  });
                }
              });
            }
          });
        }
        
        const hydratedScenes = await hydrateScenes(unpackedScenes);
        const hydratedArchive = await hydrateArchive(unpackedArchive);

        const applyImportedZip = async () => {
          pushToHistory();
          setScenes(hydratedScenes);
          setSessionImageArchive(hydratedArchive);
          const activeProjName = data.projectName || fileName.replace(/\.(dmaker|diariomaker|zip)$/i, "").replace(/[-_]+/g, " ");
          setProjectName(activeProjName);
          setProjectFolder("");
          if (data.scriptText !== undefined) setScriptText(data.scriptText);
          if (data.selectedStyle !== undefined) setSelectedStyle(data.selectedStyle);
          if (data.stylePreference !== undefined) setStylePreference(data.stylePreference);
          
          if (data.diaryDate !== undefined) {
            setDiaryDate(data.diaryDate);
            setLocalStorageItemSafely("ethos_storyboard_diary_date", data.diaryDate);
          } else {
            setDiaryDate("");
            localStorage.removeItem("ethos_storyboard_diary_date");
          }
          if (data.saveVersion !== undefined) {
            setSaveVersion(data.saveVersion);
            setLocalStorageItemSafely("ethos_storyboard_save_version", String(data.saveVersion));
          } else {
            setSaveVersion(1);
            setLocalStorageItemSafely("ethos_storyboard_save_version", "1");
          }
          
          // Sync with local storage immediately for auto-recovery safety
          setLocalStorageItemSafely("ethos_storyboard_scenes", JSON.stringify(hydratedScenes));
          setLocalStorageItemSafely("ethos_storyboard_image_archive", JSON.stringify(hydratedArchive));
          if (data.scriptText !== undefined) setLocalStorageItemSafely("ethos_storyboard_script_text", data.scriptText);
          if (data.selectedStyle !== undefined) setLocalStorageItemSafely("ethos_storyboard_selected_style", data.selectedStyle);

          // Materialize and register on destination computer disk
          try {
            await persistence.startNew(undefined, undefined, activeProjName);
            const saved = await persistence.save();
            if (saved?.location) {
              setNotification(`✓ Projeto "${saved.location.name}" importado e registrado no disco com sucesso!`);
              return;
            }
          } catch (persistErr: any) {
            console.warn("Could not immediately materialize imported project to disk:", persistErr);
          }
          
          setNotification(`✓ Projeto "${activeProjName}" importado com sucesso com todas as fotos e áudio!`);
        };

        checkProjectModelCompatibility(hydratedScenes, data.projectName || fileName, applyImportedZip);
        setIsImporting(false);
      }
    } catch (err: any) {
      console.error("Load project error:", err);
      setError(`Erro ao abrir o arquivo do projeto: ${err.message}`);
      setIsImporting(false);
    } finally {
      e.target.value = "";
    }
  };

  // Helper function to query all images (active, versioned, or archived) for a specific scene ID
  const getImagesForScene = (sceneId: string) => {
    const scene = scenes.find(s => s.id === sceneId);
    if (!scene) return [];
    
    const archiveImages = sessionImageArchive.filter(item => item.sceneId === sceneId);
    const keyMap = new Map<string, ArchivedImage>();

    const addOrUpdate = (item: ArchivedImage) => {
      if (!item || !item.url) return;
      const key = getCanonicalImageKey(item);
      const existing = keyMap.get(key);
      if (!existing) {
        keyMap.set(key, item);
      } else {
        if (item.url.startsWith("/projects/") && !existing.url.startsWith("/projects/")) {
          keyMap.set(key, item);
        }
      }
    };

    // 1. Add active scene image
    if (scene.generatedImageUrl) {
      const activeVersion = (scene.imageVersions || []).find(v => v.url === scene.generatedImageUrl);
      addOrUpdate({
        id: `active-${sceneId}`,
        url: scene.generatedImageUrl,
        timestamp: new Date().toLocaleTimeString(),
        sceneId: sceneId,
        originalSceneNumber: scene.sceneNumber || "",
        prompt: scene.prompt || "",
        text: scene.text || "",
        model: scene.selectedModel,
        engineName: scene.engineName,
        renderTimeSeconds: scene.renderTimeSeconds,
        letter: activeVersion?.letter || "A"
      });
    }

    // 2. Add scene versions
    if (scene.imageVersions) {
      scene.imageVersions.forEach((v, vIdx) => {
        if (!v.url) return;
        addOrUpdate({
          id: v.id || `v-${sceneId}-${v.letter || vIdx}`,
          url: v.url,
          timestamp: v.timestamp || new Date().toLocaleTimeString(),
          sceneId: sceneId,
          originalSceneNumber: scene.sceneNumber || "",
          prompt: v.prompt || scene.prompt || "",
          text: v.description || scene.text || "",
          model: v.model,
          engineName: v.engineName,
          renderTimeSeconds: v.renderTimeSeconds,
          letter: v.letter || getLetterFromIndex(vIdx)
        });
      });
    }

    // 3. Add archive items
    archiveImages.forEach(item => addOrUpdate(item));

    return Array.from(keyMap.values());
  };

  // Helper to query all discarded/orphan images that belong to deleted or merged scene IDs
  const getDiscardedImages = () => {
    const activeSceneIds = new Set(scenes.map(s => s.id));
    const rawDiscarded = sessionImageArchive.filter(item => !activeSceneIds.has(item.sceneId));
    return sanitizeArchiveArray(rawDiscarded);
  };

  // Action: Set archived image as active generatedImageUrl in a scene
  const handleActivateArchiveImage = (sceneId: string, imageUrl: string, archivedItem: ArchivedImage) => {
    handleUpdateScene(sceneId, {
      generatedImageUrl: imageUrl,
      prompt: archivedItem.prompt,
      description: archivedItem.text,
      selectedModel: archivedItem.model as any,
      engineName: archivedItem.engineName,
      renderTimeSeconds: archivedItem.renderTimeSeconds
    });
    setNotification("✓ Imagem reativada com êxito como atual desta cena!");
  };

  // Action: Restore a discarded image and its narration text as a new scene
  const handleRestoreAsNewScene = (item: ArchivedImage) => {
    pushToHistory();
    const newScene: StoryboardScene = {
      id: `scene-restored-${Date.now()}`,
      text: item.text || "Segmento de narração recuperado do acervo.",
      description: "Cena restaurada da lixeira / galeria de descartadas.",
      prompt: item.prompt || "Cinematographic image of restored scene",
      sceneNumber: String(scenes.length + 1),
      generatedImageUrl: item.url,
      selectedModel: item.model as any,
      engineName: item.engineName || "Acervo",
      renderTimeSeconds: item.renderTimeSeconds,
      renderStatus: "completed"
    };
    setScenes((prev) => [...prev, newScene]);
    setNotification("✓ Cena e imagem descartadas foram restauradas com sucesso no fim do storyboard!");
  };

  // Action: Download single image from archive
  const handleDownloadArchiveImage = async (url: string, filename: string) => {
    try {
      const response = await fetch(url, { referrerPolicy: "no-referrer" });
      const blob = await response.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);
    } catch (err) {
      // Fallback if fetch is blocked or CORS issue
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  // Action: Permanently delete an image from the session archive and versions lists
  const handleDeleteArchiveImage = (url: string) => {
    pushToHistory();
    
    // 1. Remove from archive state
    setSessionImageArchive((prev) => prev.filter((item) => item.url !== url));
    
    // 2. Remove from scene imageVersions and reset generatedImageUrl if currently selected
    setScenes((prevScenes) =>
      prevScenes.map((s) => {
        let updatedVersions = (s.imageVersions || []).filter((v) => v.url !== url);
        let updatedUrl = s.generatedImageUrl;
        if (s.generatedImageUrl === url) {
          updatedUrl = updatedVersions.length > 0 ? updatedVersions[0].url : undefined;
        }
        return {
          ...s,
          generatedImageUrl: updatedUrl,
          imageVersions: updatedVersions
        };
      })
    );
    setNotification("✓ Imagem removida permanentemente do acervo.");
  };

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (persistence.busy || isImporting || recoveryCandidate) { e.preventDefault(); return; }
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;
      const isShift = e.shiftKey;

      // Detect if user is active in an input/textarea
      const activeEl = document.activeElement;
      const isInputActive = activeEl && (
        activeEl.tagName === "INPUT" ||
        activeEl.tagName === "TEXTAREA" ||
        (activeEl as HTMLElement).isContentEditable
      );

      // 1. Ctrl+Z (Undo) - Skip if typing in an input
      if (isCmdOrCtrl && e.key.toLowerCase() === "z" && !isShift) {
        if (isInputActive) return; // let browser handle input undo
        e.preventDefault();
        handleUndo();
      }

      // 2. Ctrl+Y (Redo) - Skip if typing in an input
      if (isCmdOrCtrl && e.key.toLowerCase() === "y") {
        if (isInputActive) return; // let browser handle input redo
        e.preventDefault();
        handleRedo();
      }

      // 3. Ctrl+Shift+Enter (Render active scene)
      if (isCmdOrCtrl && isShift && e.key === "Enter") {
        e.preventDefault();
        const activeId = activeStudioSceneId || focusedSceneId || (scenes.length > 0 ? scenes[0].id : null);
        if (activeId) {
          const activeScene = scenes.find(s => s.id === activeId);
          if (activeScene) {
            if (activeScene.renderStatus !== "queued" && activeScene.renderStatus !== "rendering") {
              handleUpdateScene(activeId, { renderStatus: "queued", renderError: undefined });
              const sceneIndex = scenes.findIndex(s => s.id === activeId);
              const displayNum = consecutiveNumbering 
                ? String(sceneIndex + 1).padStart(2, "0") 
                : (activeScene.sceneNumber || String(sceneIndex + 1));
              setNotification(`✓ Cena #${displayNum} adicionada à fila para renderização!`);
              setShowQueuePanel(true);
            } else {
              setNotification(`⚠ Cena já está na fila ou sendo renderizada.`);
            }
          }
        } else {
          setNotification("⚠ Nenhuma cena ativa ou selecionada para renderizar.");
        }
      }

      // Save the active document; Shift opens Save As.
      if (isCmdOrCtrl && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (isHydrating || persistence.busy) return;
        if (isShift) setSaveAsTrigger(v => v + 1);
        else void persistence.save().catch((err: any) => setError(err.message));
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [scenes, history, redoStack, activeStudioSceneId, focusedSceneId, consecutiveNumbering, exportModeOption, sessionImageArchive, projectName, stylePreference, customApiKey, persistence.busy, isImporting, isHydrating, recoveryCandidate]);

  // Restores scroll and focus position when returning from Config to Storyboard
  useEffect(() => {
    if (activeView === "storyboard" && prevViewRef.current === "config" && focusedSceneId) {
      const timer = setTimeout(() => {
        const el = document.getElementById(`scene-card-${focusedSceneId}`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          
          // Flash-highlight effect: trigger temporary border glow
          el.classList.remove("ring-2", "ring-[#D4AF37]/50");
          el.classList.add("ring-2", "ring-[#D4AF37]", "shadow-[0_0_25px_rgba(212,175,55,0.3)]");
          setTimeout(() => {
            el.classList.remove("ring-[#D4AF37]", "shadow-[0_0_25px_rgba(212,175,55,0.3)]");
            el.classList.add("ring-[#D4AF37]/50");
          }, 1500);
        }
      }, 350); // Generous timeout for smooth layout transition
      return () => clearTimeout(timer);
    }
    prevViewRef.current = activeView;
  }, [activeView, focusedSceneId]);

  return (
    <div className="min-h-screen bg-[#0F0F0F] text-[#E0D8D0] flex flex-col font-sans selection:bg-[#D4AF37]/30 selection:text-white">
      
      {persistence.busy && (
        <div className="fixed inset-0 z-[1000000] flex items-center justify-center bg-black/80 backdrop-blur-sm animate-fadeIn" role="status">
          <div className="bg-[#121212] border border-[#D4AF37]/50 rounded-xl px-6 py-5 shadow-2xl flex items-center gap-4 animate-scaleUp">
            <div className="w-8 h-8 border-2 border-[#D4AF37]/20 border-t-[#D4AF37] rounded-full animate-spin shrink-0" />
            <div className="flex flex-col">
              <span className="text-sm font-serif tracking-wider uppercase text-[#D4AF37] font-semibold">Operação em Andamento</span>
              <span className="text-xs text-slate-300 font-sans">Aguarde a conclusão da operação do projeto…</span>
            </div>
          </div>
        </div>
      )}
      {persistence.failure && (
        <div role="alert" className="sticky top-0 z-[60] bg-[#1a0c0e] border-b border-rose-900/60 px-4 py-2.5 text-xs sm:text-sm text-rose-200 flex flex-wrap items-center justify-between gap-3 shadow-xl backdrop-blur-md">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
            <span className="font-mono text-rose-400 uppercase text-[11px] tracking-wider font-bold">Aviso de Salvamento:</span>
            <span className="font-sans text-rose-100">{persistence.failure}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="px-3 py-1 bg-rose-950/80 hover:bg-rose-900 border border-rose-700/60 text-white rounded text-[10px] uppercase font-mono tracking-wider transition-all cursor-pointer"
              onClick={() => void persistence.save().catch(() => {})}
            >
              Tentar novamente
            </button>
            <button
              type="button"
              className="px-3 py-1 bg-zinc-900 hover:bg-zinc-800 border border-[#D4AF37]/50 text-[#D4AF37] hover:text-white rounded text-[10px] uppercase font-mono tracking-wider transition-all cursor-pointer"
              onClick={() => setSaveAsTrigger(v => v + 1)}
            >
              Salvar como
            </button>
          </div>
        </div>
      )}
      {recoveryCandidate && (
        <div className="fixed inset-0 z-[99998] flex items-center justify-center bg-black/85 backdrop-blur-md p-4 sm:p-6 animate-fadeIn">
          <div role="dialog" aria-modal="true" className="bg-[#121212] border border-[#D4AF37]/45 rounded-xl max-w-lg w-full p-6 shadow-2xl relative flex flex-col space-y-4 text-center animate-scaleUp">
            <div className="w-12 h-12 rounded-full bg-[#D4AF37]/10 border border-[#D4AF37]/30 flex items-center justify-center text-[#D4AF37] mx-auto">
              <FileText size={22} />
            </div>
            
            <h3 className="text-sm sm:text-base font-serif tracking-widest uppercase text-white font-semibold">
              Rascunho Local Diferente do Disco
            </h3>
            
            <p className="text-xs text-slate-300 leading-relaxed font-sans text-left bg-zinc-900/80 p-3.5 rounded-lg border border-zinc-800/80">
              O navegador guardou um rascunho temporário que pode ter ficado pendente antes do último salvamento. Compare as duas versões abaixo antes de escolher:
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left text-[11px] font-mono">
              <div className="bg-emerald-950/25 border border-emerald-700/40 rounded-lg p-3 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-emerald-400 font-bold">Versão no Disco (Atual)</div>
                <div className="text-white truncate" title={recoveryCandidate.diskProjectName || projectName}>
                  {recoveryCandidate.diskProjectName || projectName || "Projeto atual"}
                </div>
                {recoveryCandidate.diskScenesCount !== undefined && (
                  <div className="text-slate-300">
                    {recoveryCandidate.diskScenesCount} cenas • {recoveryCandidate.diskImagesCount ?? 0} com imagem
                  </div>
                )}
                {recoveryCandidate.diskUpdatedAt && (
                  <div className="text-slate-400 text-[10px]">
                    Salvo: {new Date(recoveryCandidate.diskUpdatedAt).toLocaleString()}
                  </div>
                )}
              </div>

              <div className="bg-amber-950/25 border border-[#D4AF37]/40 rounded-lg p-3 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-[#D4AF37] font-bold">Rascunho do Navegador</div>
                <div className="text-white truncate" title={recoveryCandidate.draftProjectName}>
                  {recoveryCandidate.draftProjectName || "Rascunho"}
                </div>
                <div className="text-slate-300">
                  {recoveryCandidate.draftScenesCount ?? (recoveryCandidate.state?.scenes?.length || 0)} cenas • {recoveryCandidate.draftImagesCount ?? 0} com imagem
                </div>
                {recoveryCandidate.savedAt && (
                  <div className="text-slate-400 text-[10px]">
                    Capturado: {new Date(recoveryCandidate.savedAt).toLocaleString()}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <button
                type="button"
                className="flex-1 py-2.5 px-4 bg-[#D4AF37] hover:bg-[#c49f30] text-black font-semibold text-xs uppercase tracking-wider font-mono rounded shadow transition-all cursor-pointer"
                onClick={async () => {
                  await persistence.discardDraft(recoveryCandidate.draftKey);
                  setRecoveryCandidate(null);
                }}
              >
                Continuar com a versão do disco
              </button>
              <button
                type="button"
                className="flex-1 py-2.5 px-4 border border-zinc-700 hover:border-[#D4AF37]/60 bg-zinc-900/60 hover:bg-zinc-800 text-slate-300 hover:text-white text-xs uppercase tracking-wider font-mono rounded transition-all cursor-pointer"
                onClick={async () => {
                  try {
                    const result = await persistence.recoverDraft(recoveryCandidate.state, recoveryCandidate.draftKey);
                    await applyLoadedDocument(result);
                    setRecoveryCandidate(null);
                    setNotification("✓ Rascunho recuperado com sucesso em novo arquivo!");
                  } catch (err: any) {
                    setError(err.message);
                  }
                }}
              >
                Recuperar rascunho em novo arquivo
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Upper Fixed Sticky Panel Container */}
      <div className="sticky top-0 z-50 flex flex-col bg-[#0F0F0F] shadow-md border-b border-[#D4AF37]/25 divide-y divide-zinc-900/80">
        
        {/* Premium Header Section */}
        <header className="py-3 px-4 sm:px-8 bg-[#0F0F0F] shrink-0 flex flex-wrap lg:flex-nowrap items-center justify-between gap-4">
          
          {/* LEFT GROUP: Brand, New/Open/Save, Active Project, Server Folder, AutoSave */}
          <div className="flex items-center flex-wrap sm:flex-nowrap gap-4">
            {/* App Brand */}
            <div className="flex flex-col">
              <h1 className="text-xl sm:text-2xl tracking-widest uppercase font-light text-[#D4AF37] font-serif">
                DiárioMaker
              </h1>
              
              {/* Below DiárioMaker: +Novo | Abrir... | Salvar */}
              <div className="flex items-center gap-1.5 mt-1 select-none">
                <button
                  type="button"
                  onClick={() => {
                    const todayYmd = getTodayDateYmd();
                    setNewProjectDate(todayYmd);
                    setNewProjectBaseDir("");
                    setNewProjectScript("");
                    setNewProjectAudioFile(null);
                    setNewProjectAudioFileName(undefined);
                    setNewProjectAudioPath(undefined);
                    if (newProjectAudioInputRef.current) newProjectAudioInputRef.current.value = "";
                    setNewProjectStyle("auto");
                    setNewProjectStyleRefImage(undefined);
                    setNewProjectEngine(useOpenAiForPrompts && openAiKey ? "openai" : "gemini");
                    setNewProjectModalError(null);
                    setShowNewProjectModal(true);
                  }}
                  className="text-[10px] uppercase tracking-wider font-mono font-bold text-slate-400 hover:text-[#D4AF37] cursor-pointer flex items-center gap-1 transition-all bg-transparent border-none p-0"
                  title="Iniciar um novo projeto configurando a Data e o Roteiro"
                >
                  <Plus size={10} className="text-[#D4AF37]/70" />
                  <span>Novo</span>
                </button>

                <span className="text-zinc-700 text-[10px] select-none">|</span>

                <ProjectOpenMenu
                  disabled={isImporting || persistence.busy}
                  onOpen={handleOpenNativeProject}
                  onImport={handleLoadProject}
                />

                <span className="text-zinc-700 text-[10px] select-none">|</span>

                <ProjectSaveMenu
                  disabled={isHydrating || isImporting || hasActiveJobs || !!recoveryCandidate}
                  busy={persistence.busy}
                  name={persistence.location?.name || projectName || "meu-projeto"}
                  openSaveAsTrigger={saveAsTrigger}
                  onExportPackage={handleSaveProject}
                  onSave={async () => {
                    const res = await persistence.save();
                    setNotification(`✓ Projeto salvo às ${new Date(res.updatedAt).toLocaleTimeString()}`);
                  }}
                  onSaveAs={async (newName: string) => {
                    requireIdle(); setIsImporting(true);
                    try {
                    const res = await persistence.saveAs(newName);
                    await applyLoadedDocument(res);
                    setNotification(`✓ Projeto salvo como "${res.location.name}"`);
                    } finally { setIsImporting(false); }
                  }}
                  onTransfer={async (mode: "move" | "copy") => {
                    requireIdle(); setIsImporting(true);
                    try {
                    const res = await persistence.transfer(mode);
                    if (res) {
                      if (mode === "move") {
                        await applyLoadedDocument(res);
                      }
                      setNotification(res.warning || `✓ Projeto ${mode === "move" ? "movido" : "copiado"} com sucesso para "${res.location.root}"`);
                    }
                    } finally { setIsImporting(false); }
                  }}
                />
              </div>
            </div>

            {/* Projeto Ativo Panel */}
            <div className="flex flex-col border-l border-zinc-800 pl-4 py-0.5 justify-center">
              <span className="text-[8px] uppercase tracking-wider text-zinc-500 font-mono font-bold block mb-0.5">Projeto Ativo</span>
              <button
                type="button"
                onClick={() => setSaveAsTrigger(prev => prev + 1)}
                className="flex items-center gap-1.5 cursor-pointer group bg-transparent border-none p-0 text-left"
                title="Clique para renomear ou Salvar Como uma nova versão do projeto"
              >
                <span className="text-[13px] text-white font-mono font-bold truncate max-w-[130px] sm:max-w-[170px] group-hover:text-[#D4AF37] transition-colors">
                  {persistence.location?.name || projectName || "meu-projeto"}
                </span>
                <Edit3 size={11} className="text-zinc-500 group-hover:text-[#D4AF37] transition-colors shrink-0" />
              </button>

              {/* Below Projeto Ativo: Pasta do projeto (Servidor) and AutoSave with Undo/Redo above it */}
              <div className="flex items-center gap-2 mt-1 text-[9px] font-mono">
                <div className="flex items-center gap-1">
                  <span className="text-[#D4AF37] font-bold text-[8px] uppercase tracking-wider">Pasta:</span>
                  <span
                    className="text-[10px] text-stone-200 font-mono px-0.5 pb-0.5 max-w-[80px] sm:max-w-[110px] truncate select-all font-semibold"
                    title={persistence.location?.root || (projectFolder ? (/^[a-zA-Z]:[\\/]/.test(projectFolder) || projectFolder.startsWith("/") ? projectFolder : `projects/${projectFolder}`) : "Ainda não salvo")}
                  >
                    {persistence.location?.root || (projectFolder ? (/^[a-zA-Z]:[\\/]/.test(projectFolder) || projectFolder.startsWith("/") ? projectFolder : `projects/${projectFolder}`) : "Ainda não salvo")}
                  </span>
                  <button
                    type="button"
                    onClick={handleRevealProjectFolder}
                    className="p-0.5 text-zinc-400 hover:text-[#D4AF37] transition-colors cursor-pointer"
                    title="Revelar pasta do projeto no Windows Explorer"
                  >
                    <FolderOpen size={11} />
                  </button>
                </div>

                <span className="text-zinc-700">|</span>

                <div className="flex flex-col gap-0.5">
                  {/* UNDO / REDO BUTTONS MOVED DIRECTLY ABOVE AUTOSAVE */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleUndo}
                      disabled={history.length === 0}
                      className={`px-1.5 py-0.5 border text-[8px] uppercase tracking-wider font-mono font-bold transition-all flex items-center gap-1 rounded ${
                        history.length === 0
                          ? "border-zinc-800/40 text-zinc-650 bg-transparent cursor-not-allowed opacity-35"
                          : "border-[#D4AF37] text-[#D4AF37] hover:bg-[#D4AF37]/10 cursor-pointer"
                      }`}
                      title="Desfazer a última ação (Undo)"
                    >
                      <Undo size={9} />
                      <span>Desfazer ({history.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleRedo}
                      disabled={redoStack.length === 0}
                      className={`p-1 border text-[8px] uppercase tracking-wider font-mono font-bold transition-all flex items-center justify-center rounded ${
                        redoStack.length === 0
                          ? "border-zinc-800/40 text-zinc-650 bg-transparent cursor-not-allowed opacity-35"
                          : "border-[#D4AF37] text-[#D4AF37] hover:bg-[#D4AF37]/10 cursor-pointer"
                      }`}
                      title={`Refazer a última ação desfeita (${redoStack.length})`}
                    >
                      <Redo size={9} />
                    </button>
                  </div>

                  <div className="flex items-center gap-1 select-none">
                    <span className="text-zinc-500">AutoSave:</span>
                    <span className={persistence.busy ? "text-amber-400 font-semibold" : "text-emerald-400 font-semibold"}>
                      {persistence.busy ? "Salvando..." : "Ativo"}
                    </span>
                    <span className="text-zinc-500 text-[8px] max-w-[120px] truncate" title={persistence.status}>
                      ({persistence.status})
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT GROUP: Actions, Scroll 7x, Queue status, Config, Gerar cenas vazias */}
          <div className="flex items-center gap-3 flex-wrap lg:flex-nowrap">
            
            {/* STACKED: Acervo de Imagens and Roteiro do Projeto */}
            <div className="flex flex-col gap-1">
              <button
                type="button"
                onClick={() => setIsGalleryOpen(true)}
                className="px-2.5 py-1 border border-[#D4AF37]/60 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[9px] uppercase tracking-wider font-mono font-bold transition-all flex items-center gap-1.5 rounded cursor-pointer"
                title="Abrir galeria do acervo de imagens do projeto"
              >
                <History size={11} />
                <span>Acervo de Imagens</span>
              </button>

              <button
                type="button"
                onClick={() => setShowScriptModal(true)}
                className="px-2.5 py-1 border border-[#D4AF37]/60 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[9px] uppercase tracking-wider font-mono font-bold transition-all flex items-center gap-1.5 rounded cursor-pointer"
                title="Visualizar ou editar o roteiro completo do projeto"
              >
                <FileText size={11} />
                <span>Roteiro do Projeto</span>
              </button>
            </div>

            <div className="h-7 w-px bg-zinc-800 hidden sm:block" />

            {/* Conectar Cenas Tool Button */}
            <button
              type="button"
              onClick={() => {
                setIsConnectionMode(!isConnectionMode);
                setSelectedSceneIdsForConnection([]);
              }}
              className={`px-3 py-1.5 border text-[10px] uppercase tracking-wider font-bold transition-all flex items-center gap-1.5 rounded cursor-pointer ${
                isConnectionMode
                  ? "bg-[#D4AF37] text-black border-[#D4AF37] hover:bg-white"
                  : "border-[#D4AF37]/60 text-[#D4AF37] hover:bg-[#D4AF37]/10"
              }`}
              title="Conectar cenas para compartilharem consistência estética"
            >
              <LinkIcon size={11} />
              <span>Conectar Cenas</span>
            </button>

            {/* Fila de Geração Button */}
            {(() => {
              const activeQueueCount = scenes.filter(
                (s) =>
                  s.renderStatus === "queued" ||
                  s.renderStatus === "rendering" ||
                  s.promptQueueStatus === "queued" ||
                  s.promptQueueStatus === "generating"
              ).length;
              const hasActiveQueue = activeQueueCount > 0;

              return (
                <button
                  type="button"
                  onClick={() => setShowQueuePanel(!showQueuePanel)}
                  className={`px-3 py-1.5 border text-[10px] uppercase tracking-wider font-mono font-bold transition-all flex items-center gap-1.5 rounded cursor-pointer ${
                    hasActiveQueue
                      ? showQueuePanel
                        ? "bg-[#D4AF37] text-black border-[#D4AF37]"
                        : "bg-amber-950/50 text-[#D4AF37] border-amber-500/60 hover:bg-amber-900/40 animate-pulse shadow-[0_0_10px_rgba(212,175,55,0.2)]"
                      : showQueuePanel
                        ? "bg-zinc-800 text-zinc-200 border-zinc-700"
                        : "border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700 bg-zinc-900/40"
                  }`}
                  title="Abrir/Fechar painel de acompanhamento da fila de geração"
                >
                  {hasActiveQueue ? (
                    <Loader2 className="animate-spin text-current" size={11} />
                  ) : (
                    <Sparkles size={11} className="text-[#D4AF37]/80" />
                  )}
                  <span>
                    Fila{hasActiveQueue ? `: ${activeQueueCount} Ativa` : " (0)"}
                  </span>
                  <span className="text-[8px]">{showQueuePanel ? "▲" : "▼"}</span>
                </button>
              );
            })()}

            <div className="h-7 w-px bg-zinc-800 hidden lg:block" />

            {/* TOP RIGHT NAVIGATION COLUMNS: Gerar Cenas Vazias (SWAPPED TO FIRST) & Cena Ativa Counter / Configurações */}
            <div className="flex items-center gap-2 ml-auto lg:ml-0">
              
              {/* Standalone Column 1: Gerar Cenas Vazias Dropdown Menu */}
              <div className="relative" data-empty-scenes-wrapper="true">
                <button
                  type="button"
                  onClick={() => setShowEmptyScenesSubMenu(!showEmptyScenesSubMenu)}
                  className="h-11 px-3 border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 text-[10px] uppercase tracking-wider font-mono font-bold rounded-lg flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                  title="Gerenciar geração em lote e modelos para cenas vazias do projeto"
                >
                  <Sparkles size={13} />
                  <span>Gerar cenas vazias</span>
                  <span className="text-[8px] ml-0.5">{showEmptyScenesSubMenu ? "▲" : "▼"}</span>
                </button>

                {/* Clean Select-Block Configuration Dropdown Panel (matches bottom of each card) */}
                {showEmptyScenesSubMenu && (
                  <div
                    ref={emptyScenesPanelRef}
                    id="empty-scenes-dropdown"
                    data-empty-scenes-panel="true"
                    className="absolute right-0 top-full mt-1.5 z-50 bg-[#141414] border border-[#D4AF37]/50 rounded-lg p-3.5 shadow-2xl flex flex-col gap-3 min-w-[320px] sm:min-w-[430px] max-h-[calc(100vh-80px)] overflow-y-auto overscroll-contain animate-fadeIn text-left no-super-scroll"
                  >
                    <div className="flex items-center justify-between border-b border-zinc-800 pb-1.5">
                      <span className="text-[10px] font-mono uppercase tracking-widest text-[#D4AF37] font-bold flex items-center gap-1.5">
                        <Sparkles size={12} />
                        <span>Configurar Geração em Lote</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowEmptyScenesSubMenu(false)}
                        className="text-zinc-500 hover:text-white text-xs font-bold px-1 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>

                    {/* 2x2 Select Blocks Grid (same interface as bottom of each card) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-[#101010] p-2.5 rounded border border-[#2b2b2b]">
                      {/* Block 1: Estilo de Imagem */}
                      <div className="space-y-1">
                        <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                          Estilo de Imagem (Cartelas)
                        </label>
                        <select
                          value={batchSelectedStyle}
                          onChange={(e) => {
                            const val = e.target.value;
                            setBatchSelectedStyle(val);
                            setLocalStorageItemSafely("ethos_batch_selected_style", val);
                          }}
                          className="w-full bg-[#050505] border border-[#333] hover:border-[#555] rounded px-2 py-1.5 text-xs text-[#E0D8D0] focus:outline-none focus:border-[#D4AF37]/50 cursor-pointer"
                          title="Define o estilo artístico a aplicar nas cenas geradas ou em todas as cartelas"
                        >
                          <option value="keep">Manter estilo de cada cartela</option>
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

                      {/* Block 2: Modelo de IA (Prompt) */}
                      <div className="space-y-1">
                        <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                          Modelo de IA (Prompt)
                        </label>
                        <select
                          value={batchSelectedPromptModel}
                          onChange={(e) => updateBatchPromptModel(e.target.value)}
                          className="w-full bg-[#050505] border border-[#333] hover:border-[#555] rounded px-2 py-1.5 text-xs text-[#E0D8D0] focus:outline-none focus:border-[#D4AF37]/50 cursor-pointer truncate"
                          title={`Modelo de texto selecionado: ${batchSelectedPromptModel} | 💰 ${getModelPriceInfo(batchSelectedPromptModel).priceLabel}`}
                        >
                          {(() => {
                            const allPromptOptions = enabledPromptModels.includes(batchSelectedPromptModel)
                              ? enabledPromptModels
                              : [batchSelectedPromptModel, ...enabledPromptModels];
                            const googleModels = allPromptOptions.filter((m) => {
                              const l = m.toLowerCase();
                              return !l.startsWith("ollama:") && !l.includes("ollama") && !l.startsWith("gpt-") && !l.startsWith("o1") && !l.startsWith("o3") && !l.startsWith("openai:");
                            });
                            const openAiModels = allPromptOptions.filter((m) => {
                              const l = m.toLowerCase();
                              return l.startsWith("gpt-") || l.startsWith("o1") || l.startsWith("o3") || l.startsWith("openai:");
                            });
                            const localOllamaModels = allPromptOptions.filter((m) => {
                              const l = m.toLowerCase();
                              return l.startsWith("ollama:") || l.includes("ollama");
                            });
                            return (
                              <>
                                {googleModels.length > 0 && (
                                  <optgroup label="Google Gemini">
                                    {googleModels.map((m) => (
                                      <option key={m} value={m}>
                                        ♊ {m}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                                {openAiModels.length > 0 && (
                                  <optgroup label="OpenAI GPT">
                                    {openAiModels.map((m) => (
                                      <option key={m} value={m}>
                                        🎨 {m.replace(/^openai:/i, "")}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                                {localOllamaModels.length > 0 && (
                                  <optgroup label="Ollama Local">
                                    {localOllamaModels.map((m) => {
                                      const raw = m.replace(/^ollama:/i, "").split(":")[0];
                                      const short = raw.split("/").pop() || raw;
                                      return (
                                        <option key={m} value={m}>
                                          🦙 {short}
                                        </option>
                                      );
                                    })}
                                  </optgroup>
                                )}
                              </>
                            );
                          })()}
                        </select>
                      </div>

                      {/* Block 3: Modelo de IA (Imagem) */}
                      <div className="space-y-1">
                        <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                          Modelo de IA (Imagem)
                        </label>
                        <select
                          value={batchSelectedImageModel}
                          onChange={(e) => updateBatchImageModel(e.target.value)}
                          className="w-full bg-[#050505] border border-[#333] hover:border-[#555] rounded px-2 py-1.5 text-xs text-[#E0D8D0] focus:outline-none focus:border-[#D4AF37]/50 cursor-pointer truncate"
                          title={`Modelo de imagem selecionado: ${batchSelectedImageModel} | 💰 ${getModelPriceInfo(batchSelectedImageModel).priceLabel}`}
                        >
                          {(() => {
                            const allImgOptions = enabledImageModels.includes(batchSelectedImageModel)
                              ? enabledImageModels
                              : [batchSelectedImageModel, ...enabledImageModels];
                            const formatImgLabel = (m: string) => {
                              const lower = m.toLowerCase();
                              if (lower.startsWith("ollama:") || lower.includes("ollama")) {
                                const raw = m.replace(/^ollama:/i, "").split(":")[0];
                                return `🦙 Ollama (${raw.split("/").pop() || raw})`;
                              }
                              if (m === "nano_banana") return "🍌 Nano Banana (NB2 Lite)";
                              if (m === "nano_banana_pro") return "🍌 Nano Banana Pro (High Contrast)";
                              if (m === "nano_banana_2") return "🍌 Nano Banana 2 (Fine Art)";
                              if (m === "chatgpt_dalle3") return `🎨 OpenAI (${openAiDalleModel || "gpt-image-2"})`;
                              if (m.startsWith("openai:") || m.startsWith("gpt-image") || m.startsWith("dall-e")) {
                                return `🎨 OpenAI (${m.replace("openai:", "")})`;
                              }
                              return `♊ Google (${m})`;
                            };
                            const googleImgs = allImgOptions.filter((m) => {
                              const l = m.toLowerCase();
                              return !l.startsWith("ollama:") && !l.includes("ollama") && l !== "chatgpt_dalle3" && !l.startsWith("openai:") && !l.startsWith("gpt-image") && !l.startsWith("dall-e");
                            });
                            const openAiImgs = allImgOptions.filter((m) => {
                              const l = m.toLowerCase();
                              return l === "chatgpt_dalle3" || l.startsWith("openai:") || l.startsWith("gpt-image") || l.startsWith("dall-e");
                            });
                            const ollamaImgs = allImgOptions.filter((m) => {
                              const l = m.toLowerCase();
                              return l.startsWith("ollama:") || l.includes("ollama");
                            });
                            return (
                              <>
                                {googleImgs.length > 0 && (
                                  <optgroup label="Google / Nano Banana">
                                    {googleImgs.map((m) => (
                                      <option key={m} value={m}>
                                        {formatImgLabel(m)}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                                {openAiImgs.length > 0 && (
                                  <optgroup label="OpenAI">
                                    {openAiImgs.map((m) => (
                                      <option key={m} value={m}>
                                        {formatImgLabel(m)}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                                {ollamaImgs.length > 0 && (
                                  <optgroup label="Ollama Local">
                                    {ollamaImgs.map((m) => (
                                      <option key={m} value={m}>
                                        {formatImgLabel(m)}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                              </>
                            );
                          })()}
                        </select>
                      </div>

                      {/* Block 4: Ferramenta de Destino */}
                      <div className="space-y-1">
                        <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                          Ferramenta de Destino
                        </label>
                        <select
                          value={batchSelectedPromptTargetTool}
                          onChange={(e) => {
                            setBatchSelectedPromptTargetTool(e.target.value);
                            setLocalStorageItemSafely("ethos_batch_target_tool", e.target.value);
                          }}
                          className="w-full bg-[#050505] border border-[#333] hover:border-[#555] rounded px-2 py-1.5 text-xs text-[#E0D8D0] focus:outline-none focus:border-[#D4AF37]/50 cursor-pointer"
                        >
                          <option value="Nano Banana">Nano Banana</option>
                          <option value="Flux.2">Flux.2</option>
                          <option value="Flux.1">Flux.1</option>
                          <option value="ChatGPT">ChatGPT (Dall-E 3)</option>
                        </select>
                      </div>
                    </div>

                    {/* General Instructions (merged non-destructively with per-cell instructions) */}
                    <div className="space-y-1 bg-[#101010] p-2.5 rounded border border-[#2b2b2b]">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[9px] font-mono uppercase tracking-wider text-[#D4AF37]/85 font-bold block">
                          Instruções Globais para Geração
                        </label>
                        <span className="text-[8px] font-mono text-zinc-500">
                          Somadas às de cada célula
                        </span>
                      </div>
                      <textarea
                        value={batchGeneralInstructions}
                        onChange={(e) => {
                          setBatchGeneralInstructions(e.target.value);
                          setLocalStorageItemSafely("ethos_batch_instructions", e.target.value);
                        }}
                        placeholder="Ex: Sem letreiros, estilo realista... (preserva e combina com as instruções individuais de cada cartela)"
                        rows={2}
                        className="w-full bg-[#050505] border border-[#262626] focus:border-[#D4AF37]/45 hover:border-[#3a3a3a] text-stone-200 placeholder-stone-600 text-xs font-sans rounded px-2.5 py-1.5 focus:outline-none resize-y"
                      />
                    </div>

                    {/* Overwrite Options */}
                    <div className="space-y-1.5 bg-[#101010] p-2.5 rounded border border-[#2b2b2b]">
                      <span className="text-[9px] font-mono uppercase tracking-wider text-slate-400 block">
                        Sobrescrever Cenas Cheias (Ignorar Vazio)
                      </span>
                      <div className="flex items-center gap-4 text-[10px] font-mono text-zinc-300">
                        <label className="flex items-center gap-1.5 cursor-pointer hover:text-white transition-colors">
                          <input
                            type="checkbox"
                            checked={batchForceGeneratePrompts}
                            onChange={(e) => {
                              setBatchForceGeneratePrompts(e.target.checked);
                              setLocalStorageItemSafely("ethos_batch_force_prompts", e.target.checked ? "true" : "false");
                            }}
                            className="accent-[#D4AF37]"
                          />
                          <span>Gerar Prompts</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer hover:text-white transition-colors">
                          <input
                            type="checkbox"
                            checked={batchForceGenerateImages}
                            onChange={(e) => {
                              setBatchForceGenerateImages(e.target.checked);
                              setLocalStorageItemSafely("ethos_batch_force_images", e.target.checked ? "true" : "false");
                            }}
                            className="accent-[#D4AF37]"
                          />
                          <span>Gerar Imagens</span>
                        </label>
                      </div>
                    </div>

                    {/* Middle Action Button: Aplicar Padrão a Todas Cartelas */}
                    <button
                      type="button"
                      onClick={() => {
                        handleApplyBatchModelsToAllScenes();
                      }}
                      className="w-full py-2 px-2 bg-gradient-to-r from-amber-500/20 to-[#D4AF37]/20 hover:from-amber-500 hover:to-[#D4AF37] hover:text-black text-[#D4AF37] border border-[#D4AF37]/60 text-[9px] uppercase tracking-wider font-mono font-bold rounded flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md"
                      title="Aplica o Estilo de Imagem, Modelos, Ferramenta e Instruções Globais a TODAS as cartelas do projeto (preservando as instruções individuais)"
                    >
                      <CheckCircle2 size={12} />
                      <span>Aplicar Padrão a Todas Cartelas</span>
                    </button>

                    {/* Lower Action Buttons: 3 Main Execution Buttons */}
                    <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-zinc-800">
                      <button
                        type="button"
                        onClick={() => {
                          handleGenerateAllEmptyPromptsOnly(batchSelectedPromptModel);
                          setShowEmptyScenesSubMenu(false);
                        }}
                        className="py-2 px-1 bg-amber-500/10 hover:bg-amber-500 hover:text-black text-amber-400 border border-amber-500/30 text-[9px] uppercase tracking-wider font-mono font-bold rounded flex items-center justify-center gap-1 transition-all cursor-pointer"
                        title="Gera os prompts das cenas vazias usando o modelo de prompt selecionado"
                      >
                        <Edit3 size={11} />
                        <span>Prompts</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          handleQueueAllPendingImages(batchSelectedImageModel);
                          setShowEmptyScenesSubMenu(false);
                        }}
                        className="py-2 px-1 bg-amber-950/40 hover:bg-amber-500 hover:text-black text-amber-300 border border-amber-800/50 text-[9px] uppercase tracking-wider font-mono font-bold rounded flex items-center justify-center gap-1 transition-all cursor-pointer"
                        title="Gera as imagens das cenas vazias usando o modelo de imagem selecionado"
                      >
                        <Image size={11} />
                        <span>Imagens</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          handleGenerateAllEmptyPromptsAndImages(batchSelectedPromptModel, batchSelectedImageModel);
                          setShowEmptyScenesSubMenu(false);
                        }}
                        className="py-2 px-1 bg-[#D4AF37]/15 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] border border-[#D4AF37]/40 text-[9px] uppercase tracking-wider font-mono font-bold rounded flex items-center justify-center gap-1 transition-all cursor-pointer"
                        title="Gera os prompts e depois enfileira as imagens com os dois modelos selecionados"
                      >
                        <Sparkles size={11} />
                        <span>Prpt+Img</span>
                      </button>
                    </div>

                  </div>
                )}
              </div>

              <div className="h-7 w-px bg-zinc-800 hidden lg:block" />

              {/* Cena Ativa Counter (SWAPPED TO AFTER GERAR CENAS VAZIAS) */}
              <div className="flex flex-col h-full justify-between shrink-0">
                <span className="text-[7px] uppercase tracking-wider text-zinc-500 font-mono font-bold block mb-0.5 whitespace-nowrap">Cena Ativa</span>
                <div 
                  className="h-11 px-3 rounded-lg bg-zinc-950/70 border border-zinc-800/80 flex items-center justify-center gap-2 min-w-[115px] sm:min-w-[135px] whitespace-nowrap shrink-0 shadow-inner"
                  title={scenes.length > 0 ? `Cena: ${sceneDisplayNumber(scenes[activeSceneIndex], activeSceneIndex, consecutiveNumbering)} | Ordem: ${activeSceneIndex + 1} de ${scenes.length}` : undefined}
                >
                  <span className="text-lg sm:text-xl font-mono font-black text-[#D4AF37] tracking-tight">
                    {scenes.length > 0 
                      ? (sceneDisplayNumber(scenes[activeSceneIndex], activeSceneIndex, consecutiveNumbering)) 
                      : "00"}
                  </span>
                  {scenes.length > 0 && (
                    <div className="flex flex-col items-center justify-center leading-none px-1.5 py-0.5 bg-black/60 rounded border border-zinc-800/90 font-mono select-none">
                      <span className="text-[10px] font-mono font-bold text-zinc-200 leading-tight">
                        {activeSceneIndex + 1}
                      </span>
                      <div className="w-full h-px bg-zinc-700 my-0.5" />
                      <span className="text-[9px] font-mono font-semibold text-zinc-400 leading-tight">
                        {scenes.length}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Standalone Column 2: Square Icon-Only Configurações / Storyboard Button */}
              <button
                type="button"
                onClick={() => setActiveView(activeView === "storyboard" ? "config" : "storyboard")}
                className="w-11 h-11 border border-[#D4AF37] bg-[#D4AF37]/15 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] rounded-lg transition-all cursor-pointer shadow-[0_0_12px_rgba(212,175,55,0.15)] flex items-center justify-center font-mono font-bold"
                title={activeView === "config" ? "Storyboard" : "Configurações"}
              >
                {activeView === "config" ? (
                  <Film size={18} />
                ) : (
                  <Settings size={18} />
                )}
              </button>

            </div>

          </div>
        </header>

      {/* Render Queue Panel inside sticky bar */}
      {showQueuePanel && (
        <div className="bg-[#121212] px-6 sm:px-10 py-3 text-xs animate-slideDown shadow-lg shrink-0 border-t border-[#222]">
          <div className="max-w-[1600px] mx-auto flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Loader2 className={`animate-spin ${scenes.some(s => s.renderStatus === "queued" || s.renderStatus === "rendering" || s.promptQueueStatus === "queued" || s.promptQueueStatus === "generating") ? "text-[#D4AF37]" : "text-zinc-600"}`} size={14} />
              <span className="font-mono text-[10px] uppercase tracking-wider font-bold text-[#D4AF37]">
                Acompanhamento da Fila ({scenes.filter(s => s.renderStatus === "queued" || s.renderStatus === "rendering" || s.promptQueueStatus === "queued" || s.promptQueueStatus === "generating").length} tarefas em processamento)
              </span>
            </div>
            
            {scenes.some(s => s.renderStatus === "queued" || s.renderStatus === "rendering" || s.promptQueueStatus === "queued" || s.promptQueueStatus === "generating") ? (
              <div className="flex flex-wrap items-center gap-2 max-h-24 overflow-y-auto pr-2">
                {/* Prompts in queue */}
                {scenes
                  .filter(s => s.promptQueueStatus === "queued" || s.promptQueueStatus === "generating")
                  .map((scene) => {
                    const sceneIndex = scenes.findIndex(sc => sc.id === scene.id);
                    return (
                      <div 
                        key={`prompt-${scene.id}`} 
                        className="bg-black/80 border border-blue-900/40 rounded px-2.5 py-1 flex items-center gap-3 font-mono text-[10px] animate-fadeIn animate-pulse"
                      >
                        <span className="text-blue-400 font-bold">PROMPT #{sceneIndex + 1}</span>
                        <span className={`text-[9px] uppercase font-bold px-1 rounded ${
                          scene.promptQueueStatus === "generating" ? "bg-blue-500/15 text-blue-400" : "bg-zinc-800 text-zinc-400"
                        }`}>
                          {scene.promptQueueStatus === "generating" ? "Concluindo" : "Fila"}
                        </span>
                        {scene.promptQueueStatus === "queued" && (
                          <button
                            type="button"
                            onClick={() => handleCancelPromptQueue(scene.id)}
                            className="text-rose-400 hover:text-rose-300 hover:underline transition-all uppercase tracking-wider font-bold text-[8px] cursor-pointer font-mono"
                            title="Remover esta cena da fila de prompts"
                          >
                            [Cancelar]
                          </button>
                        )}
                      </div>
                    );
                  })}

                {/* Images in queue */}
                {scenes
                  .filter(s => s.renderStatus === "queued" || s.renderStatus === "rendering")
                  .map((scene) => {
                    const sceneIndex = scenes.findIndex(sc => sc.id === scene.id);
                    return (
                      <div 
                        key={`image-${scene.id}`} 
                        className="bg-black/80 border border-[#2b2b2b] rounded px-2.5 py-1 flex items-center gap-3 font-mono text-[10px] animate-fadeIn"
                      >
                        <span className="text-zinc-400 font-bold">CENA #{sceneIndex + 1}</span>
                        <span className={`text-[9px] uppercase font-bold px-1 rounded ${
                          scene.renderStatus === "rendering" ? "bg-amber-500/15 text-amber-400" : "bg-zinc-800 text-zinc-400"
                        }`}>
                          {scene.renderStatus === "rendering" ? "Concluindo" : "Fila"}
                        </span>
                        {scene.renderStatus === "queued" && (
                          <button
                            type="button"
                            onClick={() => handleCancelRender(scene.id)}
                            className="text-rose-400 hover:text-rose-300 hover:underline transition-all uppercase tracking-wider font-bold text-[8px] cursor-pointer font-mono"
                            title="Remover esta cena da fila de renderização"
                          >
                            [Cancelar]
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
            ) : (
              <span className="text-zinc-500 font-mono text-[10px]">
                Nenhum prompt ou imagem na fila no momento.
              </span>
            )}

            {scenes.some(s => s.renderStatus === "queued" || s.promptQueueStatus === "queued" || (s.promptQueueStatus === "generating" && s.generateImageAfterPrompt)) && (
              <button
                type="button"
                onClick={handleCancelPendingQueue}
                className="text-[9px] uppercase tracking-wider font-mono font-bold px-3 py-1 bg-rose-950/45 hover:bg-rose-900 border border-rose-900/40 hover:border-rose-700 text-rose-300 rounded cursor-pointer transition-all"
                title="Cancela apenas os itens aguardando na fila e permite concluir a operação já iniciada"
              >
                Cancelar Fila
              </button>
            )}
          </div>
        </div>
      )}

      {/* Aesthetic Connection Control Center inside sticky bar */}
      {isConnectionMode && (
        <div className="bg-[#121212] px-6 sm:px-10 py-4.5 space-y-4 shadow-2xl animate-slideDown shrink-0 text-left border-t border-zinc-900">
          <div className="max-w-[1600px] mx-auto space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-zinc-800 pb-2.5">
              <div className="flex items-center gap-2">
                <LinkIcon size={15} className="text-[#D4AF37] animate-pulse" />
                <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#E0D8D0]">
                  Painel de Conectar Cenas & Sequencial de Personagem
                </span>
              </div>
              <span className="text-[10px] font-mono text-stone-500">
                Selecione 2 ou mais cenas clicando nos círculos de seleção à esquerda de cada cena
              </span>
            </div>

            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              {/* Select Connection Group option */}
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-[10px] uppercase font-mono tracking-wider text-stone-400">Grupo Cromático:</span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {connectionGroups.map((group) => {
                    const isGroupSelected = selectedConnectionGroupId === group.id;
                    return (
                      <button
                        key={group.id}
                        type="button"
                        onClick={() => setSelectedConnectionGroupId(group.id)}
                        className="px-3 py-1 rounded text-[10px] uppercase font-mono font-bold transition-all flex items-center gap-2 border cursor-pointer"
                        style={{
                          backgroundColor: isGroupSelected ? `${group.color}20` : "#161616",
                          color: isGroupSelected ? "#fff" : "#a8a29e",
                          borderColor: isGroupSelected ? group.color : "#2d2d2d",
                        }}
                      >
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: group.color }}></span>
                        <span>{group.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Actions buttons */}
              <div className="flex items-center gap-2">
                {/* Confirm Link */}
                <button
                  type="button"
                  disabled={selectedSceneIdsForConnection.length < 2}
                  onClick={handleConfirmConnection}
                  className={`px-3 py-1.5 rounded text-[10px] uppercase font-mono font-bold transition-all flex items-center gap-1.5 border ${
                    selectedSceneIdsForConnection.length >= 2
                      ? "bg-[#D4AF37] text-black border-[#D4AF37] hover:bg-white cursor-pointer shadow-[0_0_15px_rgba(212,175,55,0.15)]"
                      : "bg-zinc-800/20 text-zinc-650 border-zinc-850 cursor-not-allowed"
                  }`}
                  title="Ligar e sincronizar as cenas selecionadas para compartilharem diretrizes estéticas"
                >
                  <Check size={12} />
                  <span>Conectar Cenas ({selectedSceneIdsForConnection.length})</span>
                </button>

                {/* Clear selection / Remove connection */}
                <button
                  type="button"
                  disabled={selectedSceneIdsForConnection.length === 0}
                  onClick={handleRemoveConnection}
                  className={`px-3 py-1.5 rounded text-[10px] uppercase font-mono font-bold transition-all flex items-center gap-1.5 border ${
                    selectedSceneIdsForConnection.length > 0
                      ? "bg-rose-950/25 text-rose-400 border-rose-900/30 hover:bg-rose-900 hover:text-white cursor-pointer"
                      : "bg-zinc-850/10 text-zinc-600 border-transparent cursor-not-allowed"
                  }`}
                  title="Desvincular todas as cenas selecionadas para que fiquem independentes"
                >
                  <Unlink size={12} />
                  <span>Desvincular</span>
                </button>

                {/* Exit/Cancel */}
                <button
                  type="button"
                  onClick={() => {
                    setIsConnectionMode(false);
                    setSelectedSceneIdsForConnection([]);
                  }}
                  className="px-2.5 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-zinc-700 text-stone-400 hover:text-white rounded text-[10px] uppercase font-mono font-bold cursor-pointer transition-all"
                >
                  Sair
                </button>
              </div>
            </div>

            <div className="text-[10px] leading-relaxed text-stone-400 font-sans italic bg-stone-950/40 p-3 rounded border border-zinc-850">
              💡 <strong>Garantia de Consistência Narrativa:</strong> Ao conectar cenas em um grupo, as referências de imagem (se houver), os prompts e descrições são automaticamente injetados no sistema do Diretor de Arte AI. Quando você for refinar ou geração de imagens de uma cena do grupo, a IA saberá do visual das outras cenas vinculadas, mantendo o mesmo ator, roupas, iluminação e estilo artístico.
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Main Workplace Layout */}
      <main ref={mainScrollRef} className="flex-1 w-full mx-auto p-4 sm:p-8 overflow-y-auto">
        {activeView === "config" ? (
          /* Second Page: Configuration & New Script Input */
          <div className="max-w-5xl mx-auto w-full grid grid-cols-1 md:grid-cols-12 gap-8 py-4 animate-fadeIn">
            {/* Left Hand: Consolidated AI APIs Panel */}
            <div className="md:col-span-6 space-y-6">
              {/* Unified AI Connections & API Panel */}
              <div className="bg-[#161616] border border-[#333] rounded-lg p-5 space-y-5">
                <div className="flex items-center gap-2 border-b border-[#333] pb-3 justify-between">
                  <div className="flex items-center gap-2">
                    <Sparkles size={14} className="text-[#D4AF37]" />
                    <h3 className="text-xs font-mono font-bold tracking-widest uppercase text-[#D4AF37]">
                      Conexões e APIs de IA
                    </h3>
                  </div>
                  <span className="text-[9px] uppercase font-mono text-stone-500 font-bold">Painel Unificado</span>
                </div>

                {/* Sub-tabs selector */}
                <div className="grid grid-cols-3 gap-1.5 bg-[#0a0a0a] p-1 rounded border border-[#222]">
                  <button
                    type="button"
                    onClick={() => setActiveApiTab("gemini")}
                    className={`text-[10px] py-2 px-1 rounded uppercase font-mono font-bold tracking-wider transition-all cursor-pointer text-center ${
                      activeApiTab === "gemini"
                        ? "bg-[#D4AF37] text-black shadow-sm"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    Gemini
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveApiTab("chatgpt")}
                    className={`text-[10px] py-2 px-1 rounded uppercase font-mono font-bold tracking-wider transition-all cursor-pointer text-center ${
                      activeApiTab === "chatgpt"
                        ? "bg-[#D4AF37] text-black shadow-sm"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    ChatGPT
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveApiTab("ollama")}
                    className={`text-[10px] py-2 px-1 rounded uppercase font-mono font-bold tracking-wider transition-all cursor-pointer text-center ${
                      activeApiTab === "ollama"
                        ? "bg-[#D4AF37] text-black shadow-sm"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    Ollama Local
                  </button>
                </div>

                {/* Tab content */}
                <div className="space-y-4 pt-1">
                  {activeApiTab === "gemini" && (
                    <div className="space-y-4 animate-fadeIn">
                      <div className="space-y-2">
                        <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                          Chave de API Gemini
                        </label>
                        <div className="relative">
                          <input
                            type={showApiKey ? "text" : "password"}
                            value={customApiKey}
                            onChange={(e) => setCustomApiKey(e.target.value)}
                            placeholder="Cole sua API Key (AIzaSy...)"
                            className="w-full bg-[#0a0a0a] border border-[#333] rounded px-3 py-2 pr-10 text-xs font-mono text-white placeholder-zinc-650 focus:border-[#D4AF37] focus:outline-none transition-all"
                          />
                          <button
                            type="button"
                            onClick={() => setShowApiKey(!showApiKey)}
                            className="absolute right-2.5 top-2.5 text-slate-500 hover:text-white transition-colors cursor-pointer flex items-center justify-center"
                          >
                            {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>

                        <div className="flex gap-2 pt-1">
                          <a
                            href="https://aistudio.google.com/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 py-1.5 border border-[#333] bg-[#0a0a0a] hover:bg-[#111] text-center text-slate-400 hover:text-white text-[10px] uppercase tracking-wider font-mono rounded transition-all"
                          >
                            Criar chave grátis
                          </a>
                          <a
                            href="https://ai.google.dev/pricing"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 py-1.5 border border-[#333] bg-[#0a0a0a] hover:bg-[#111] text-center text-slate-400 hover:text-white text-[10px] uppercase tracking-wider font-mono rounded transition-all"
                          >
                            Modelos Gemini Preços
                          </a>
                          {customApiKey && (
                            <>
                              <button
                                type="button"
                                onClick={handleTestApiKey}
                                disabled={isTestingKey}
                                className="px-2.5 py-1.5 border border-[#D4AF37]/35 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[10px] uppercase tracking-wider font-mono rounded transition-all cursor-pointer disabled:opacity-50"
                              >
                                {isTestingKey ? "Testando..." : "Testar"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setCustomApiKey("");
                                  setKeyTestResult(null);
                                  setNotification("Chave de API removida. Usando a chave padrão do servidor.");
                                }}
                                className="px-2.5 py-1.5 border border-rose-950/40 bg-rose-950/10 hover:bg-rose-950/30 text-rose-400 text-[10px] uppercase tracking-wider font-mono rounded transition-all cursor-pointer"
                              >
                                Limpar
                              </button>
                            </>
                          )}
                        </div>

                        {customApiKey ? (
                          <div className="flex items-center gap-1.5 text-[9px] font-mono text-emerald-400 bg-emerald-950/20 border border-emerald-900/30 px-2 py-1 rounded">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                            <span>Chave ativa: Geração rodando em sua cota pessoal</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 text-[9px] font-mono text-slate-500 bg-black/20 border border-[#222] px-2 py-1 rounded">
                            <span className="w-1.5 h-1.5 rounded-full bg-slate-600"></span>
                            <span>Usando chave pública do servidor (limite compartilhado)</span>
                          </div>
                        )}

                        {keyTestResult && (
                          <div className={`text-[10px] p-2.5 rounded border font-mono leading-relaxed ${
                            keyTestResult.success 
                              ? "bg-emerald-950/25 border-emerald-500/20 text-emerald-300" 
                              : "bg-rose-950/25 border-rose-500/20 text-rose-300"
                          }`}>
                            <div className="font-bold mb-0.5">{keyTestResult.success ? "✓ Conexão Ativa" : "✗ Falha no Teste"}</div>
                            <p className="text-[9px] text-slate-300">{keyTestResult.message}</p>
                          </div>
                        )}

                        {/* Dynamic Gemini Models list */}
                        <div className="space-y-3 pt-3 border-t border-[#2b2b2b]">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] uppercase tracking-wider text-[#D4AF37] font-mono font-bold">
                              Modelos Gemini Disponíveis
                            </span>
                            <button
                              type="button"
                              onClick={() => fetchAvailableModels("gemini")}
                              disabled={geminiSearchStatus === "searching"}
                              className={`text-[9px] uppercase font-mono px-2 py-0.5 rounded border transition-all cursor-pointer disabled:opacity-50 ${
                                geminiSearchStatus === "success"
                                  ? "bg-emerald-950/40 border-emerald-900/60 text-emerald-400 font-bold"
                                  : geminiSearchStatus === "error"
                                  ? "bg-rose-950/40 border-rose-900/60 text-rose-400 font-bold"
                                  : "border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700"
                              }`}
                            >
                              {geminiSearchStatus === "searching" && "⏳ Buscando..."}
                              {geminiSearchStatus === "success" && "✓ Atualizado!"}
                              {geminiSearchStatus === "error" && "✗ Falha!"}
                              {geminiSearchStatus === "idle" && "🔎 Buscar Online"}
                            </button>
                          </div>
                          
                          <div className="space-y-2 max-h-48 overflow-y-auto bg-black/20 p-2.5 rounded border border-[#222]">
                            <div className="space-y-1">
                              <span className="text-[8px] font-mono text-slate-400 uppercase tracking-widest block font-bold">Prompt (Clique para Habilitar/Desabilitar na Interface):</span>
                              <div className="flex flex-wrap gap-1">
                                {sortByPrice(availableModels.gemini?.text && availableModels.gemini.text.length > 0 
                                  ? availableModels.gemini.text 
                                  : ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-pro", "gemini-2.5-flash", "gemini-2.5-pro", "gemini-1.5-pro"]
                                ).map((m) => {
                                  const isEnabled = enabledPromptModels.includes(m);
                                  const priceInfo = getModelPriceInfo(m);
                                  return (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() => toggleEnabledPromptModel(m)}
                                      className={`px-2 py-0.5 text-[9px] rounded font-mono border transition-all cursor-pointer select-none ${
                                        isEnabled
                                          ? "bg-[#D4AF37] text-black font-bold border-[#D4AF37]"
                                          : "bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300"
                                      }`}
                                      title={`💰 Valor: ${priceInfo.priceLabel} | 📅 Atualizado em: ${priceInfo.updatedAt}\n${isEnabled ? "Clique para desabilitar nas cartelas" : "Clique para habilitar nas cartelas"}`}
                                    >
                                      {isEnabled ? "✓ " : ""}{m}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                            <div className="space-y-1 pt-2 border-t border-[#222]">
                              <span className="text-[8px] font-mono text-slate-400 uppercase tracking-widest block font-bold">Imagem (Ordenado por preço. Hover p/ consultar):</span>
                              <div className="flex flex-wrap gap-1">
                                {[
                                  { id: "nano_banana", name: "NB2 Lite" },
                                  { id: "nano_banana_pro", name: "NB Pro" },
                                  { id: "nano_banana_2", name: "NB2" },
                                  ...sortByPrice((availableModels.gemini?.image || []).filter(m => !["nano_banana", "nano_banana_pro", "nano_banana_2"].includes(m))).map(m => ({ id: m, name: m }))
                                ].map((item) => {
                                  const isEnabled = enabledImageModels.includes(item.id);
                                  const priceInfo = getModelPriceInfo(item.id);
                                  return (
                                    <button
                                      key={item.id}
                                      type="button"
                                      onClick={() => toggleEnabledImageModel(item.id)}
                                      className={`px-2 py-0.5 text-[9px] rounded font-mono border transition-all cursor-pointer select-none ${
                                        isEnabled
                                          ? "bg-[#D4AF37] text-black font-bold border-[#D4AF37]"
                                          : "bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300"
                                      }`}
                                      title={`💰 Valor: ${priceInfo.priceLabel} | 📅 Atualizado em: ${priceInfo.updatedAt}\n${isEnabled ? "Clique para desabilitar nas cartelas" : "Clique para habilitar nas cartelas"}`}
                                    >
                                      {isEnabled ? "✓ " : ""}{item.name}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {activeApiTab === "chatgpt" && (
                    <div className="space-y-4 animate-fadeIn">
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                            Chave de API OpenAI
                          </label>
                          <div className="relative">
                            <input
                              type={showOpenAiKey ? "text" : "password"}
                              value={openAiKey}
                              onChange={(e) => setOpenAiKey(e.target.value)}
                              placeholder="Cole sua OpenAI Key (sk-proj-...)"
                              className="w-full bg-[#0a0a0a] border border-[#333] rounded px-3 py-2 pr-10 text-xs font-mono text-white placeholder-zinc-650 focus:border-[#D4AF37] focus:outline-none transition-all"
                            />
                            <button
                              type="button"
                              onClick={() => setShowOpenAiKey(!showOpenAiKey)}
                              className="absolute right-2.5 top-2.5 text-slate-500 hover:text-white transition-colors cursor-pointer flex items-center justify-center"
                            >
                              {showOpenAiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                          </div>

                          <div className="flex gap-2 pt-1">
                            <a
                              href="https://platform.openai.com/settings/proj_aX8Pr9i9WlzgjKWtcJORJSiS/limits"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex-1 py-1.5 border border-[#333] bg-[#0a0a0a] hover:bg-[#111] text-center text-slate-400 hover:text-white text-[10px] uppercase tracking-wider font-mono rounded transition-all"
                            >
                              Criar chave OpenAI
                            </a>
                            <a
                              href="https://openai.com/api/pricing/"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex-1 py-1.5 border border-[#333] bg-[#0a0a0a] hover:bg-[#111] text-center text-slate-400 hover:text-white text-[10px] uppercase tracking-wider font-mono rounded transition-all"
                            >
                              OpenAI preços
                            </a>
                            {openAiKey && (
                              <>
                                <button
                                  type="button"
                                  onClick={handleTestOpenAiKey}
                                  disabled={isOpenAiTestingKey}
                                  className="px-2.5 py-1.5 border border-[#D4AF37]/35 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[10px] uppercase tracking-wider font-mono rounded transition-all cursor-pointer disabled:opacity-50"
                                >
                                  {isOpenAiTestingKey ? "Testando..." : "Testar"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenAiKey("");
                                    setOpenAiKeyTestResult(null);
                                    setNotification("Integração OpenAI removida.");
                                  }}
                                  className="px-2.5 py-1.5 border border-rose-950/40 bg-rose-950/10 hover:bg-rose-950/30 text-rose-400 text-[10px] uppercase tracking-wider font-mono rounded transition-all cursor-pointer"
                                >
                                  Limpar
                                </button>
                              </>
                            )}
                          </div>

                          {openAiKey ? (
                            <div className="flex items-center gap-1.5 text-[9px] font-mono text-emerald-400 bg-emerald-950/20 border border-emerald-900/30 px-2 py-1 rounded mt-2">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                              <span>OpenAI Ativo</span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 text-[9px] font-mono text-slate-500 bg-black/20 border border-[#222] px-2 py-1 rounded mt-2">
                              <span className="w-1.5 h-1.5 rounded-full bg-slate-600"></span>
                              <span>Chave OpenAI Ausente (Imagens rodando via Nano Banana)</span>
                            </div>
                          )}

                          {openAiKeyTestResult && (
                            <div className={`p-3 rounded-lg border text-[10px] font-mono leading-relaxed mt-2.5 space-y-2.5 ${openAiKeyTestResult.success ? "bg-emerald-950/20 border-emerald-800/60 text-emerald-300" : "bg-rose-950/30 border-rose-800 text-rose-300"}`}>
                              <div className="flex items-center justify-between font-bold border-b border-emerald-900/40 pb-1.5 flex-wrap gap-1">
                                <span>{openAiKeyTestResult.message}</span>
                                {openAiKeyTestResult.totalAllowed !== undefined && (
                                  <span className="bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded border border-emerald-500/30 text-[9px]">
                                    {openAiKeyTestResult.totalAllowed} modelos autorizados no projeto
                                  </span>
                                )}
                              </div>

                              {openAiKeyTestResult.success && openAiKeyTestResult.allowedImageModels && openAiKeyTestResult.allowedImageModels.length > 0 && (
                                <div className="space-y-1.5">
                                  <div className="text-[9.5px] font-bold text-[#D4AF37] uppercase tracking-wider">
                                    Geração de Imagem Liberada na sua chave ({openAiKeyTestResult.allowedImageModels.length}):
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {openAiKeyTestResult.allowedImageModels.map((m) => (
                                      <span key={m} className="px-1.5 py-0.5 bg-black/60 border border-[#D4AF37]/40 text-[#D4AF37] rounded text-[8.5px] font-mono">
                                        {m}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {openAiKeyTestResult.success && openAiKeyTestResult.allowedTextModels && openAiKeyTestResult.allowedTextModels.length > 0 && (
                                <div className="space-y-1.5">
                                  <div className="text-[9.5px] font-bold text-slate-300 uppercase tracking-wider">
                                    Modelos Conversacionais / Raciocínio ({openAiKeyTestResult.allowedTextModels.length}):
                                  </div>
                                  <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto pr-1">
                                    {openAiKeyTestResult.allowedTextModels.map((m) => (
                                      <span key={m} className="px-1.5 py-0.5 bg-zinc-900/90 border border-zinc-700/60 text-zinc-300 rounded text-[8.5px] font-mono">
                                        {m}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {openAiKeyTestResult.success && openAiKeyTestResult.missingCatalogModels && openAiKeyTestResult.missingCatalogModels.length > 0 && (
                                <div className="pt-2 border-t border-amber-900/40 space-y-2">
                                  <div className="flex items-center justify-between text-amber-300 font-bold text-[9px] uppercase tracking-wider flex-wrap gap-1">
                                    <span>⚠️ {openAiKeyTestResult.missingCatalogModels.length} modelos recomendados pendentes no seu Project Limits</span>
                                    <a
                                      href="https://platform.openai.com/settings/proj_aX8Pr9i9WlzgjKWtcJORJSiS/limits"
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="px-2 py-0.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/50 rounded transition-all text-[8px] uppercase tracking-wider cursor-pointer"
                                    >
                                      ⚙️ Liberar no OpenAI Project Limits
                                    </a>
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {openAiKeyTestResult.missingCatalogModels.map((m) => (
                                      <span key={m.id} className="px-1.5 py-0.5 bg-amber-950/30 border border-amber-800/40 text-amber-400 rounded text-[8px] font-mono" title={m.description}>
                                        {m.name} ({m.id})
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Dynamic OpenAI Models list */}
                        <div className="space-y-3 pt-3 border-t border-[#2b2b2b]">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] uppercase tracking-wider text-[#D4AF37] font-mono font-bold">
                              Modelos OpenAI Disponíveis (Ordenados por Preço)
                            </span>
                            <button
                              type="button"
                              onClick={() => fetchAvailableModels("openai")}
                              disabled={openaiSearchStatus === "searching"}
                              className={`text-[9px] uppercase font-mono px-2 py-0.5 rounded border transition-all cursor-pointer disabled:opacity-50 ${
                                openaiSearchStatus === "success"
                                  ? "bg-emerald-950/40 border-emerald-900/60 text-emerald-400 font-bold"
                                  : openaiSearchStatus === "error"
                                  ? "bg-rose-950/40 border-rose-900/60 text-rose-400 font-bold"
                                  : "border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700"
                              }`}
                            >
                              {openaiSearchStatus === "searching" && "⏳ Buscando..."}
                              {openaiSearchStatus === "success" && "✓ Atualizado!"}
                              {openaiSearchStatus === "error" && "✗ Falha!"}
                              {openaiSearchStatus === "idle" && "🔎 Buscar Online"}
                            </button>
                          </div>
                          
                          <div className="space-y-2 max-h-48 overflow-y-auto bg-black/20 p-2.5 rounded border border-[#222]">
                            <div className="space-y-1">
                              <span className="text-[8px] font-mono text-slate-400 uppercase tracking-widest block font-bold">Prompt (Clique para Habilitar/Desabilitar. Hover p/ consultar preço):</span>
                              <div className="flex flex-wrap gap-1">
                                {sortByPrice(availableModels.openai?.text && availableModels.openai.text.length > 0 
                                  ? availableModels.openai.text 
                                  : ["gpt-4o-mini", "gpt-4o", "gpt-5", "gpt-5-pro", "gpt-5-mini", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol", "o1", "o1-mini", "o3-mini"]
                                ).map((m) => {
                                  const isEnabled = enabledPromptModels.includes(m);
                                  const priceInfo = getModelPriceInfo(m);
                                  return (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() => toggleEnabledPromptModel(m)}
                                      className={`px-2 py-0.5 text-[9px] rounded font-mono border transition-all cursor-pointer select-none ${
                                        isEnabled
                                          ? "bg-[#D4AF37] text-black font-bold border-[#D4AF37]"
                                          : "bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300"
                                      }`}
                                      title={`💰 Valor: ${priceInfo.priceLabel} | 📅 Atualizado em: ${priceInfo.updatedAt}\n${isEnabled ? "Clique para desabilitar nas cartelas" : "Clique para habilitar nas cartelas"}`}
                                    >
                                      {isEnabled ? "✓ " : ""}{m}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                            <div className="space-y-1 pt-2 border-t border-[#222]">
                              <span className="text-[8px] font-mono text-slate-400 uppercase tracking-widest block font-bold">Imagem (Clique para Habilitar/Desabilitar. Hover p/ consultar preço):</span>
                              <div className="flex flex-wrap gap-1">
                                {sortByPrice(availableModels.openai?.image && availableModels.openai.image.length > 0 
                                  ? availableModels.openai.image 
                                  : ["gpt-image-2", "gpt-image-2-2026-04-21", "gpt-image-1.5", "gpt-image-1", "gpt-image-1-mini", "chatgpt-image-latest", "dall-e-3", "dall-e-2"]
                                ).map((m) => {
                                  const modelId = `openai:${m}`;
                                  const isEnabled = enabledImageModels.includes(modelId) || (m === "gpt-image-2" && enabledImageModels.includes("chatgpt_dalle3"));
                                  const priceInfo = getModelPriceInfo(m);
                                  return (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() => {
                                        setEnabledImageModels((prev) => {
                                          if (prev.includes(modelId)) {
                                            return prev.filter(x => x !== modelId && x !== "chatgpt_dalle3");
                                          } else {
                                            return [...prev, modelId];
                                          }
                                        });
                                        setOpenAiDalleModel(m);
                                        setNotification(`✓ Modelo OpenAI (${m}) ${isEnabled ? "desativado" : "ativado"} nas cartelas!`);
                                      }}
                                      className={`px-2 py-0.5 text-[9px] rounded font-mono border transition-all cursor-pointer select-none ${
                                        isEnabled
                                          ? "bg-[#D4AF37] text-black font-bold border-[#D4AF37]"
                                          : "bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300"
                                      }`}
                                      title={`💰 Valor: ${priceInfo.priceLabel} | 📅 Atualizado em: ${priceInfo.updatedAt}\n${isEnabled ? "Clique para desabilitar nas cartelas" : "Clique para habilitar nas cartelas"}`}
                                    >
                                      {isEnabled ? "✓ " : ""}OpenAI ({m})
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                            <div className="space-y-1 pt-2 border-t border-[#222]">
                              <span className="text-[8px] font-mono text-slate-400 uppercase tracking-widest block font-bold">Áudio (Modelo Padrão p/ Transcrição):</span>
                              <div className="flex flex-wrap gap-1">
                                {sortByPrice(availableModels.openai?.audio && availableModels.openai.audio.length > 0 
                                  ? availableModels.openai.audio 
                                  : ["whisper-1"]
                                ).map((m) => {
                                  const isEnabled = openAiAudioModel === m;
                                  return (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() => {
                                        setOpenAiAudioModel(m);
                                        localStorage.setItem("ethos_openai_audio_model", m);
                                        setNotification(`✓ Modelo de Áudio OpenAI padrão alterado para: ${m}`);
                                      }}
                                      className={`px-2 py-0.5 text-[9px] rounded font-mono border transition-all cursor-pointer select-none ${
                                        isEnabled
                                          ? "bg-[#D4AF37] text-black font-bold border-[#D4AF37]"
                                          : "bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300"
                                      }`}
                                    >
                                      {isEnabled ? "✓ " : ""}{m}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {activeApiTab === "ollama" && (
                    <div className="space-y-4 animate-fadeIn">
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        Gere roteiros e prompts localmente no seu computador sem depender de nuvem ou cotas de API. Conecte com qualquer modelo local ativo.
                      </p>

                      <div className="space-y-3">
                        <div className="space-y-1">
                          <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block">
                            URL da API do Ollama
                          </label>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={ollamaUrl}
                              onChange={(e) => setOllamaUrl(e.target.value)}
                              placeholder="http://localhost:11434"
                              className="flex-1 bg-[#0a0a0a] border border-[#333] rounded px-3 py-1.5 text-xs font-mono text-white focus:border-[#D4AF37] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={fetchOllamaModels}
                              disabled={isFetchingOllamaModels}
                              className="px-2.5 py-1.5 border border-[#D4AF37]/35 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[10px] uppercase tracking-wider font-mono rounded transition-all cursor-pointer disabled:opacity-50"
                            >
                              {isFetchingOllamaModels ? "Buscando..." : "🔎 Buscar Modelos"}
                            </button>
                          </div>
                        </div>

                        {/* Ollama Models Toggle Selection Section */}
                        <div className="space-y-3 pt-3 border-t border-[#2b2b2b]">
                          <span className="text-[10px] uppercase tracking-wider text-[#D4AF37] font-mono font-bold block">
                            Modelos Ollama Encontrados no PC
                          </span>
                          
                          <div className="space-y-2 max-h-48 overflow-y-auto bg-black/20 p-2.5 rounded border border-[#222]">
                            <span className="text-[8px] font-mono text-slate-400 uppercase tracking-widest block font-bold">
                              Clique para Habilitar/Desabilitar nas Cartelas:
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {(ollamaModels && ollamaModels.length > 0 ? ollamaModels : ["llama3", "mistral"]).map((m) => {
                                const keyWithPrefix = `ollama:${m}`;
                                const isEnabled = enabledPromptModels.includes(keyWithPrefix) || enabledPromptModels.includes(m);
                                return (
                                  <button
                                    key={m}
                                    type="button"
                                    onClick={() => toggleEnabledPromptModel(keyWithPrefix)}
                                    className={`px-2 py-0.5 text-[9px] rounded font-mono border transition-all cursor-pointer select-none ${
                                      isEnabled
                                        ? "bg-[#D4AF37] text-black font-bold border-[#D4AF37]"
                                        : "bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300"
                                    }`}
                                    title={isEnabled ? `Clique para desabilitar ${m} nas cartelas` : `Clique para habilitar ${m} nas cartelas`}
                                  >
                                    {isEnabled ? "✓ " : ""}{m}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="bg-black/35 p-3 rounded border border-zinc-850 space-y-1.5">
                          <span className="text-[9px] font-mono uppercase tracking-wider text-[#D4AF37] block">Como ativar o Ollama no seu PC:</span>
                          <p className="text-[10px] text-slate-400 leading-relaxed">
                            Inicie o Ollama habilitando a permissão de CORS:
                          </p>
                          <div className="text-[9px] font-mono bg-black/60 p-1.5 rounded text-stone-300 border border-[#222]">
                            OLLAMA_ORIGINS="*" ollama serve
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Estilos Artísticos Panel (Subido para abaixo de Conexões) */}
              <div className="bg-[#161616] border border-[#333] rounded-lg p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-[#333] pb-3">
                  <div className="flex items-center gap-2">
                    <Cpu size={14} className="text-[#D4AF37]" />
                    <h3 className="text-xs font-mono font-bold tracking-widest uppercase text-[#D4AF37]">
                      Estilos Artísticos
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const newId = `custom_style_${Date.now()}`;
                      const newStyle: ArtisticStyle = {
                        id: newId,
                        name: "Novo Estilo",
                        prompt: "Style: [Descreva o estilo artístico aqui]",
                        autoDetectKeywords: ""
                      };
                      setArtisticStyles([...artisticStyles, newStyle]);
                      setSelectedStyleTab(newId);
                      setNotification("✓ Novo estilo criado com sucesso!");
                    }}
                    className="px-2.5 py-1 border border-[#D4AF37]/35 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[10px] uppercase font-mono rounded transition-all cursor-pointer flex items-center gap-1"
                  >
                    <Plus size={10} />
                    <span>Novo Estilo</span>
                  </button>
                </div>

                {/* Vertical Side Tabs Layout */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 min-h-[220px]">
                  {/* Left Side: Style Tabs List */}
                  <div className="sm:col-span-4 border-r border-[#2c2c2c] pr-2 space-y-1 max-h-[260px] overflow-y-auto">
                    {artisticStyles.map((style) => (
                      <button
                        key={style.id}
                        type="button"
                        onClick={() => setSelectedStyleTab(style.id)}
                        className={`w-full text-left px-2.5 py-1.5 rounded text-[11px] font-mono transition-all truncate flex items-center justify-between cursor-pointer ${
                          (selectedStyleTab === style.id || (!selectedStyleTab && style.id === artisticStyles[0]?.id))
                            ? "bg-[#D4AF37] text-black font-bold shadow-sm"
                            : "text-stone-300 hover:bg-[#222] hover:text-white"
                        }`}
                      >
                        <span className="truncate">{style.name}</span>
                      </button>
                    ))}
                  </div>

                  {/* Right Side: Editable Panel for Selected Style */}
                  <div className="sm:col-span-8 space-y-3 pl-1">
                    {(() => {
                      const activeStyle = artisticStyles.find(s => s.id === selectedStyleTab) || artisticStyles[0];
                      if (!activeStyle) return <div className="text-xs text-zinc-500 font-mono">Nenhum estilo selecionado.</div>;

                      return (
                        <>
                          <div className="flex items-center justify-between">
                            <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono">
                              Nome do Estilo
                            </label>
                            {activeStyle.id !== "caravaggio" && activeStyle.id !== "urban_realism" && (
                              <button
                                type="button"
                                onClick={() => {
                                  const updated = artisticStyles.filter(s => s.id !== activeStyle.id);
                                  setArtisticStyles(updated);
                                  setSelectedStyleTab(updated[0]?.id || "");
                                  setNotification("Estilo removido com sucesso.");
                                }}
                                className="text-rose-400 hover:text-rose-300 text-[10px] font-mono flex items-center gap-1 cursor-pointer"
                              >
                                <Trash2 size={11} />
                                Excluir
                              </button>
                            )}
                          </div>
                          <input
                            type="text"
                            value={activeStyle.name}
                            onChange={(e) => {
                              setArtisticStyles(artisticStyles.map(s => s.id === activeStyle.id ? { ...s, name: e.target.value } : s));
                            }}
                            className="w-full bg-[#0a0a0a] border border-[#333] rounded px-2.5 py-1 text-xs font-serif text-[#D4AF37] focus:border-[#D4AF37] focus:outline-none"
                          />

                          <div>
                            <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block mb-1">
                              Prompt de Diretriz Artística
                            </label>
                            <textarea
                              rows={3}
                              value={activeStyle.prompt}
                              onChange={(e) => {
                                setArtisticStyles(artisticStyles.map(s => s.id === activeStyle.id ? { ...s, prompt: e.target.value } : s));
                              }}
                              className="w-full bg-[#0a0a0a] border border-[#333] rounded px-2.5 py-1.5 text-xs text-stone-200 focus:border-[#D4AF37] focus:outline-none font-sans leading-relaxed resize-y"
                              placeholder="Descreva as diretrizes visuais e iluminação deste estilo..."
                            />
                          </div>

                          <div>
                            <label className="text-[9px] uppercase tracking-wider text-slate-400 font-mono block mb-1">
                              Detecção Contextual / Keywords
                            </label>
                            <input
                              type="text"
                              value={activeStyle.autoDetectKeywords || ""}
                              onChange={(e) => {
                                setArtisticStyles(artisticStyles.map(s => s.id === activeStyle.id ? { ...s, autoDetectKeywords: e.target.value } : s));
                              }}
                              className="w-full bg-[#0a0a0a] border border-[#333] rounded px-2.5 py-1.5 text-xs font-mono text-stone-300 focus:border-[#D4AF37] focus:outline-none"
                              placeholder="ex: favela, cristo, iluminação dramática"
                            />
                          </div>

                          {/* Save & Restore Buttons */}
                          <div className="flex items-center justify-between pt-2 border-t border-[#222]">
                            <button
                              type="button"
                              onClick={() => {
                                try {
                                  const serialized = JSON.stringify(artisticStyles);
                                  localStorage.setItem("ethos_artistic_styles", serialized);
                                  localStorage.setItem("ethos_storyboard_artistic_styles", serialized);
                                } catch (e) {}
                                setNotification("✓ Estilos Artísticos salvos com sucesso!");
                              }}
                              className="px-3 py-1.5 bg-[#D4AF37] hover:bg-white text-black text-[10px] uppercase font-mono font-bold rounded transition-all cursor-pointer flex items-center gap-1.5"
                            >
                              <Save size={11} />
                              <span>Salvar Estilos</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                if (window.confirm("Restaurar estilos padrão de fábrica?")) {
                                  setArtisticStyles(DEFAULT_ARTISTIC_STYLES);
                                  setSelectedStyleTab(DEFAULT_ARTISTIC_STYLES[0].id);
                                  setNotification("✓ Estilos padrões restaurados.");
                                }
                              }}
                              className="text-[9px] text-stone-500 hover:text-stone-300 underline font-mono cursor-pointer"
                            >
                              Restaurar Estilos Padrão
                            </button>
                          </div>
                        </>
                      );
                    })()}
                  </div>
                </div>
              </div>
            </div>

            {/* Right Hand: Storage, Backups and Project Info Section */}
            <div className="md:col-span-6 space-y-6">
              {/* Gerenciamento de Caches Panel */}
              <div className="bg-[#161616] border border-[#333] rounded-lg p-5 space-y-4">
                <div className="flex items-center gap-2 border-b border-[#333] pb-2">
                  <HardDrive size={14} className="text-[#D4AF37]" />
                  <h3 className="text-xs font-mono font-bold tracking-widest uppercase text-[#D4AF37]">
                    Gerenciamento & Estrutura de Caches
                  </h3>
                </div>

                <p className="text-[11px] text-slate-400 leading-relaxed">
                  O <strong>DiarioMaker</strong> opera com dois níveis independentes de cache para garantir carregamento instantâneo de imagens e renderização fluida, assim como no Adobe Premiere:
                </p>

                <div className="space-y-4">
                  {/* CACHE TIPO 1: Cache Físico do Projeto no Disco */}
                  <div className="bg-[#0a0a0a] border border-zinc-800 p-3.5 rounded-lg space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <FolderOpen size={14} className="text-amber-400" />
                        <span className="text-xs font-bold text-white font-mono uppercase tracking-wide">
                          1. Cache Físico do Projeto (<code className="text-[#D4AF37]">projects/{projectFolder}/cache</code>)
                        </span>
                      </div>
                      <span className="text-[9px] font-mono text-zinc-500 bg-zinc-900 px-1.5 py-0.5 rounded border border-zinc-800">
                        Disco do PC
                      </span>
                    </div>

                    <p className="text-[10.5px] text-slate-400 leading-relaxed">
                      Pasta física isolada no seu computador. Armazena temporários de áudio transcodificados (16kHz), arquivos intermediários NLE e thumbnails gerados durante a edição do projeto. <em>Limpar este cache libera espaço em disco e não apaga suas fotos finais nem a narração.</em>
                    </p>

                    <div className="flex items-center justify-between pt-1 border-t border-zinc-900">
                      <span className="text-[9.5px] font-mono text-slate-500">
                        Caminho: <code className="text-stone-300">projects/{projectFolder}/cache/</code>
                      </span>
                      {!showConfirmClearProjectCache ? (
                        <button
                          type="button"
                          onClick={() => setShowConfirmClearProjectCache(true)}
                          className="px-2.5 py-1 bg-amber-950/30 hover:bg-amber-900 border border-amber-800/60 text-amber-300 text-[9.5px] font-mono font-bold uppercase tracking-wider rounded transition-all cursor-pointer"
                        >
                          Limpar Temporários do Projeto
                        </button>
                      ) : (
                        <div className="flex items-center gap-1.5 text-[9px] font-mono">
                          <span className="text-amber-300">Limpar pasta cache do projeto?</span>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await fetch("/api/storyboard/projects/clear-cache", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ folder: projectFolder })
                                });
                                setNotification(`✓ Pasta cache/ do projeto '${projectFolder}' foi esvaziada!`);
                                setShowConfirmClearProjectCache(false);
                              } catch (err: any) {
                                setError(`Erro ao limpar cache do projeto: ${err.message}`);
                                setShowConfirmClearProjectCache(false);
                              }
                            }}
                            className="px-2 py-0.5 bg-amber-900 text-white font-bold rounded cursor-pointer uppercase font-bold"
                          >
                            Sim
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowConfirmClearProjectCache(false)}
                            className="px-2 py-0.5 bg-zinc-800 text-slate-300 rounded cursor-pointer uppercase"
                          >
                            Não
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* CACHE TIPO 2: Cache em Banco de Dados do Navegador (IndexedDB) */}
                  <div className="bg-[#0a0a0a] border border-zinc-800 p-3.5 rounded-lg space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Cpu size={14} className="text-sky-400" />
                        <span className="text-xs font-bold text-white font-mono uppercase tracking-wide">
                          2. Cache de Memória do Navegador (IndexedDB)
                        </span>
                      </div>
                      <span className="text-[9.5px] font-mono text-[#D4AF37] font-bold">
                        {isHydrating ? "Calculando..." : `${cacheSizeMB.toFixed(2)} MB Usados`}
                      </span>
                    </div>

                    <p className="text-[10.5px] text-slate-400 leading-relaxed">
                      Guarda cópias das imagens pesadas na memória interna do seu navegador web. Garante exibição instantânea sem piscadas e impede travamentos enquanto você digita no roteiro.
                    </p>

                    <div className="flex items-center justify-between pt-1 border-t border-zinc-900">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          id="enable-local-cache"
                          checked={localCacheEnabled}
                          onChange={(e) => setLocalCacheEnabled(e.target.checked)}
                          className="rounded border-[#333] text-[#D4AF37] focus:ring-[#D4AF37] bg-black cursor-pointer"
                        />
                        <label htmlFor="enable-local-cache" className="text-[10px] font-mono font-bold text-slate-300 cursor-pointer hover:text-white">
                          Manter Cache IndexedDB Ativo
                        </label>
                      </div>

                      {!showConfirmClearCache ? (
                        <button
                          type="button"
                          onClick={() => setShowConfirmClearCache(true)}
                          className="px-2.5 py-1 bg-rose-950/30 hover:bg-rose-900 border border-rose-800/60 text-rose-300 text-[9.5px] font-mono font-bold uppercase tracking-wider rounded transition-all cursor-pointer"
                        >
                          Esvaziar Cache do Navegador
                        </button>
                      ) : (
                        <div className="flex items-center gap-1.5 text-[9px] font-mono">
                          <span className="text-rose-300">Esvaziar IndexedDB?</span>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await clearCache();
                                setCacheSizeMB(0);
                                setNotification("✓ Cache do navegador (IndexedDB) esvaziado com sucesso!");
                                setShowConfirmClearCache(false);
                              } catch (err: any) {
                                setError(`Erro ao esvaziar IndexedDB: ${err.message}`);
                                setShowConfirmClearCache(false);
                              }
                            }}
                            className="px-2 py-0.5 bg-rose-900 text-white font-bold rounded cursor-pointer uppercase font-bold"
                          >
                            Sim
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowConfirmClearCache(false)}
                            className="px-2 py-0.5 bg-zinc-800 text-slate-300 rounded cursor-pointer uppercase"
                          >
                            Não
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Export Options (Option B / Save Mode) */}
                  <div className="space-y-2 pt-1">
                    <span className="text-slate-500 text-[9px] uppercase tracking-wider block font-mono">Método de Salvamento do Projeto</span>
                    
                    <div className="grid grid-cols-1 gap-2">
                      <button
                        type="button"
                        onClick={() => setExportModeOption("complete")}
                        className={`text-left p-2.5 border rounded transition-all cursor-pointer ${
                          exportModeOption === "complete"
                            ? "bg-[#D4AF37]/5 border-[#D4AF37] text-white"
                            : "bg-[#0a0a0a] border-[#333] text-slate-400 hover:border-zinc-500"
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs font-bold text-white font-mono">Opção A: Pacote Completo (.dmaker)</span>
                          {exportModeOption === "complete" && <Check size={12} className="text-[#D4AF37]" />}
                        </div>
                        <p className="text-[10px] text-slate-400 leading-snug">
                          Inclui todos os dados textuais e embarca todos os arquivos binários de imagem em um Zip único de backup. Perfeito para compartilhar.
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => setExportModeOption("lightweight")}
                        className={`text-left p-2.5 border rounded transition-all cursor-pointer ${
                          exportModeOption === "lightweight"
                            ? "bg-[#D4AF37]/5 border-[#D4AF37] text-white"
                            : "bg-[#0a0a0a] border-[#333] text-slate-400 hover:border-zinc-500"
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs font-bold text-white font-mono">Opção B: Metadados Ultraleve</span>
                          {exportModeOption === "lightweight" && <Check size={12} className="text-[#D4AF37]" />}
                        </div>
                        <p className="text-[10px] text-slate-400 leading-snug">
                          Exporta apenas os prompts e referências aos arquivos no cache físico do PC. Salvamento instantâneo, com arquivo menor que 10KB!
                        </p>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Backups de Segurança e Auto-Save Panel */}
              <div className="bg-[#161616] border border-[#333] rounded-lg p-5 space-y-4">
                <div className="flex items-center gap-2 border-b border-[#333] pb-2 justify-between">
                  <div className="flex items-center gap-2">
                    <History size={14} className="text-[#D4AF37]" />
                    <h3 className="text-xs font-mono font-bold tracking-widest uppercase text-[#D4AF37]">
                      Backups & Auto-Save
                    </h3>
                  </div>
                  {isAutosaving && (
                    <span className="text-[9px] uppercase tracking-wider font-mono text-emerald-400 bg-emerald-950/40 px-1.5 py-0.5 rounded border border-emerald-900/30 font-bold shrink-0 animate-pulse">
                      Salvando...
                    </span>
                  )}
                </div>

                <div className="space-y-3">
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Seu progresso é salvo automaticamente no servidor a cada evento importante: <strong>divisão de cenas</strong>, <strong>geração de prompt</strong> e <strong>geração de imagens</strong>. Você pode restaurar qualquer backup anterior em caso de recarregamento ou fechamento acidental da página.
                  </p>

                  {/* Status Auto-save */}
                  <div className="flex items-center justify-between text-[10px] font-mono bg-black/45 p-2.5 rounded border border-zinc-850">
                    <span className="text-slate-500">Último Auto-save:</span>
                    <span className="text-white font-bold flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                      {lastAutosaveTime ? `Às ${lastAutosaveTime}` : "Nenhum nesta sessão"}
                    </span>
                  </div>

                  {/* Backups List */}
                  <div className="space-y-2">
                    <span className="text-slate-500 text-[9px] uppercase tracking-wider block font-mono">Backups Disponíveis no Servidor</span>
                    
                    {availableBackups.length === 0 ? (
                      <p className="text-[10px] font-mono text-zinc-650 italic">Nenhum backup encontrado no servidor.</p>
                    ) : (
                      <div className="space-y-2 max-h-[160px] overflow-y-auto pr-1">
                        {availableBackups.map((backup) => {
                          const formattedDate = new Date(backup.updatedAt).toLocaleString("pt-BR", {
                            day: "2-digit",
                            month: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit"
                          });
                          const formattedSize = (backup.size / 1024).toFixed(1);
                          return (
                            <div 
                              key={backup.type} 
                              className="bg-neutral-900/70 hover:bg-neutral-900 border border-zinc-850 p-2.5 rounded flex items-center justify-between transition-colors"
                            >
                              <div className="space-y-0.5">
                                <span className="text-xs font-bold text-white block truncate">{backup.name}</span>
                                <span className="text-[9px] text-stone-500 block font-mono">
                                  {formattedDate} • {formattedSize} KB
                                </span>
                              </div>
                              {confirmRestoreBackup === backup.type ? (
                                <div className="flex flex-col gap-1.5 items-end shrink-0 select-none">
                                  <span className="text-[8px] text-rose-300 font-sans block text-right">Substituir atual?</span>
                                  <div className="flex gap-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        handleRestoreBackup(backup.type);
                                        setConfirmRestoreBackup(null);
                                      }}
                                      className="px-2 py-0.5 bg-rose-900 hover:bg-rose-800 text-rose-100 text-[9px] font-mono rounded cursor-pointer uppercase font-bold"
                                    >
                                      Sim
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRestoreBackup(null)}
                                      className="px-2 py-0.5 bg-zinc-850 hover:bg-zinc-850 text-slate-300 text-[9px] font-mono rounded cursor-pointer uppercase"
                                    >
                                      Não
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestoreBackup(backup.type)}
                                  className="px-2.5 py-1 bg-[#D4AF37]/10 border border-[#D4AF37]/30 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[10px] uppercase font-mono rounded cursor-pointer transition-all shrink-0"
                                  title={`Restaurar ${backup.name}`}
                                >
                                  Restaurar
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Manual instant server save */}
                  <button
                    type="button"
                    disabled={scenes.length === 0}
                    onClick={async () => {
                      try {
                        setIsAutosaving(true);
                        await persistence.save();
                        setNotification("✓ Projeto salvo em disco com backup da revisão anterior.");
                      } catch (err: any) {
                        setError(`Erro ao salvar no servidor: ${err.message}`);
                      } finally {
                        setIsAutosaving(false);
                      }
                    }}
                    className="w-full py-1.5 border border-[#333] hover:border-[#D4AF37]/60 text-slate-400 hover:text-white bg-[#0a0a0a] text-[10px] uppercase tracking-wider font-mono rounded transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    <Save size={11} className="text-[#D4AF37]" />
                    <span>Salvar Backup Instantâneo</span>
                  </button>
                </div>
              </div>

              {/* Export and Action Panel */}
              {scenes.length > 0 && (
                <div className="bg-[#161616] border border-[#333] rounded-lg p-5 space-y-4">
                  <div className="flex items-center gap-2 border-b border-[#333] pb-2">
                    <Download size={14} className="text-[#D4AF37]" />
                    <h3 className="text-xs font-mono font-bold tracking-widest uppercase text-[#D4AF37]">
                      Exportar Storyboard
                    </h3>
                  </div>
                  
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Baixe todos os resultados criados na sua sessão atual em formatos organizados de imagem ou texto.
                  </p>

                  <div className="flex flex-col gap-2.5 pt-1">
                    {/* Baixar Todas as Imagens (ZIP) */}
                    <button
                      type="button"
                      onClick={handleDownloadAllImages}
                      disabled={isDownloadingZip || !scenes.some(s => s.generatedImageUrl)}
                      className="w-full py-2 border-2 border-[#D4AF37] bg-[#D4AF37]/20 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[10px] uppercase tracking-widest font-mono font-bold rounded transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-30 disabled:cursor-not-allowed shadow-[0_0_15px_rgba(212,175,55,0.05)] hover:shadow-[0_0_18px_rgba(212,175,55,0.3)]"
                      title="Baixar todas as imagens criadas para essa sessão completa em um arquivo ZIP"
                    >
                      {isDownloadingZip ? (
                        <>
                          <Loader2 className="animate-spin text-[#D4AF37]" size={12} />
                          <span>Baixando Imagens...</span>
                        </>
                      ) : (
                        <>
                          <Download size={12} className="text-[#D4AF37]" />
                          <span>Baixar Todas as Imagens (ZIP)</span>
                        </>
                      )}
                    </button>

                    <div className="grid grid-cols-2 gap-2">
                      {/* Export TXT */}
                      <button
                        onClick={handleExportToTXT}
                        className="py-2 border border-[#333] text-[10px] uppercase tracking-widest text-[#D4AF37]/90 bg-neutral-900/40 hover:bg-[#D4AF37]/10 cursor-pointer font-mono font-bold rounded transition-all flex items-center justify-center gap-1.5"
                        title="Exportar lista de prompts"
                      >
                        <FileText size={11} />
                        <span>Export Prompts</span>
                      </button>

                      {/* Export CSV */}
                      <button
                        onClick={handleExportToCSV}
                        className="py-2 text-[10px] uppercase tracking-widest bg-zinc-800 hover:bg-[#D4AF37] hover:text-black text-white font-mono font-bold rounded cursor-pointer transition-all flex items-center justify-center gap-1.5"
                        title="Exportar planilha"
                      >
                        <span>CSV</span>
                      </button>
                    </div>

                    {/* NLE Export Buttons (XML & EDL) & Mid-Project Audio Upload */}
                    <div className="pt-2 border-t border-[#333]/60 space-y-2">
                      <span className="text-[9px] font-mono uppercase tracking-widest text-[#D4AF37] font-bold block">
                        🎬 Exportar Timeline NLE & Narração
                      </span>

                      <input
                        ref={midProjectAudioInputRef}
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={handleMidProjectAudioUpload}
                      />

                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => midProjectAudioInputRef.current?.click()}
                          className="flex-1 py-2 bg-[#222] hover:bg-[#333] border border-[#D4AF37]/40 hover:border-[#D4AF37] text-[#D4AF37] text-[10px] uppercase tracking-widest font-mono font-bold rounded transition-all cursor-pointer flex items-center justify-center gap-1.5 shadow-md"
                          title="Fazer upload via navegador de arquivo de narração"
                        >
                          <Mic size={12} />
                          <span>Upload</span>
                        </button>
                        
                        <button
                          type="button"
                          onClick={handleMidProjectBrowseAudioFile}
                          className="flex-1 py-2 bg-emerald-900/40 hover:bg-emerald-600 border border-emerald-500/60 text-emerald-400 hover:text-white text-[10px] uppercase tracking-widest font-mono font-bold rounded transition-all cursor-pointer flex items-center justify-center gap-1.5 shadow-md"
                          title="Modo NLE: Vincular arquivo de áudio direto do HD sem upload para calcular timecodes exatos"
                        >
                          <FileText size={12} />
                          <span>{audioNarrationUrl ? "Linkar Áudio" : "Linkar Áudio"}</span>
                        </button>

                        {audioNarrationUrl && (
                          <button
                            type="button"
                            onClick={handleResyncCurrentProjectAudio}
                            className="py-2 px-3 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black border border-[#D4AF37]/60 text-[#D4AF37] text-[10px] uppercase tracking-widest font-mono font-bold rounded transition-all cursor-pointer flex items-center justify-center gap-1 shadow-md"
                            title="Corrigir e re-alinhar todos os timecodes do projeto atual com o novo algoritmo N-Gram"
                          >
                            <RefreshCw size={12} />
                            <span>Re-sincronizar TC</span>
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <button
                          type="button"
                          onClick={handleExportXML}
                          className="py-2 border border-[#D4AF37]/50 text-[9px] uppercase tracking-wider text-[#D4AF37] bg-neutral-900/60 hover:bg-[#D4AF37] hover:text-black cursor-pointer font-mono font-bold rounded transition-all flex items-center justify-center text-center"
                          title="Exportar timeline XML completa com Zoom e Transições para Premiere Pro e DaVinci Resolve"
                        >
                          <span>Premiere / DaVinci</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleExportVegasXML}
                          className="py-2 border border-[#D4AF37]/50 text-[9px] uppercase tracking-wider text-[#D4AF37] bg-neutral-900/60 hover:bg-[#D4AF37] hover:text-black cursor-pointer font-mono font-bold rounded transition-all flex items-center justify-center text-center"
                          title="Exportar timeline XML limpa e compatível especificamente para o VEGAS Pro"
                        >
                          <span>VEGAS Pro XML</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleExportEDL}
                          className="py-2 border border-[#D4AF37]/50 text-[9px] uppercase tracking-wider text-[#D4AF37] bg-neutral-900/60 hover:bg-[#D4AF37] hover:text-black cursor-pointer font-mono font-bold rounded transition-all flex items-center justify-center text-center"
                          title="Exportar Edit Decision List (.edl) padrão CMX 3600"
                        >
                          <span>Timeline EDL</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Quick Stats Summary Panel of the Project */}
              <div className="bg-[#161616] border border-[#333] rounded-lg p-5 space-y-4">
                <h3 className="text-xs font-mono font-bold tracking-widest uppercase text-[#D4AF37] border-b border-[#333] pb-2">
                  Informações do Projeto
                </h3>
                
                <div className="grid grid-cols-2 gap-4 text-xs">
                  <div className="bg-[#0a0a0a] p-3 rounded border border-[#333]/60">
                    <span className="text-slate-500 block text-[9px] uppercase tracking-wider font-mono">Quadros Identificados</span>
                    <span className="text-xl font-light text-[#E0D8D0] font-serif block mt-1">
                      {scenes.length}
                    </span>
                  </div>
                  <div className="bg-[#0a0a0a] p-3 rounded border border-[#333]/60">
                    <span className="text-slate-500 block text-[9px] uppercase tracking-wider font-mono">Estilo Padrão</span>
                    <span className="text-xs font-light text-[#E0D8D0] block mt-2 font-mono text-[#D4AF37] truncate">
                      {stylePreference === "auto" ? "Inteligente" : stylePreference === "caravaggio" ? "Caravaggio" : "Realismo BR"}
                    </span>
                  </div>
                </div>

                <div className="text-[10px] text-slate-400 bg-black/30 p-2.5 rounded border border-[#333]/40 space-y-1 font-mono">
                  <div className="flex justify-between">
                    <span>Direção de Arte:</span>
                    <span className="text-[#D4AF37]">Habilitada</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Idiomas dos Prompts:</span>
                    <span className="text-white">Inglês</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Fidelidade de Aspecto:</span>
                    <span className="text-white">16:9 Cinema</span>
                  </div>
                </div>

                <div className="space-y-2 pt-2">
                  <button
                    type="button"
                    onClick={handleManualRestoreSession}
                    className="w-full py-2 border border-[#D4AF37]/35 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[9px] uppercase tracking-widest font-mono font-bold rounded transition-all cursor-pointer flex items-center justify-center gap-1.5"
                    title="Tentar recuperar a sessão de filmagem anterior imediatamente gravada no servidor"
                  >
                    <RefreshCw size={11} />
                    <span>Resgatar Sessão Anterior</span>
                  </button>

                  {scenes.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      {!showConfirmClear ? (
                        <button
                          type="button"
                          onClick={() => setShowConfirmClear(true)}
                          className="w-full py-2 border border-rose-950/40 bg-rose-950/10 hover:bg-rose-950/35 text-rose-400 text-[9px] uppercase tracking-widest font-mono font-bold rounded transition-all cursor-pointer"
                          title="Limpar storyboard e começar do zero"
                        >
                          Limpar toda a Sessão
                        </button>
                      ) : (
                        <div className="bg-rose-950/20 border border-rose-900/30 rounded p-2.5 space-y-2 animate-fadeIn text-center">
                          <p className="text-[10px] text-rose-300 font-sans leading-normal">
                            Tem certeza que deseja apagar o storyboard atual?
                          </p>
                          <div className="flex gap-2 justify-center">
                            <button
                              type="button"
                              onClick={handleClearSession}
                              className="px-2.5 py-1 bg-rose-900 hover:bg-rose-800 text-rose-100 text-[9px] font-mono font-bold rounded cursor-pointer uppercase tracking-wider"
                            >
                              Sim, Limpar
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowConfirmClear(false)}
                              className="px-2.5 py-1 bg-[#222] hover:bg-[#333] text-slate-300 text-[9px] font-mono rounded cursor-pointer uppercase tracking-wider"
                            >
                              Voltar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

          </div>
        ) : (
          /* First Page: Interactive Storyboard Flow */
          <div className="max-w-[1600px] w-full mx-auto flex flex-col space-y-5 animate-fadeIn">
            
            {/* Section banner indicator */}
            <div className="flex flex-col md:flex-row md:items-center justify-between border-b border-[#333] pb-4 gap-4 shrink-0">
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-4 bg-[#D4AF37]"></div>
                <h2 className="text-base sm:text-lg font-light text-[#D4AF37] italic font-serif">
                  Sequência de Gravação Interativa
                </h2>
              </div>
              <div className="flex items-center gap-3.5 flex-wrap">
                <span className="text-[10px] text-[#D4AF37] font-mono tracking-widest uppercase">{scenes.length} {scenes.length === 1 ? "Cena Carregada" : "Cenas Identificadas"}</span>
              </div>
            </div>

            {/* Interactive Alerts or Errors */}
            {error && (
              <div className="bg-rose-950/40 border border-rose-900/60 text-rose-300 p-4 rounded text-xs flex items-start gap-2.5 animate-fadeIn">
                <AlertCircle size={16} className="text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <strong className="block font-bold">Inconveniente de Processamento:</strong>
                  <p className="mt-1 text-slate-350 leading-relaxed">{error}</p>
                  <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                    <button 
                      onClick={() => setError(null)} 
                      className="px-2.5 py-1 bg-rose-900/50 hover:bg-rose-900 text-rose-100 text-[9px] uppercase tracking-wider rounded font-mono font-bold cursor-pointer"
                    >
                      Ignorar Aviso
                    </button>

                    <button 
                      onClick={handleFetchLogs} 
                      className="px-2.5 py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[#D4AF37] text-[9px] uppercase tracking-wider rounded font-mono font-bold cursor-pointer flex items-center gap-1"
                    >
                      <FileText size={10} />
                      <span>📄 Ver Logs de Erro do Servidor</span>
                    </button>

                    <p className="text-[10px] text-slate-400/80 leading-normal italic ml-1">
                      Configure a GEMINI_API_KEY no menu Secrets se necessário.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Quick notification bubble */}
            {notification && (
              <div className="bg-zinc-900 text-[#D4AF37] border border-[#D4AF37]/45 text-[11px] px-4 py-2.5 rounded shadow-lg font-mono tracking-wide flex items-center justify-between animate-fadeIn shrink-0">
                <div className="flex items-center gap-2">
                  <Info size={14} className="text-[#D4AF37]" />
                  <span>{notification}</span>
                </div>
                <button 
                  onClick={() => setNotification(null)} 
                  className="text-xs hover:text-white px-1 cursor-pointer font-bold"
                >
                  ×
                </button>
              </div>
            )}

            {/* Missing Audio Alert Banner */}
            {isAudioMissing && originalAudioPath && (
              <div className="bg-amber-950/80 border-2 border-amber-500 rounded-lg p-3.5 shadow-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fadeIn shrink-0">
                <div className="flex items-start sm:items-center gap-3">
                  <div className="p-2 rounded bg-amber-500/20 text-amber-400 shrink-0">
                    <AlertTriangle size={20} />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold font-mono uppercase tracking-wider text-amber-300">
                      Arquivo de Áudio Original Não Encontrado
                    </h4>
                    <p className="text-[11px] text-zinc-300 font-mono mt-0.5 break-all">
                      {originalAudioPath}
                    </p>
                    <p className="text-[10px] text-zinc-400 mt-0.5">
                      O arquivo pode ter sido movido, renomeado ou a unidade de disco está desconectada.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                  <button
                    type="button"
                    onClick={handleRelinkAudio}
                    className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold font-mono uppercase tracking-wider rounded transition-all cursor-pointer flex items-center gap-1.5 shadow-lg"
                  >
                    <FolderOpen size={14} />
                    <span>Localizar Áudio…</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsAudioMissing(false)}
                    className="px-2.5 py-1.5 text-zinc-400 hover:text-white text-xs font-mono rounded hover:bg-zinc-800 transition-all cursor-pointer"
                    title="Dispensar aviso por enquanto"
                  >
                    Ignorar
                  </button>
                </div>
              </div>
            )}

            {/* Card Flow List */}
            {scenes.length > 0 ? (
              <div className="space-y-6 flex-1 pr-1 pb-16 overflow-y-visible">
                {scenes.map((scene, index) => (
                  <div
                    key={`${scene.id}-${index}`}
                    id={`scene-card-${scene.id}`}
                    data-scene-card="true"
                    data-scene-number={scene.sceneNumber || String(index + 1)}
                    data-scene-index={index}
                    onClickCapture={() => setFocusedSceneId(scene.id)}
                    onFocusCapture={() => setFocusedSceneId(scene.id)}
                    style={{ contentVisibility: "auto", containIntrinsicSize: "0 450px" }}
                    className={`transition-all duration-300 rounded-lg ${
                      focusedSceneId === scene.id ? "ring-2 ring-[#D4AF37]/50 shadow-[0_0_15px_rgba(212,175,55,0.1)]" : ""
                    }`}
                  >
                    <StoryboardCard
                      scene={scene}
                      index={index}
                      totalScenes={scenes.length}
                      onUpdate={handleUpdateScene}
                      onSplit={handleSplitScene}
                      onMerge={handleMergeScene}
                      onRegenerate={handleRegenerateScene}
                      onDelete={handleDeleteScene}
                      onMoveUp={handleMoveUp}
                      onMoveDown={handleMoveDown}
                      isRegenerating={scene.promptQueueStatus === "generating"}
                      isQueued={scene.promptQueueStatus === "queued"}
                      isStudioOpen={activeStudioSceneId === scene.id}
                      onOpenStudio={() => {
                        setFocusedSceneId(scene.id);
                        setActiveStudioSceneId(scene.id);
                      }}
                      onCloseStudio={() => setActiveStudioSceneId(null)}
                      stylePreference={stylePreference}
                      customApiKey={customApiKey}
                      openAiKey={openAiKey}
                      openAiDalleModel={openAiDalleModel}
                      useOpenAiForPrompts={useOpenAiForPrompts}
                      openAiModel={openAiModel}
                      onCancelRender={handleCancelRender}
                      consecutiveNumbering={consecutiveNumbering}
                      onToggleConsecutiveNumbering={(val) => {
                        pushToHistory();
                        setConsecutiveNumbering(val);
                        setNotification(val ? "Numeração linear contínua ativada." : "Subnumeração hierárquica ativada.");
                      }}
                      connectionGroups={connectionGroups}
                      isConnectionMode={isConnectionMode}
                      selectedSceneIdsForConnection={selectedSceneIdsForConnection}
                      onToggleSceneSelection={handleToggleSceneSelection}
                      connectedScenes={scene.connectionGroupId ? scenes.filter(s => s.connectionGroupId === scene.connectionGroupId && s.id !== scene.id) : undefined}
                      availableModels={availableModels}
                      ollamaModels={ollamaModels}
                      enabledPromptModels={enabledPromptModels}
                      enabledImageModels={enabledImageModels}
                      audioNarrationUrl={audioNarrationUrl}
                      artisticStyles={artisticStyles}
                      fps={24}
                      isMarkerGenerating={Boolean(markerGeneratingScenes[scene.id])}
                      markerError={markerErrors[scene.id]}
                      onUpdateMarkerDraft={handleUpdateMarkerDraft}
                      onRunVisualMarker={handleRunVisualMarkerGeneration}
                      onApplyMarkerCandidate={handleApplyMarkerCandidate}
                      onContinueEditingMarkerCandidate={handleContinueEditingMarkerCandidate}
                      onDismissStudioDraft={handleDismissStudioDraft}
                    />
                  </div>
                ))}

                {/* Add blank button helper block at the bottom */}
                <div className="pt-4 flex justify-center">
                  <button
                    type="button"
                    onClick={handleAddBlankScene}
                    className="px-5 py-3 border border-[#333] hover:border-[#D4AF37]/50 bg-[#161616]/40 text-[10px] tracking-[0.2em] font-mono text-slate-400 uppercase rounded hover:text-white transition-all flex items-center gap-2 cursor-pointer shadow-lg hover:shadow-[#D4AF37]/5"
                  >
                    <Plus size={13} className="text-[#D4AF37]" />
                    <span>Inserir Quadro Manual de Transição</span>
                  </button>
                </div>
              </div>
            ) : isGenerating ? (
              /* Active audio transcription / script generation loading screen */
              <div className="border border-[#D4AF37]/35 rounded-lg p-12 text-center my-auto flex flex-col items-center justify-center max-w-xl mx-auto py-20 bg-[#121212]/80 mt-12 animate-fadeIn shadow-2xl">
                <div className="w-16 h-16 rounded-full bg-[#D4AF37]/10 border border-[#D4AF37]/40 flex items-center justify-center text-[#D4AF37] mb-6 animate-pulse">
                  <Loader2 size={32} className="animate-spin text-[#D4AF37]" />
                </div>
                <h3 className="text-lg font-serif italic text-white mb-2">Processando Narração e Roteiro...</h3>
                <p className="text-xs text-[#D4AF37] font-mono leading-relaxed mb-4">
                  {notification || "Transcrevendo voz via IA e estruturando cenas cinematográficas 16:9..."}
                </p>
                <div className="text-[10px] text-zinc-500 font-mono tracking-widest uppercase animate-pulse">
                  Aguarde enquanto os timecodes e cartelas são alocados...
                </div>
              </div>
            ) : (
              /* Pristine empty placeholder */
              <div className="border border-dashed border-[#333] rounded-lg p-12 text-center my-auto flex flex-col items-center justify-center max-w-xl mx-auto py-20 bg-[#161616]/20 mt-12">
                <div className="w-16 h-16 rounded-full bg-[#111] border border-[#D4AF37]/20 flex items-center justify-center text-[#D4AF37]/75 mb-5 shadow-radial">
                  <Film size={26} />
                </div>
                <h3 className="text-lg font-serif italic text-white mb-2">Aguardando Direção de Filme</h3>
                <p className="text-xs text-slate-500 max-w-md leading-relaxed mb-6 font-sans">
                  Seu storyboard ainda não possui cenas geradas. Utilize os botões abaixo para definir o roteiro/narração do projeto ou ajustar as configurações do aplicativo:
                </p>
                <div className="flex flex-col sm:flex-row items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowScriptModal(true)}
                    className="px-5 py-2.5 bg-[#D4AF37] text-black font-bold uppercase tracking-wider text-xs rounded-md hover:bg-white transition-colors duration-200 cursor-pointer flex items-center gap-2 font-mono shadow"
                  >
                    <FileText size={14} />
                    <span>📝 Abrir Roteiro</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveView("config")}
                    className="px-5 py-2.5 bg-zinc-900 border border-zinc-700 hover:bg-zinc-800 text-stone-200 font-bold uppercase tracking-wider text-xs rounded-md transition-colors duration-200 cursor-pointer flex items-center gap-2 font-mono shadow"
                  >
                    <Settings size={14} />
                    <span>⚙️ Configurações</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Exquisite Footer */}
      <footer className="h-12 border-t border-[#D4AF37]/15 flex flex-col sm:flex-row items-center justify-between px-6 sm:px-10 text-[9px] uppercase tracking-[0.15em] opacity-50 shrink-0 bg-[#0F0F0F] gap-2 pt-2 sm:pt-0 pb-2 sm:pb-0 font-mono">
        <div>Ready with Gemini Art Director Pro</div>
        <div className="flex gap-4 sm:gap-8 text-center">
          <span>Medieval Caravaggio Styling</span>
          <span className="hidden md:inline">•</span>
          <span>Urban Brazilian Realism</span>
          <span className="hidden md:inline">•</span>
          <span>Meditation Storytelling Pipeline</span>
        </div>
      </footer>

      {/* New Project Wizard Modal Overlay */}
      {showNewProjectModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-md p-4 sm:p-6 overflow-y-auto animate-fadeIn">
          <div className="bg-[#121212] border border-[#D4AF37]/45 rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl relative flex flex-col animate-scaleUp">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-800 shrink-0">
              <div className="flex items-center gap-2.5">
                <Plus className="text-[#D4AF37]" size={18} />
                <h3 className="text-sm font-serif tracking-widest uppercase text-[#D4AF37] font-semibold">
                  Iniciar Novo Projeto
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowNewProjectModal(false)}
                className="text-slate-400 hover:text-white text-xl font-bold cursor-pointer transition-colors p-1"
                title="Fechar"
              >
                &times;
              </button>
            </div>
            
            {/* Content / Form */}
            <form onSubmit={async (e) => {
              e.preventDefault();
              if (!newProjectDate) {
                setNewProjectModalError("Por favor, preencha a data do diário.");
                return;
              }
              
              const derived = deriveFolderFromDate(newProjectDate);
              const targetDir = newProjectBaseDir ? `${newProjectBaseDir.replace(/[\\/]+$/, "")}\\${derived}` : undefined;
              
              try {
                requireIdle();
                await persistence.startNew(undefined, undefined, derived, targetDir);
              } catch (err: any) {
                setNewProjectModalError(err.message);
                return;
              }
              setProjectFolder(targetDir || derived);
              setAudioNarrationUrl(undefined); setOriginalAudioPath(undefined); setIsAudioMissing(false); setHistory([]); setRedoStack([]);
              // Clear editor state only; preserve other documents.
              setScenes([]);
              setSessionImageArchive([]);
              setScriptText(newProjectScript);
              setSelectedStyle(newProjectStyle);
              setStylePreference(newProjectStyle);
              setScriptReferenceImage(newProjectStyleRefImage);
              setDiaryDate(newProjectDate);
              setSaveVersion(1);
              
              // format: DEMB_AAMMDD_V01
              const formatDiaryDate = (dateStr: string): string => {
                if (!dateStr) return "";
                const clean = dateStr.replace(/\//g, "-");
                const parts = clean.split("-");
                if (parts.length === 3) {
                  const year = parts[0].slice(-2);
                  const month = parts[1].padStart(2, "0");
                  const day = parts[2].padStart(2, "0");
                  return `${year}${month}${day}`;
                }
                const digits = dateStr.replace(/[^0-9]/g, "");
                return digits.slice(-6);
              };
              
              const formattedDate = formatDiaryDate(newProjectDate);
              const initialProjectName = `DEMB_${formattedDate}_V01`;
              setProjectName(initialProjectName);

              try {
                localStorage.setItem("ethos_storyboard_scenes", "[]");
                localStorage.setItem("ethos_storyboard_image_archive", "[]");
                localStorage.setItem("ethos_storyboard_script_text", newProjectScript);
                localStorage.setItem("ethos_storyboard_selected_style", newProjectStyle);
                localStorage.setItem("ethos_storyboard_style", newProjectStyle);
                localStorage.setItem("ethos_storyboard_project_name", initialProjectName);
                localStorage.setItem("ethos_storyboard_diary_date", newProjectDate);
                localStorage.setItem("ethos_storyboard_save_version", "1");
                if (newProjectStyleRefImage) {
                  localStorage.setItem("ethos_storyboard_script_reference_image", newProjectStyleRefImage);
                } else {
                  localStorage.removeItem("ethos_storyboard_script_reference_image");
                }
              } catch (_) {}

              setShowNewProjectModal(false);

              if (newProjectAudioFile || newProjectAudioPath) {
                handleGenerateStoryboardWithAudio({
                  text: newProjectScript.trim(),
                  style: newProjectStyle,
                  referenceImage: newProjectStyleRefImage,
                  selectedEngine: newProjectEngine,
                  audioFile: newProjectAudioFile,
                  audioFileName: newProjectAudioFileName,
                  audioPath: newProjectAudioPath,
                  explicitProjectName: initialProjectName,
                  openAiAudioModel: openAiAudioModel
                });
                setActiveView("storyboard");
              } else if (newProjectScript.trim()) {
                handleGenerateStoryboard(
                  newProjectScript.trim(),
                  newProjectStyle,
                  newProjectStyleRefImage,
                  newProjectEngine as any
                );
                setActiveView("storyboard");
              } else {
                setNotification(`✓ Novo projeto "${initialProjectName}" criado com sucesso!`);
                setActiveView("storyboard");
              }
            }} className="p-6 space-y-5">
              
              {newProjectModalError && (
                <div className="p-3 bg-rose-950/30 border border-rose-900/50 rounded text-rose-300 text-xs font-mono">
                  ⚠ {newProjectModalError}
                </div>
              )}
              
              {/* Date Input */}
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-slate-400 font-mono block">
                  Data do Diário (Obrigatório - YYYY/MM/DD)
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={newProjectDate}
                    onChange={(e) => {
                      let val = e.target.value.replace(/[^0-9/]/g, "");
                      const digits = val.replace(/[^0-9]/g, "");
                      if (digits.length >= 4 && digits.length <= 6 && !val.includes("/")) {
                        val = `${digits.slice(0, 4)}/${digits.slice(4)}`;
                      } else if (digits.length > 6 && (val.match(/\//g) || []).length < 2) {
                        val = `${digits.slice(0, 4)}/${digits.slice(4, 6)}/${digits.slice(6, 8)}`;
                      }
                      setNewProjectDate(val);
                    }}
                    placeholder="YYYY/MM/DD (ex: 2026/08/07)"
                    maxLength={10}
                    required
                    className="w-full bg-[#0a0a0a] border border-[#333] rounded px-3 py-2 text-xs font-mono text-white placeholder-zinc-700 focus:border-[#D4AF37] focus:outline-none transition-all cursor-text tracking-wider font-bold"
                  />
                </div>
                <p className="text-[10px] text-zinc-500 font-sans leading-relaxed">
                  Preenchido automaticamente com o dia atual: <code className="text-[#D4AF37] font-mono">{getTodayDateYmd()}</code> (YYYY/MM/DD). Usado no nome do arquivo (ex: <code className="text-stone-300">DEMB_260807_V01</code>).
                </p>
              </div>

              {/* Audio Upload / NLE Link Dropzone */}
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-[#D4AF37] font-mono font-bold block flex items-center gap-1.5">
                  <Mic size={12} className="text-[#D4AF37]" />
                  <span>Narração em Áudio (MP3 / WAV) - Opcional</span>
                </label>
                <div className="p-3 bg-[#0a0a0a] border border-[#333] hover:border-[#D4AF37]/40 rounded flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 transition-colors">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="p-2 rounded-full bg-[#D4AF37]/10 text-[#D4AF37] shrink-0">
                      <Mic size={16} />
                    </div>
                    <div className="min-w-0">
                      <span className="text-[11px] font-bold text-stone-200 block font-mono truncate">
                        {newProjectAudioFileName ? `🎙️ ${newProjectAudioFileName}` : "Anexar Narração em Áudio"}
                      </span>
                      {newProjectAudioPath ? (
                        <div className="space-y-0.5">
                          <span className="text-[9px] text-[#D4AF37] font-mono truncate block max-w-sm sm:max-w-md" title={newProjectAudioPath}>
                            HD (NLE): {newProjectAudioPath}
                          </span>
                          <span className="text-[9px] text-emerald-400 block font-sans">
                            ✓ Modo NLE: O arquivo original permanece intacto no HD e não ocupará espaço na pasta do projeto.
                          </span>
                        </div>
                      ) : newProjectAudioFileName ? (
                        <span className="text-[9px] text-zinc-400 block font-sans">
                          Áudio carregado. O DiarioMaker vai transcrever a voz e alinhar os timecodes.
                        </span>
                      ) : (
                        <span className="text-[9px] text-zinc-400 block font-sans">
                          Transcreve a voz automaticamente e gera as cenas com timecodes exatos.
                        </span>
                      )}
                    </div>
                  </div>

                  <input
                    ref={newProjectAudioInputRef}
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        const file = e.target.files[0];
                        setNewProjectAudioFile(file);
                        setNewProjectAudioFileName(file.name);
                        setNewProjectAudioPath(undefined);
                      }
                    }}
                  />

                  {newProjectAudioFileName ? (
                    <button
                      type="button"
                      onClick={() => {
                        setNewProjectAudioFile(null);
                        setNewProjectAudioFileName(undefined);
                        setNewProjectAudioPath(undefined);
                        if (newProjectAudioInputRef.current) newProjectAudioInputRef.current.value = "";
                      }}
                      className="px-2.5 py-1 rounded bg-rose-950/60 hover:bg-rose-900 border border-rose-800 text-rose-300 text-[9px] font-mono font-bold uppercase tracking-wider transition-colors cursor-pointer shrink-0"
                    >
                      Remover
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleBrowseNewProjectAudio}
                        className="px-3 py-1.5 rounded bg-emerald-950/60 hover:bg-emerald-900 border border-emerald-600/70 hover:border-emerald-400 text-emerald-300 text-[10px] font-mono font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center gap-1.5 shadow-md"
                        title="Vincular arquivo direto do HD (Modo NLE) - Sem copiar arquivo pesado para a pasta do projeto"
                      >
                        <HardDrive size={12} />
                        <span>Vincular do HD (NLE)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => newProjectAudioInputRef.current?.click()}
                        className="px-2.5 py-1.5 rounded bg-[#222] hover:bg-[#333] border border-[#444] text-zinc-300 hover:text-white text-[10px] font-mono font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center gap-1 shadow"
                        title="Fazer upload de arquivo pelo navegador"
                      >
                        <Upload size={11} />
                        <span>Upload</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Script Input */}
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-slate-400 font-mono block">
                  Roteiro / Instruções iniciais - Opcional
                </label>
                <textarea
                  value={newProjectScript}
                  onChange={(e) => setNewProjectScript(e.target.value)}
                  placeholder={newProjectAudioFileName ? "Deixe em branco para transcrição 100% automática do áudio..." : "Cole aqui o roteiro de meditação ou instruções cotidianas do diário (opcional)..."}
                  rows={4}
                  className="w-full bg-[#0a0a0a] border border-[#333] rounded px-3 py-2 text-xs text-white placeholder-zinc-700 focus:border-[#D4AF37] focus:outline-none transition-all leading-relaxed resize-y font-sans"
                />
              </div>

              {/* Style preference input */}
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-slate-400 font-mono block">
                  Direção de Arte / Estilo Visual
                </label>
                <select
                  aria-label="Estilo Visual do Novo Projeto"
                  value={newProjectStyle}
                  onChange={(e) => setNewProjectStyle(e.target.value as StylePreference)}
                  className="w-full bg-[#0a0a0a] border border-[#333] rounded px-3 py-2 text-xs font-mono text-white focus:border-[#D4AF37] focus:outline-none transition-all cursor-pointer"
                >
                  <option value="auto">Auto (Direção de Arte Inteligente baseada no texto)</option>
                  {(artisticStyles && artisticStyles.length > 0 ? artisticStyles : DEFAULT_ARTISTIC_STYLES).map((style) => (
                    <option key={style.id} value={style.id}>
                      {style.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Directory selection in Explorer */}
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-slate-400 font-mono block">
                  Diretório do Projeto no Disco
                </label>
                <div className="flex items-center gap-2">
                  <div className="flex-1 flex items-center bg-[#0a0a0a] border border-[#333] rounded px-3 py-2 text-xs font-mono text-stone-200 select-all truncate">
                    {newProjectBaseDir ? (
                      <span className="truncate">
                        <span className="text-zinc-400">{newProjectBaseDir.replace(/[\\/]+$/, "")}\</span>
                        <span className="text-[#D4AF37] font-bold">{deriveFolderFromDate(newProjectDate)}</span>
                      </span>
                    ) : (
                      <span className="truncate">
                        <span className="text-zinc-500 mr-0.5 select-none">projects/</span>
                        <span className="text-[#D4AF37] font-bold">{deriveFolderFromDate(newProjectDate)}</span>
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await fetch("/api/storyboard/browse-folder", { method: "POST" });
                        if (res.ok) {
                          const data = await res.json();
                          if (data.success && data.folderPath) {
                            setNewProjectBaseDir(data.folderPath);
                          }
                        }
                      } catch (err) {
                        console.warn("Falha ao abrir seletor de pastas:", err);
                      }
                    }}
                    className="px-3 py-2 bg-[#222] hover:bg-[#333] border border-[#444] hover:border-[#D4AF37] text-[#D4AF37] text-[10px] uppercase font-mono font-bold rounded flex items-center gap-1.5 transition-all cursor-pointer shrink-0 shadow"
                    title="Escolher pasta no disco para hospedar o projeto"
                  >
                    <FolderOpen size={13} />
                    <span>Escolher Diretório…</span>
                  </button>
                  {newProjectBaseDir && (
                    <button
                      type="button"
                      onClick={() => setNewProjectBaseDir("")}
                      className="px-2.5 py-2 bg-[#1a1a1a] hover:bg-[#252525] border border-[#333] hover:border-zinc-500 text-zinc-400 hover:text-white text-[10px] uppercase font-mono rounded flex items-center gap-1 transition-all cursor-pointer shrink-0 shadow"
                      title="Voltar para a pasta padrão do aplicativo (projects/)"
                    >
                      <span>Padrão</span>
                    </button>
                  )}
                </div>
                <p className="text-[9px] text-zinc-500">
                  Uma subpasta com a data invertida (<code className="text-[#D4AF37] font-mono">{deriveFolderFromDate(newProjectDate)}</code>) será criada automaticamente dentro do diretório selecionado.
                </p>
              </div>

              {/* Dynamic AI Prompt & Transcription Model Selector */}
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-slate-400 font-mono block">
                  {newProjectAudioFile || newProjectAudioPath ? "Motor de IA para Transcrição e Roteiro" : "Motor de IA para Roteiro e Cenas"}
                </label>
                <div className="flex flex-col gap-1.5 bg-[#0a0a0a] p-2 border border-[#333] rounded">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono">
                    <button
                      type="button"
                      onClick={() => setNewProjectEngine("gemini")}
                      className={`py-2 px-2 rounded text-[10px] uppercase tracking-wider font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 border select-none ${
                        newProjectEngine === "gemini" || newProjectEngine?.includes("gemini")
                          ? "bg-[#D4AF37]/20 border-[#D4AF37] text-[#D4AF37] shadow"
                          : "bg-[#141414] border-[#333] text-zinc-400 hover:text-white hover:border-zinc-500"
                      }`}
                      title={newProjectAudioFile || newProjectAudioPath ? "Usar Gemini (Google AI Studio) para transcrição e segmentação" : "Usar Gemini (Google AI Studio) para criação de cenas"}
                    >
                      <span>♊ Gemini</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewProjectEngine("openai")}
                      className={`py-2 px-2 rounded text-[10px] uppercase tracking-wider font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 border select-none ${
                        newProjectEngine === "openai" || newProjectEngine?.includes("gpt") || newProjectEngine?.includes("o1") || newProjectEngine?.includes("whisper")
                          ? "bg-[#D4AF37]/20 border-[#D4AF37] text-[#D4AF37] shadow"
                          : "bg-[#141414] border-[#333] text-zinc-400 hover:text-white hover:border-zinc-500"
                      }`}
                      title={newProjectAudioFile || newProjectAudioPath ? "Usar Whisper (OpenAI) para transcrição" : "Usar ChatGPT (OpenAI) para criação de cenas"}
                    >
                      <span>{newProjectAudioFile || newProjectAudioPath ? "🎨 OpenAI (Whisper)" : "🎨 OpenAI (ChatGPT)"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewProjectEngine("ollama")}
                      className={`py-2 px-2 rounded text-[10px] uppercase tracking-wider font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 border select-none ${
                        newProjectEngine === "ollama" || newProjectEngine?.includes("ollama")
                          ? "bg-[#D4AF37]/20 border-[#D4AF37] text-[#D4AF37] shadow"
                          : "bg-[#141414] border-[#333] text-zinc-400 hover:text-white hover:border-zinc-500"
                      }`}
                      title="Usar Ollama Local offline para processar o roteiro"
                    >
                      <span>🦙 Ollama Local</span>
                    </button>
                  </div>
                  {Boolean(newProjectAudioFile || newProjectAudioPath) && (newProjectEngine === "openai" || newProjectEngine?.includes("gpt") || newProjectEngine?.includes("whisper")) && (
                    <div className="mt-2 pt-2 border-t border-[#222]">
                      <OpenAiTranscriptionModelRadios
                        value={openAiAudioModel}
                        onChange={(model) => {
                          setOpenAiAudioModel(model);
                          try { localStorage.setItem("ethos_openai_audio_model", model); } catch {}
                        }}
                        compact
                      />
                    </div>
                  )}
                  {(newProjectEngine === "openai" || newProjectEngine?.includes("gpt") || newProjectEngine?.includes("whisper")) && !openAiKey && (
                    <p className="text-[9.5px] text-rose-400 font-mono mt-1 px-1">
                      ⚠️ Chave OpenAI ausente em Conexões! Configure sua key no painel de Configurações.
                    </p>
                  )}
                </div>
              </div>

              {/* Footer Buttons */}
              <div className="flex items-center justify-between border-t border-zinc-850 pt-4 mt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowNewProjectModal(false);
                    setActiveView("config");
                  }}
                  className="px-3 py-2 bg-[#1c1c1c] hover:bg-[#2a2a2a] border border-[#444] text-[#D4AF37] hover:border-[#D4AF37] text-[10px] uppercase font-mono font-bold rounded transition-all cursor-pointer flex items-center gap-1.5 shadow"
                  title="Abrir o painel completo de configurações do sistema"
                >
                  <Settings size={13} />
                  <span>Configurações</span>
                </button>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowNewProjectModal(false)}
                    className="px-4 py-2 border border-[#333] bg-transparent hover:bg-zinc-900 text-slate-400 hover:text-white text-[10px] uppercase tracking-wider font-mono rounded transition-all cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 bg-[#D4AF37] text-black hover:bg-white text-[10px] uppercase tracking-wider font-mono font-bold rounded transition-all cursor-pointer flex items-center gap-1.5"
                  >
                    <Film size={11} />
                    <span>{newProjectAudioFile || newProjectAudioPath ? "Criar e Transcrever Áudio" : "Criar Novo Projeto"}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Complete Script Dialog / Modal Overlay */}
      {showScriptModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-md p-4 sm:p-6 overflow-y-auto animate-fadeIn">
          <div className="bg-[#121212] border border-[#D4AF37]/45 rounded-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto shadow-2xl relative flex flex-col animate-scaleUp no-super-scroll">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-800 shrink-0">
              <div className="flex items-center gap-2.5">
                <FileText className="text-[#D4AF37]" size={18} />
                <h3 className="text-sm font-serif tracking-widest uppercase text-[#D4AF37] font-semibold">
                  Roteiro do Projeto Ativo
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowScriptModal(false)}
                className="text-slate-400 hover:text-white text-xl font-bold cursor-pointer transition-colors p-1"
                title="Fechar Roteiro"
              >
                &times;
              </button>
            </div>
            {/* Content */}
            <div className="p-6">
              <ScriptInputArea 
                onGenerate={(text, style, referenceImage, selectedEngine) => {
                  handleGenerateStoryboard(text, style, referenceImage, selectedEngine);
                  setShowScriptModal(false);
                }} 
                onGenerateWithAudio={(params) => {
                  handleGenerateStoryboardWithAudio(params);
                  setShowScriptModal(false);
                }}
                isGenerating={isGenerating} 
                scriptText={scriptText}
                setScriptText={setScriptText}
                selectedStyle={selectedStyle}
                setSelectedStyle={setSelectedStyle}
                scriptReferenceImage={scriptReferenceImage}
                setScriptReferenceImage={setScriptReferenceImage}
                hasScenes={scenes.length > 0}
                useOpenAiForPrompts={useOpenAiForPrompts}
                openAiKey={openAiKey}
                openAiAudioModel={openAiAudioModel}
                onOpenAiAudioModelChange={(model) => {
                  setOpenAiAudioModel(model);
                  try { localStorage.setItem("ethos_openai_audio_model", model); } catch {}
                }}
                openAiTextModel={openAiModel}
                onOpenAiTextModelChange={(model) => {
                  setOpenAiModel(model);
                  try { localStorage.setItem("ethos_openai_model", model); } catch {}
                }}
                availableOpenAiTextModels={availableModels.openai?.text || []}
                preferredEngine={useOpenAiForPrompts && openAiKey ? "openai" : "gemini"}
                artisticStyles={artisticStyles}
                onGoToSettings={() => {
                  setActiveView("config");
                  setShowScriptModal(false);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Clear Cache Confirmation Modal */}
      {showClearCacheModal && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/85 backdrop-blur-md p-4 animate-fadeIn">
          <div className="bg-[#121212] border border-[#D4AF37]/45 rounded-xl max-w-md w-full p-6 shadow-2xl relative flex flex-col space-y-4 animate-scaleUp text-center">
            <div className="w-12 h-12 rounded-full bg-rose-950/30 border border-rose-900/40 flex items-center justify-center text-rose-400 mx-auto">
              <Trash2 size={20} />
            </div>
            
            <h3 className="text-sm font-serif tracking-widest uppercase text-white font-semibold">
              Limpar Cache de Imagens?
            </h3>
            
            <p className="text-xs text-slate-400 leading-relaxed font-sans">
              Esta ação apagará todas as imagens guardadas temporariamente no seu navegador para liberar espaço. 
              O texto das cenas será preservado, mas as imagens precisarão ser carregadas/geradas novamente.
            </p>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowClearCacheModal(false)}
                className="flex-1 py-2 border border-[#333] bg-transparent hover:bg-zinc-900 text-slate-400 hover:text-white text-[10px] uppercase tracking-wider font-mono rounded transition-all cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await clearCache();
                    const clearedScenes = scenes.map(s => ({
                      ...s,
                      generatedImageUrl: undefined,
                      imageVersions: []
                    }));
                    setScenes(clearedScenes);
                    setSessionImageArchive([]);
                    setLocalStorageItemSafely("ethos_storyboard_scenes", JSON.stringify(clearedScenes));
                    localStorage.removeItem("ethos_storyboard_image_archive");
                    setCacheSizeMB(0);
                    setNotification("✓ Cache de imagens locais limpo com sucesso!");
                    setShowClearCacheModal(false);
                  } catch (err: any) {
                    setError(`Erro ao limpar cache: ${err.message}`);
                    setShowClearCacheModal(false);
                  }
                }}
                className="flex-1 py-2 bg-rose-900 hover:bg-rose-800 text-rose-100 text-[10px] uppercase tracking-wider font-mono font-bold rounded transition-all cursor-pointer"
              >
                Confirmar e Limpar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Model Compatibility Reconciliation Modal Overlay */}
      {reconciliationModalData && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/90 backdrop-blur-md p-4 sm:p-6 overflow-y-auto animate-fadeIn">
          <div className="bg-[#141414] border border-[#D4AF37]/60 rounded-xl max-w-xl w-full p-6 shadow-2xl space-y-5 animate-scaleUp text-[#E4DCD3]">
            
            {/* Header */}
            <div className="flex items-start gap-3 pb-3 border-b border-zinc-800">
              <div className="p-2.5 bg-amber-500/10 border border-amber-500/30 rounded-lg text-[#D4AF37] shrink-0">
                <AlertCircle size={22} />
              </div>
              <div>
                <h3 className="text-base font-serif tracking-wide text-white font-bold">
                  Compatibilidade de Modelos de IA
                </h3>
                <p className="text-xs text-zinc-400 mt-0.5 leading-relaxed">
                  O projeto <strong className="text-[#D4AF37]">"{reconciliationModalData.projectName}"</strong> possui cenas configuradas com modelos que não estão ativos no seu ambiente atual.
                </p>
              </div>
            </div>

            {/* Affected Models List */}
            <div className="bg-[#0a0a0a] border border-zinc-800/80 rounded-lg p-3.5 space-y-2 max-h-48 overflow-y-auto font-mono text-xs">
              {[...reconciliationModalData.inactivePromptModels, ...reconciliationModalData.offlinePromptModels].map((m) => (
                <div key={`p-${m}`} className="flex items-center justify-between py-1 border-b border-zinc-900 last:border-0 gap-2">
                  <span className="text-slate-300 font-bold truncate">📝 Prompt: <code className="text-amber-300">{m}</code></span>
                  <span className={`text-[9px] px-2 py-0.5 rounded font-bold uppercase shrink-0 ${
                    reconciliationModalData.inactivePromptModels.includes(m)
                      ? "bg-amber-950/60 text-amber-400 border border-amber-800/60"
                      : "bg-rose-950/60 text-rose-400 border border-rose-800/60"
                  }`}>
                    {reconciliationModalData.inactivePromptModels.includes(m) ? "Desativado nas Configurações" : "Modelo Offline / Não Encontrado"}
                  </span>
                </div>
              ))}

              {[...reconciliationModalData.inactiveImageModels, ...reconciliationModalData.offlineImageModels].map((m) => (
                <div key={`i-${m}`} className="flex items-center justify-between py-1 border-b border-zinc-900 last:border-0 gap-2">
                  <span className="text-slate-300 font-bold truncate">🎨 Render: <code className="text-emerald-300">{m}</code></span>
                  <span className={`text-[9px] px-2 py-0.5 rounded font-bold uppercase shrink-0 ${
                    reconciliationModalData.inactiveImageModels.includes(m)
                      ? "bg-amber-950/60 text-amber-400 border border-amber-800/60"
                      : "bg-rose-950/60 text-rose-400 border border-rose-800/60"
                  }`}>
                    {reconciliationModalData.inactiveImageModels.includes(m) ? "Desativado nas Configurações" : "Modelo Offline / Não Encontrado"}
                  </span>
                </div>
              ))}
            </div>

            {/* Decision Action Buttons */}
            <div className="space-y-3 pt-1">
              
              {/* Option 1: Ativar Modelos nas Configurações (Default Button) */}
              {(reconciliationModalData.inactivePromptModels.length > 0 || reconciliationModalData.inactiveImageModels.length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    const newPromptModels = Array.from(new Set([...enabledPromptModels, ...reconciliationModalData.inactivePromptModels]));
                    const newImageModels = Array.from(new Set([...enabledImageModels, ...reconciliationModalData.inactiveImageModels]));
                    setEnabledPromptModels(newPromptModels);
                    setEnabledImageModels(newImageModels);
                    setLocalStorageItemSafely("ethos_enabled_prompt_models", JSON.stringify(newPromptModels));
                    setLocalStorageItemSafely("ethos_enabled_image_models", JSON.stringify(newImageModels));
                    reconciliationModalData.pendingLoadAction();
                    setReconciliationModalData(null);
                    setNotification("✓ Modelos ativados no seu perfil e projeto carregado!");
                  }}
                  className="w-full py-2.5 px-4 bg-[#D4AF37] hover:bg-amber-400 text-black font-bold text-xs rounded uppercase tracking-wider transition-all flex items-center justify-center gap-2 shadow-lg cursor-pointer"
                >
                  <Check size={14} />
                  <span>1. Ativar Modelos nas Minhas Configurações (Recomendado)</span>
                </button>
              )}

              {/* Option 2: Substituir por Modelos Ativos */}
              <div className="p-3 bg-[#0d0d0d] border border-zinc-800 rounded-lg space-y-2">
                <span className="text-[10px] uppercase font-mono tracking-wider text-zinc-400 font-bold block">
                  2. Substituir por Modelos Ativos Atuais:
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div>
                    <label className="text-[9px] text-zinc-500 font-mono block mb-1">Substituto de Prompt (Texto):</label>
                    <select
                      value={substitutePromptModel}
                      onChange={(e) => setSubstitutePromptModel(e.target.value)}
                      className="w-full bg-black border border-zinc-700 rounded px-2 py-1 text-xs text-white"
                    >
                      {enabledPromptModels.map(m => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[9px] text-zinc-500 font-mono block mb-1">Substituto de Render (Imagem):</label>
                    <select
                      value={substituteImageModel}
                      onChange={(e) => setSubstituteImageModel(e.target.value)}
                      className="w-full bg-black border border-zinc-700 rounded px-2 py-1 text-xs text-white"
                    >
                      {enabledImageModels.map(m => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const affectedPromptSet = new Set([...reconciliationModalData.inactivePromptModels, ...reconciliationModalData.offlinePromptModels]);
                    const affectedImageSet = new Set([...reconciliationModalData.inactiveImageModels, ...reconciliationModalData.offlineImageModels]);
                    
                    setScenes(prev => prev.map(s => ({
                      ...s,
                      promptAiModel: affectedPromptSet.has(s.promptAiModel || "") ? substitutePromptModel : s.promptAiModel,
                      selectedModel: affectedImageSet.has(s.selectedModel || "") ? substituteImageModel as any : s.selectedModel
                    })));

                    reconciliationModalData.pendingLoadAction();
                    setReconciliationModalData(null);
                    setNotification("✓ Modelos substituídos e projeto carregado!");
                  }}
                  className="w-full py-1.5 bg-zinc-800 hover:bg-zinc-700 text-white font-bold text-xs rounded uppercase tracking-wider transition-all cursor-pointer mt-1"
                >
                  Substituir e Abrir Projeto
                </button>
              </div>

              {/* Option 3: Ajustar Configurações / Option 4: Seguir sem Modificar */}
              <div className="flex gap-2 flex-col sm:flex-row">
                <button
                  type="button"
                  onClick={() => {
                    const configSection = document.getElementById("advanced-settings-panel");
                    if (configSection) {
                      configSection.scrollIntoView({ behavior: "smooth" });
                    }
                    setNotification("Edite os modelos no painel abaixo. As escolhas serão atualizadas no modal!");
                  }}
                  className="flex-1 py-2 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 font-mono text-xs rounded border border-zinc-700 transition-all cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Sliders size={12} />
                  <span>3. Ajustar Configurações</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    reconciliationModalData.pendingLoadAction();
                    setReconciliationModalData(null);
                    setNotification("⚠️ Projeto carregado. Modelos ausentes destacados em vermelho nas cartelas.");
                  }}
                  className="flex-1 py-2 bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 font-mono text-xs rounded border border-rose-800 transition-all cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <span>Seguir Sem Modificar (Destacar Vermelho)</span>
                </button>
              </div>

            </div>

          </div>
        </div>
      )}

      {/* Server Logs Viewer Modal */}
      {showLogsModal && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 backdrop-blur-md p-4 sm:p-6 overflow-y-auto animate-fadeIn">
          <div className="bg-[#121212] border border-[#D4AF37]/50 rounded-xl max-w-4xl w-full max-h-[85vh] overflow-y-auto shadow-2xl relative flex flex-col animate-scaleUp font-mono">
            <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-800 shrink-0">
              <div className="flex items-center gap-2.5">
                <FileText className="text-[#D4AF37]" size={18} />
                <h3 className="text-sm font-mono tracking-widest uppercase text-[#D4AF37] font-bold">
                  Logs de Erro do Servidor
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowLogsModal(false)}
                className="text-slate-400 hover:text-white text-xl font-bold cursor-pointer transition-colors p-1"
                title="Fechar Logs"
              >
                &times;
              </button>
            </div>
            <div className="p-6 bg-black/90 text-zinc-300 text-xs overflow-x-auto whitespace-pre-wrap font-mono font-normal leading-relaxed border-b border-zinc-800 max-h-[60vh]">
              {logsText || "Nenhum erro registrado até o momento."}
            </div>
            <div className="px-6 py-4 flex items-center justify-between shrink-0 bg-neutral-900/50">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(logsText);
                  setNotification("✓ Logs copiados para a área de transferência!");
                }}
                className="px-4 py-2 border border-[#D4AF37]/40 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black text-[#D4AF37] text-[10px] uppercase tracking-wider font-mono font-bold rounded transition-all cursor-pointer flex items-center gap-1.5"
              >
                <Copy size={11} />
                <span>Copiar Logs</span>
              </button>
              <button
                type="button"
                onClick={() => setShowLogsModal(false)}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white text-[10px] uppercase tracking-wider font-mono font-bold rounded transition-all cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Immersive Session Image Gallery Modal */}
      {isGalleryOpen && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4 sm:p-6 md:p-8 animate-fadeIn"
          role="dialog"
          onWheel={(e) => e.stopPropagation()}
        >
          <div className="bg-[#121212] border border-[#D4AF37]/25 rounded-xl max-w-6xl w-full h-[85vh] flex flex-col shadow-[0_0_50px_rgba(212,175,55,0.15)] animate-scaleUp overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#333]/60 bg-black/40 shrink-0">
              <div className="flex items-center gap-2">
                <History className="text-[#D4AF37]" size={18} />
                <div>
                  <h2 className="text-sm font-mono font-bold tracking-widest uppercase text-[#D4AF37]">
                    Acervo Imagens da Sessão
                  </h2>
                  <p className="text-[10px] text-slate-400 font-sans mt-0.5 leading-none">
                    Todas as imagens geradas, refinadas ou preservadas nesta sessão.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsGalleryOpen(false)}
                className="p-1 rounded bg-[#222] hover:bg-rose-950 text-slate-400 hover:text-rose-400 cursor-pointer transition-colors"
                title="Fechar Acervo"
              >
                <X size={16} />
              </button>
            </div>

            {/* Gallery Grid Content */}
            <div className="flex-1 overflow-y-auto p-6 space-y-8 scrollbar-thin">
              {/* Active Scenes Collection */}
              <div className="space-y-6">
                <h3 className="text-xs font-mono font-bold uppercase tracking-widest text-slate-400 border-b border-[#222] pb-2 flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                  Cenas Ativas no Storyboard ({scenes.length})
                </h3>

                {scenes.length === 0 ? (
                  <p className="text-xs text-slate-500 italic font-sans pl-2">
                    Nenhuma cena ativa para exibir fotos.
                  </p>
                ) : (
                  scenes.map((scene, idx) => {
                    const sceneImages = getImagesForScene(scene.id);
                    if (sceneImages.length === 0) return null;

                    return (
                      <div key={`active-scene-group-${scene.id}-${idx}`} className="bg-black/40 border border-[#222] rounded-lg p-4 space-y-3">
                        {/* Scene Header */}
                        <div className="flex items-start justify-between gap-4">
                          <div className="min-w-0">
                            <span className="text-[10px] uppercase font-mono font-bold text-[#D4AF37] tracking-wider px-1.5 py-0.5 bg-[#D4AF37]/10 rounded border border-[#D4AF37]/20">
                              Cena {scene.sceneNumber || (idx + 1)}
                            </span>
                            <p className="text-xs text-slate-300 mt-1.5 line-clamp-1 italic font-serif">
                              "{scene.text}"
                            </p>
                          </div>
                          <span className="text-[10px] font-mono text-slate-500 shrink-0">
                            {sceneImages.length} {sceneImages.length === 1 ? "foto" : "fotos"}
                          </span>
                        </div>

                        {/* Images Grid for this Active Scene */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                          {sceneImages.map((img, imgIdx) => {
                            const isActiveInScene = scene.generatedImageUrl === img.url;
                            return (
                              <div
                                key={`${img.id}-${imgIdx}`}
                                className={`relative group border rounded-lg overflow-hidden bg-black aspect-video flex flex-col ${
                                  isActiveInScene
                                    ? "border-[#D4AF37] ring-1 ring-[#D4AF37]/35"
                                    : "border-[#222] hover:border-[#333]"
                                }`}
                              >
                                {/* Image display */}
                                <img
                                  src={img.url}
                                  alt="Preview"
                                  className="w-full h-full object-cover select-none cursor-pointer"
                                  referrerPolicy="no-referrer"
                                  onClick={() => setZoomedImageUrl(img.url)}
                                  title="Clique para ampliar em tela cheia"
                                />

                                {/* Active badge on top right */}
                                {isActiveInScene && (
                                  <span className="absolute top-1.5 right-1.5 bg-emerald-500 text-black text-[8px] font-mono font-bold uppercase px-1 py-0.5 rounded shadow z-10 pointer-events-none">
                                    Ativa
                                  </span>
                                )}

                                {/* Hover action sheet */}
                                <div className="absolute inset-0 bg-black/95 opacity-0 group-hover:opacity-100 flex flex-col justify-between p-2.5 transition-all duration-200">
                                  {/* Top part: details */}
                                  <div className="text-[9px] font-mono text-slate-400 space-y-0.5 leading-normal flex-1 flex flex-col">
                                    <div 
                                      onClick={() => setZoomedImageUrl(img.url)}
                                      className="text-slate-300 flex justify-between cursor-pointer hover:text-white transition-colors"
                                      title="Clique para ampliar em tela cheia"
                                    >
                                      <span>IA: {img.model || "Flux / MJ"}</span>
                                      <span className="text-slate-500">{img.timestamp}</span>
                                    </div>
                                    <PromptHoverTooltip promptText={img.prompt || ""} />
                                  </div>

                                  {/* Bottom part: actions */}
                                  <div className="space-y-1 pt-1.5 border-t border-[#222]">
                                    {!isActiveInScene ? (
                                      <button
                                        type="button"
                                        onClick={() => handleActivateArchiveImage(scene.id, img.url, img)}
                                        className="w-full py-1 bg-[#D4AF37]/10 hover:bg-[#D4AF37] hover:text-black border border-[#D4AF37]/30 text-[#D4AF37] text-[8px] uppercase tracking-wider font-mono font-bold rounded cursor-pointer transition-all text-center"
                                      >
                                        ✓ Ativar na Cena
                                      </button>
                                    ) : (
                                      <span className="w-full py-1 block text-center text-emerald-400 bg-emerald-950/20 border border-emerald-900/30 text-[8px] uppercase tracking-wider font-mono font-bold rounded">
                                        ✓ Imagem Ativa
                                      </span>
                                    )}

                                    <div className="grid grid-cols-2 gap-1">
                                      <button
                                        type="button"
                                        onClick={() => setZoomedImageUrl(img.url)}
                                        className="py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 text-[8px] uppercase tracking-wider font-mono font-bold rounded cursor-pointer transition-all text-center"
                                        title="Ampliar em tela cheia"
                                      >
                                        🔍 Ampliar
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const cleanTitle = (scene.text || "")
                                            .toLowerCase()
                                            .normalize("NFD")
                                            .replace(/[\u0300-\u036f]/g, "")
                                            .replace(/[^a-z0-9]/g, "-")
                                            .replace(/-+/g, "-")
                                            .substring(0, 24)
                                            .replace(/^-|-$/g, "");
                                          const num = consecutiveNumbering 
                                            ? String(idx + 1).padStart(2, "0") 
                                            : (scene.sceneNumber || String(idx + 1));
                                          const letter = img.letter || "A";
                                          const filename = `cena-${num}_${letter}${cleanTitle ? `-${cleanTitle}` : ""}.png`;
                                          handleDownloadArchiveImage(img.url, filename);
                                        }}
                                        className="py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 text-[8px] uppercase tracking-wider font-mono font-bold rounded cursor-pointer transition-all text-center"
                                        title="Baixar Foto"
                                      >
                                        💾 Baixar
                                      </button>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        navigator.clipboard.writeText(img.prompt);
                                        setNotification("✓ Prompt copiado para a área de transferência!");
                                      }}
                                      className="w-full py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 text-[8px] uppercase tracking-wider font-mono font-bold rounded cursor-pointer transition-all flex items-center justify-center gap-1"
                                      title="Copiar Prompt"
                                    >
                                      <Copy size={8} />
                                      <span>Copiar</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => handleDeleteArchiveImage(img.url)}
                                      className="col-span-2 py-1 bg-rose-950/20 hover:bg-rose-900 border border-rose-900/30 hover:border-rose-700 text-rose-300 text-[8px] uppercase tracking-wider font-mono font-bold rounded cursor-pointer transition-all flex items-center justify-center gap-1"
                                      title="Remover permanentemente"
                                    >
                                      <Trash2 size={8} />
                                      <span>Remover</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Discarded / Orphan Images Collection */}
              <div className="space-y-4 pt-4">
                <h3 className="text-xs font-mono font-bold uppercase tracking-widest text-slate-400 border-b border-[#222] pb-2 flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
                  Imagens Descartadas / Históricas ({getDiscardedImages().length})
                  <span className="text-[9px] font-sans font-normal text-slate-500 lowercase normal-case tracking-normal">
                    (de cenas apagadas ou fundidas)
                  </span>
                </h3>

                {getDiscardedImages().length === 0 ? (
                  <p className="text-xs text-slate-500 italic font-sans pl-2">
                    Nenhuma imagem descartada nesta sessão.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                    {getDiscardedImages().map((img, imgIdx) => (
                      <div
                        key={`${img.id}-${imgIdx}`}
                        className="relative group border border-dashed border-[#333] hover:border-[#444] rounded-lg overflow-hidden bg-black/60 aspect-video flex flex-col"
                      >
                        <img
                          src={img.url}
                          alt="Descartada"
                          className="w-full h-full object-cover select-none pointer-events-none opacity-60 group-hover:opacity-100 transition-opacity"
                          referrerPolicy="no-referrer"
                        />

                        {/* Scene tag of discarded scene */}
                        <span className="absolute top-1.5 left-1.5 bg-[#222]/90 border border-slate-700 text-slate-300 text-[8px] font-mono font-bold uppercase px-1 rounded shadow">
                          Cena {img.originalSceneNumber || "Removida"}
                        </span>

                        {/* Hover action sheet */}
                        <div className="absolute inset-0 bg-black/95 opacity-0 group-hover:opacity-100 flex flex-col p-2 overflow-y-auto scrollbar-thin scrollbar-thumb-zinc-700 transition-all duration-200">
                          {/* Details (Simplified to 1 line to save space) */}
                          <div 
                            className="text-[9px] font-mono text-slate-400 mb-auto"
                            title={`IA: ${img.model || "Flux"}\nRef: "${img.text}"\nPrompt: ${img.prompt}`}
                          >
                            <div className="line-clamp-1 italic text-slate-300">
                              {img.prompt || "Sem prompt"}
                            </div>
                          </div>

                          {/* Actions */}
                          <div className="flex flex-col gap-1 pt-1.5 mt-1 border-t border-[#222]">
                            <button
                              type="button"
                              onClick={() => handleRestoreAsNewScene(img)}
                              className="w-full py-1 bg-emerald-950/20 hover:bg-emerald-800 border border-emerald-900/40 text-emerald-300 text-[8px] uppercase tracking-wider font-mono font-bold rounded cursor-pointer transition-all text-center"
                              title="Criar nova cena no storyboard com esta foto e narração"
                            >
                              Restaurar Cena
                            </button>

                            <div className="grid grid-cols-3 gap-1">
                              <button
                                type="button"
                                onClick={() => setZoomedImageUrl(img.url)}
                                className="py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 flex items-center justify-center rounded cursor-pointer transition-all"
                                title="Ampliar em tela cheia"
                              >
                                🔍
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const cleanTitle = (img.text || "")
                                    .toLowerCase()
                                    .normalize("NFD")
                                    .replace(/[\u0300-\u036f]/g, "")
                                    .replace(/[^a-z0-9]/g, "-")
                                    .replace(/-+/g, "-")
                                    .substring(0, 24)
                                    .replace(/^-|-$/g, "");
                                  const num = img.originalSceneNumber || "X";
                                  const letter = img.letter || "A";
                                  const filename = `cena-${num}_${letter}${cleanTitle ? `-${cleanTitle}` : ""}.png`;
                                  handleDownloadArchiveImage(img.url, filename);
                                }}
                                className="py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 flex items-center justify-center rounded cursor-pointer transition-all"
                                title="Baixar imagem"
                              >
                                💾
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(img.prompt);
                                  setNotification("✓ Prompt copiado para a área de transferência!");
                                }}
                                className="py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 flex items-center justify-center rounded cursor-pointer transition-all"
                                title="Copiar Prompt"
                              >
                                <Copy size={10} />
                              </button>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleDeleteArchiveImage(img.url)}
                              className="w-full py-1 bg-rose-950/25 hover:bg-rose-900 border border-rose-900/30 hover:border-rose-700 text-rose-300 text-[8px] uppercase tracking-wider font-mono font-bold rounded cursor-pointer transition-all flex items-center justify-center gap-1"
                            >
                              <Trash2 size={8} />
                              <span>Remover</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Footer / Controls */}
            <div className="px-6 py-4 border-t border-[#333]/60 bg-black/40 flex items-center justify-between shrink-0 font-mono text-[9px] text-slate-500 uppercase tracking-widest">
              <span>Total de {sanitizeArchiveArray(sessionImageArchive).length} imagens no acervo completo</span>
              {!showConfirmPurgeDiscarded ? (
                <button
                  type="button"
                  onClick={() => setShowConfirmPurgeDiscarded(true)}
                  disabled={getDiscardedImages().length === 0}
                  className="px-3 py-1 border border-rose-950/40 hover:bg-rose-950/20 text-rose-400 font-bold rounded cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                  title="Apagar permanentemente todas as imagens descartadas para liberar memória"
                >
                  Limpar Descartadas
                </button>
              ) : (
                <div className="flex items-center gap-2 select-none normal-case">
                  <span className="text-[10px] text-rose-300 font-sans">Deseja apagar as descartadas?</span>
                  <button
                    type="button"
                    onClick={() => {
                      const activeUrls = new Set(scenes.map(s => s.generatedImageUrl).filter(Boolean));
                      scenes.forEach(s => {
                        if (s.imageVersions) {
                          s.imageVersions.forEach(v => activeUrls.add(v.url));
                        }
                      });
                      setSessionImageArchive(prev => prev.filter(img => activeUrls.has(img.url)));
                      setNotification("✓ Acervo limpo: todas as imagens descartadas foram expurgadas.");
                      setShowConfirmPurgeDiscarded(false);
                    }}
                    className="px-2 py-0.5 bg-rose-900 hover:bg-rose-800 text-rose-100 text-[9px] font-mono font-bold rounded cursor-pointer uppercase"
                  >
                    Sim
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowConfirmPurgeDiscarded(false)}
                    className="px-2 py-0.5 bg-zinc-800 hover:bg-zinc-700 text-slate-300 text-[9px] font-mono rounded cursor-pointer uppercase"
                  >
                    Não
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Floating Notifications Panel */}
      <div id="floating-notifications-container" className="fixed bottom-6 right-6 z-[9999] flex flex-col gap-3 max-w-sm pointer-events-none">
        <AnimatePresence>
          {floatingNotifications.map((n) => (
            <motion.div
              key={n.id}
              initial={{ opacity: 0, x: 50, scale: 0.9 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 50, scale: 0.9, transition: { duration: 0.2 } }}
              className="pointer-events-auto flex gap-3.5 bg-black/95 border border-zinc-800 hover:border-[#D4AF37]/50 p-3 rounded-lg shadow-2xl backdrop-blur-md text-stone-200 text-xs w-80 relative overflow-hidden group cursor-pointer transition-all"
              onClick={() => {
                setActiveStudioSceneId(n.sceneId);
                setFloatingNotifications((prev) => prev.filter((item) => item.id !== n.id));
              }}
            >
              {/* Colored left bar */}
              <div className={`absolute top-0 left-0 bottom-0 w-1 ${n.type === "image" ? "bg-[#D4AF37]" : "bg-blue-500"}`} />
              
              {n.type === "image" && n.imageUrl ? (
                <div className="w-16 h-16 shrink-0 rounded overflow-hidden border border-zinc-850/80 bg-zinc-950 relative">
                  <img src={n.imageUrl} alt="Render" className="w-full h-full object-cover opacity-60 group-hover:opacity-100 transition-opacity" referrerPolicy="no-referrer" />
                  <div className="absolute inset-0 bg-black/30 group-hover:bg-transparent transition-colors" />
                </div>
              ) : (
                <div className="w-16 h-16 shrink-0 rounded bg-zinc-900/40 border border-zinc-850/80 flex items-center justify-center text-blue-400">
                  <FileText size={20} />
                </div>
              )}
              
              <div className="flex-1 flex flex-col justify-center min-w-0 pr-4">
                <span className="font-mono text-[9px] uppercase tracking-wider text-zinc-500 font-bold mb-0.5">
                  Estúdio AI • Cena {n.sceneNumber}
                </span>
                <p className="text-[11px] leading-snug font-sans text-stone-300 font-medium">
                  {n.message}
                </p>
                <span className="text-[9px] text-[#D4AF37] font-mono mt-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  Clique para abrir no Estúdio →
                </span>
              </div>
              
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setFloatingNotifications((prev) => prev.filter((item) => item.id !== n.id));
                }}
                className="absolute top-2 right-2 text-zinc-500 hover:text-white transition-colors cursor-pointer"
              >
                <X size={12} />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Global isGenerating Modal Overlay */}
      {isGenerating && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-[99999] flex flex-col items-center justify-center animate-fadeIn">
          <div className="bg-[#121212] border border-[#D4AF37]/50 rounded-xl p-8 max-w-md text-center shadow-2xl space-y-4">
            <div className="w-14 h-14 rounded-full bg-[#D4AF37]/10 border border-[#D4AF37]/40 flex items-center justify-center text-[#D4AF37] mx-auto animate-pulse">
              <Loader2 size={28} className="animate-spin text-[#D4AF37]" />
            </div>
            <h3 className="text-base font-serif italic text-white font-bold">Processando Narração & Re-sincronizando...</h3>
            <p className="text-xs text-[#D4AF37] font-mono leading-relaxed">
              {notification || "Calculando alinhamento de áudio N-Gram de 8 palavras..."}
            </p>
            <div className="text-[10px] text-zinc-400 font-mono uppercase tracking-widest animate-pulse">
              Aguarde enquanto os timecodes são corrigidos no disco...
            </div>
          </div>
        </div>
      )}

      {/* Global Lightbox Zoom Modal Overlay */}
      {zoomedImageUrl && (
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
        </div>
      )}
    </div>
  );
}
