import type { SceneAssetRef } from "./lib/libraryTypes";
export type VisualAnnotationIntent = "change" | "preserve";

export interface VisualReferenceImage {
  id: string;
  url: string;
  name?: string;
}

export interface VisualPointAnnotation {
  id: string;
  kind: "point";
  x: number;
  y: number;
  intent: VisualAnnotationIntent;
  text: string;
  referenceImage?: VisualReferenceImage;
}

export interface VisualAreaAnnotation {
  id: string;
  kind: "area";
  x: number;
  y: number;
  width: number;
  height: number;
  intent: VisualAnnotationIntent;
  text: string;
  referenceImage?: VisualReferenceImage;
}

export type VisualAnnotation = VisualPointAnnotation | VisualAreaAnnotation;

export interface VisualMarkerCandidate {
  baseImageUrl?: string;
  assetRefsUsed?: SceneAssetRef[];
  id?: string;
  url: string;
  model?: string;
  engineName?: string;
  promptUsed?: string;
  descriptionUsed?: string;
  reasoning?: string;
  timestamp: string;
  naturalWidth?: number;
  naturalHeight?: number;
  annotationsSnapshot?: VisualAnnotation[];
  preserveRest?: boolean;
  generalPrompt?: string;
  generalReferencesSnapshot?: VisualReferenceImage[];
}

export interface VisualStudioCheckpoint {
  baseImage: {
    url: string;
    naturalWidth?: number;
    naturalHeight?: number;
  };
  annotations: VisualAnnotation[];
  preserveRest: boolean;
  generalPrompt?: string;
  generalReferences?: VisualReferenceImage[];
  updatedAt: string;
}

export interface VisualStudioAttempt {
  assetRefsUsed?: SceneAssetRef[];
  id: string;
  imageUrl: string;
  baseImageUrl?: string;
  model?: string;
  engineName?: string;
  promptUsed?: string;
  descriptionUsed?: string;
  reasoning?: string;
  timestamp: string;
  naturalWidth?: number;
  naturalHeight?: number;
  annotationsUsed?: VisualAnnotation[];
  preserveRestUsed?: boolean;
  generalPromptUsed?: string;
  generalReferencesUsed?: VisualReferenceImage[];
  /** Preserves experimental edits started on top of this unapproved attempt ("Continuar corrigindo") */
  followUpDraft?: VisualStudioCheckpoint;
}

export interface VisualMarkerDraft {
  baseImage: {
    url: string;
    naturalWidth?: number;
    naturalHeight?: number;
  };
  annotations: VisualAnnotation[];
  preserveRest: boolean;
  generalPrompt?: string;
  generalReferences?: VisualReferenceImage[];
  candidate?: VisualMarkerCandidate;
  /** Return checkpoint to the original working base & its markers before branching onto unapproved attempts */
  originCheckpoint?: VisualStudioCheckpoint;
  /** Currently active unapproved attempt ID when refining on top of an intermediate result */
  activeAttemptId?: string;
  /** Recoverable unapproved attempts (including results used to continue editing or arriving after Esc) */
  unappliedAttempts?: VisualStudioAttempt[];
  updatedAt: string;
}

export interface StudioChatMessage {
  assetRefsUsed?: SceneAssetRef[];
  id: string;
  role: "user" | "assistant";
  text: string;
  reasoning?: string;
  imageUrl?: string;
  model?: string;
  promptUsed?: string;
  descriptionUsed?: string;
  annotationsUsed?: VisualAnnotation[];
  baseImageUrl?: string;
  preserveRestUsed?: boolean;
  generalPromptUsed?: string;
  generalReferencesUsed?: VisualReferenceImage[];
  timestamp: string;
}

export interface ImageVersion {
  baseImageUrl?: string;
  id: string;
  url: string;
  model?: string;
  timestamp: string;
  prompt?: string;
  description?: string;
  engineName?: string;
  renderTimeSeconds?: number;
  letter?: string;
  chatHistory?: StudioChatMessage[];
  assetRefsUsed?: SceneAssetRef[];
}

export interface StoryboardScene {
  id: string;
  text: string;
  description: string;
  prompt: string;
  isEditing?: boolean;
  isLoading?: boolean;
  generatedImageUrl?: string;
  selectedModel?: string;
  engineName?: string;
  renderTimeSeconds?: number;
  generationGuidelines?: string;
  assetRefs?: SceneAssetRef[];
  assetReferenceMode?: "images" | "text";
  globalGenerationGuidelines?: string;
  pendingBatchGuidelines?: string;
  applyDirectivesOnRender?: boolean;
  batchStyleOverrideApplied?: boolean;
  sceneStylePreference?: StylePreference;
  promptAiModel?: string;
  promptAiModelUsed?: string;
  promptTargetTool?: string;
  renderStatus?: "idle" | "queued" | "rendering" | "completed" | "failed";
  promptQueueStatus?: "idle" | "queued" | "generating" | "completed" | "failed";
  generateImageAfterPrompt?: boolean;
  renderError?: string;
  promptError?: string;
  isPromptModified?: boolean;
  sceneNumber?: string;
  chatHistory?: StudioChatMessage[];
  imageVersions?: ImageVersion[];
  visualInstructionImage?: string;
  connectionGroupId?: string;
  connectionGroupIds?: string[];
  imageCount?: number;
  startTime?: number;
  endTime?: number;
  duration?: number;
  wordStartIndex?: number;
  wordEndIndex?: number;
  timedWords?: { word: string; start: number; end: number }[];
  disableImageStatus?: boolean;
  disablePromptStatus?: boolean;
  focalPoint?: { x: number; y: number };
  visualMarkerDraft?: VisualMarkerDraft;
}

export type Scene = StoryboardScene;

export interface StoryboardProject {
  id: string;
  name: string;
  scenes: StoryboardScene[];
  connectionGroups?: ConnectionGroup[];
  archivedImages?: ArchivedImage[];
  stylePreference?: StylePreference;
  promptAiModel?: string;
  promptTargetTool?: string;
  audioNarrationUrl?: string;
  audioNarrationPath?: string;
  originalAudioPath?: string;
  isAudioOffline?: boolean;
  totalAudioDuration?: number;
  fps?: number;
  updatedAt?: string;
}

export interface ConnectionGroup {
  id: string;
  name: string;
  color: string;
  description?: string;
  instruction?: string;
}

export type StylePreference = "auto" | "caravaggio" | "urban_realism" | string;

export interface ArtisticStyle {
  id: string;
  name: string;
  prompt: string;
  autoDetectKeywords: string;
}

export interface ArchivedImage {
  id: string;
  url: string;
  timestamp: string;
  sceneId: string;
  originalSceneNumber: string;
  prompt: string;
  text: string;
  model?: string;
  engineName?: string;
  renderTimeSeconds?: number;
  letter?: string;
}

