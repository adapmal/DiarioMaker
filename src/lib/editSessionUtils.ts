import type { StoryboardScene } from "../types";

export interface ManualEditDraft {
  text: string;
  description: string;
  prompt: string;
}

export type ManualEditField = keyof ManualEditDraft;

export interface EditSessionConflict {
  field: ManualEditField;
  label: string;
  baselineValue: string;
  userValue: string;
  incomingValue: string;
}

export type ConflictResolutionChoice = "user" | "incoming" | "combine";

export interface ReconcileManualEditResult {
  patch: Partial<StoryboardScene> | null;
  conflicts: EditSessionConflict[];
  preservedExternalFields: ManualEditField[];
}

export interface SplitDraftEdits {
  description?: string;
  prompt?: string;
}

export interface MergeDraftEdits {
  text?: string;
  description?: string;
  prompt?: string;
}

const FIELD_LABELS: Record<ManualEditField, string> = {
  text: "Narração/Texto original",
  description: "Prompt Amigável (Descrição)",
  prompt: "Prompt Real (IA)",
};

/**
 * 3-way reconciliation of a manual edit session against:
 * - `baseline`: scene values when the user opened "Editar" (updated for untouched fields)
 * - `currentScene`: live scene values at commit time (may include background AI updates)
 * - `draft`: current text typed by the user
 *
 * Rules:
 * 1. Fields untouched by the user (`draft[k] === baseline[k]`) are NEVER sent, preserving any
 *    background AI updates received during the edit session.
 * 2. Fields edited ONLY by the user (`draft[k] !== baseline[k]` and `currentScene[k] === baseline[k]`)
 *    are committed cleanly.
 * 3. Fields edited by BOTH the user and a background update (`draft[k] !== baseline[k]` and
 *    `currentScene[k] !== baseline[k]` and `draft[k] !== currentScene[k]`) are returned in
 *    `conflicts` so the UI can preserve both texts and let the user choose.
 */
export function reconcileManualEditSession(
  baseline: ManualEditDraft,
  currentScene: Pick<StoryboardScene, "text" | "description" | "prompt" | "disablePromptStatus">,
  draft: ManualEditDraft
): ReconcileManualEditResult {
  const patch: Partial<StoryboardScene> = {};
  const conflicts: EditSessionConflict[] = [];
  const preservedExternalFields: ManualEditField[] = [];

  (["text", "description", "prompt"] as ManualEditField[]).forEach((field) => {
    const baseVal = baseline[field] ?? "";
    const liveVal = currentScene[field] ?? "";
    const draftVal = draft[field] ?? "";

    const userChanged = draftVal !== baseVal;
    const externalChanged = liveVal !== baseVal;

    if (!userChanged) {
      if (externalChanged) {
        preservedExternalFields.push(field);
      }
      return;
    }

    if (externalChanged && draftVal !== liveVal) {
      conflicts.push({
        field,
        label: FIELD_LABELS[field],
        baselineValue: baseVal,
        userValue: draftVal,
        incomingValue: liveVal,
      });
      return;
    }

    if (draftVal !== liveVal) {
      patch[field] = draftVal;
    }
  });

  const changedPromptOrDesc = patch.prompt !== undefined || patch.description !== undefined;
  if (
    changedPromptOrDesc &&
    currentScene.disablePromptStatus === true &&
    Boolean((draft.prompt || "").trim() || (draft.description || "").trim())
  ) {
    patch.disablePromptStatus = false;
  }

  return {
    patch: Object.keys(patch).length > 0 ? patch : null,
    conflicts,
    preservedExternalFields,
  };
}

/**
 * Applies user choices for each conflict onto a base patch, preserving both texts when "combine"
 * is selected.
 */
export function resolveEditSessionConflicts(
  basePatch: Partial<StoryboardScene> | null,
  conflicts: EditSessionConflict[],
  choices: Partial<Record<ManualEditField, ConflictResolutionChoice>>,
  currentScene: Pick<StoryboardScene, "text" | "description" | "prompt" | "disablePromptStatus">
): Partial<StoryboardScene> | null {
  const finalPatch: Partial<StoryboardScene> = { ...(basePatch || {}) };

  for (const conflict of conflicts) {
    const choice = choices[conflict.field] || "user";
    if (choice === "user") {
      if (conflict.userValue !== conflict.incomingValue) {
        finalPatch[conflict.field] = conflict.userValue;
      }
    } else if (choice === "combine") {
      const a = conflict.userValue.trim();
      const b = conflict.incomingValue.trim();
      const combined = a && b ? `${a}\n\n${b}` : a || b;
      if (combined !== conflict.incomingValue) {
        finalPatch[conflict.field] = combined;
      }
    }
    // choice === "incoming": omit field from patch so live incoming AI value remains intact
  }

  const changedPromptOrDesc = finalPatch.prompt !== undefined || finalPatch.description !== undefined;
  if (
    changedPromptOrDesc &&
    currentScene.disablePromptStatus === true &&
    Boolean(
      ((finalPatch.prompt ?? currentScene.prompt) || "").trim() ||
        ((finalPatch.description ?? currentScene.description) || "").trim()
    )
  ) {
    finalPatch.disablePromptStatus = false;
  }

  return Object.keys(finalPatch).length > 0 ? finalPatch : null;
}

/**
 * Backwards-compatible wrapper for simple 2-way diffing when baseline equals scene.
 */
export function buildManualEditPatch(
  scene: Pick<StoryboardScene, "text" | "description" | "prompt" | "disablePromptStatus">,
  draft: ManualEditDraft,
  baseline?: ManualEditDraft
): Partial<StoryboardScene> | null {
  const effectiveBaseline: ManualEditDraft = baseline || {
    text: scene.text ?? "",
    description: scene.description ?? "",
    prompt: scene.prompt ?? "",
  };
  return reconcileManualEditSession(effectiveBaseline, scene, draft).patch;
}

/**
 * Splits narration text at the exact cursor position when inside bounds, or near the midpoint
 * whitespace otherwise, ensuring neither resulting segment is empty.
 */
export function computeSplitNarrationParts(
  text: string,
  cursorPos?: number | null
): { part1: string; part2: string } {
  const textLength = text.length;
  let part1 = "";
  let part2 = "";

  if (cursorPos !== null && cursorPos !== undefined && cursorPos > 0 && cursorPos < textLength) {
    part1 = text.substring(0, cursorPos).trim();
    part2 = text.substring(cursorPos).trim();
  } else {
    const middle = Math.floor(textLength / 2);
    const spaceIndex = text.indexOf(" ", middle);
    if (spaceIndex !== -1) {
      part1 = text.substring(0, spaceIndex).trim();
      part2 = text.substring(spaceIndex).trim();
    } else {
      part1 = text.substring(0, middle).trim();
      part2 = text.substring(middle).trim();
    }
  }

  if (!part1) part1 = "Segmento de Narração A";
  if (!part2) part2 = "Segmento de Narração B";

  return { part1, part2 };
}

/**
 * Resolves effective description and prompt for a split operation, preserving any unsaved draft
 * edits made during the active manual edit session.
 */
export function resolveSplitDraftFields(
  originalScene: Pick<StoryboardScene, "description" | "prompt">,
  draftEdits?: SplitDraftEdits
): { description: string; prompt: string } {
  return {
    description: draftEdits?.description !== undefined ? draftEdits.description : originalScene.description,
    prompt: draftEdits?.prompt !== undefined ? draftEdits.prompt : originalScene.prompt,
  };
}

/**
 * Resolves effective merged fields when merging `currentScene` into `nextScene`, incorporating
 * any unsaved draft edits from the active edit session atomically (1 Undo step).
 */
export function resolveMergeDraftFields(
  currentScene: Pick<StoryboardScene, "text" | "description" | "prompt">,
  nextScene: Pick<StoryboardScene, "text" | "description" | "prompt">,
  draftEdits?: MergeDraftEdits
): { mergedText: string; mergedDescription: string; mergedPrompt: string } {
  const currentText = draftEdits?.text !== undefined ? draftEdits.text : currentScene.text;
  const currentDescription =
    draftEdits?.description !== undefined ? draftEdits.description : currentScene.description;
  const currentPrompt = draftEdits?.prompt !== undefined ? draftEdits.prompt : currentScene.prompt;

  return {
    mergedText: `${currentText} ${nextScene.text}`.trim(),
    mergedDescription: `Cena unificada. Comp: ${currentDescription} Seguido por: ${nextScene.description}`,
    mergedPrompt: currentPrompt || nextScene.prompt,
  };
}

/**
 * Detects whether a higher-priority modal/dialog layer is currently open in the DOM.
 */
export function hasOpenTopModal(root?: Pick<Document, "querySelector"> | null): boolean {
  if (!root || typeof root.querySelector !== "function") return false;
  return Boolean(root.querySelector('[role="dialog"], [aria-modal="true"]'));
}

/**
 * Checks whether `target` is an interactive control that belongs to the active edit session
 * (one of the editable textareas, or an explicit session action control such as Dividir, Mesclar,
 * Numeração, Concluir, Cancelar, or Conflict Resolution UI).
 * Clicking ANY OTHER space — including empty background, labels, padding, or gaps inside the card —
 * counts as "clicking outside" and commits the edit session.
 */
export function isTargetInsideEditControl(
  sessionElement: { contains(node: any): boolean } | null,
  target: any
): boolean {
  if (!sessionElement || !target) return false;
  if (!sessionElement.contains(target)) return false;

  if (typeof target.closest === "function") {
    return Boolean(target.closest('[data-edit-session-keep="true"]'));
  }

  // Fallback for lightweight node objects in tests
  let cur: any = target;
  while (cur) {
    if (cur.dataset?.editSessionKeep === "true" || cur["data-edit-session-keep"] === "true") {
      return true;
    }
    if (cur === sessionElement) break;
    cur = cur.parentElement || cur.parentNode || null;
  }
  return false;
}

/**
 * Pure decision helper for outside-click confirmation during a manual edit session.
 * Returns true whenever editing is active, no higher modal or conflict resolver is open, and
 * the pointer target is NOT an editable textarea or explicit session action button.
 */
export function shouldCommitOnOutsidePointerDown(params: {
  isManualEditing: boolean;
  hasHigherModal: boolean;
  hasPendingConflict?: boolean;
  sessionElement: { contains(node: any): boolean } | null;
  target: any;
}): boolean {
  if (!params.isManualEditing) return false;
  if (params.hasHigherModal) return false;
  if (params.hasPendingConflict) return false;
  if (!params.sessionElement || !params.target) return false;
  if (isTargetInsideEditControl(params.sessionElement, params.target)) return false;
  return true;
}

/**
 * Pure decision helper for Escape cancellation during a manual edit session.
 * Respects higher modal priority: returns true only when no modal/dialog is open above the card.
 */
export function shouldCancelEditOnEscape(params: {
  key: string;
  defaultPrevented?: boolean;
  isManualEditing: boolean;
  isStudioOpen?: boolean;
  hasZoomedImage?: boolean;
  hasOpenModalInDom?: boolean;
}): boolean {
  if (params.key !== "Escape") return false;
  if (params.defaultPrevented) return false;
  if (!params.isManualEditing) return false;
  if (params.isStudioOpen || params.hasZoomedImage || params.hasOpenModalInDom) return false;
  return true;
}
