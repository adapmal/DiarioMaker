import type { SceneAssetRef } from "./libraryTypes";

export interface EditorRange {
  start: number;
  end: number;
}

export type MentionEditKind = "init" | "typing" | "delete" | "discrete";

export interface MentionHistoryEntry {
  value: string;
  refs: SceneAssetRef[];
  selection: EditorRange;
  kind: MentionEditKind;
  timestamp: number;
}

export interface MentionHistoryState {
  past: MentionHistoryEntry[];
  future: MentionHistoryEntry[];
  maxEntries: number;
  /** True immediately after Undo/Redo so subsequent typing starts a new operation instead of merging into the restored step. */
  coalesceBlocked: boolean;
}

export const DEFAULT_HISTORY_COALESCE_MS = 750;

export function clampRange(range: EditorRange, length: number): EditorRange {
  const max = Math.max(0, length);
  const start = Math.max(0, Math.min(range.start, max));
  const end = Math.max(start, Math.min(range.end, max));
  return { start, end };
}

export function sameAssetRefs(a: SceneAssetRef[], b: SceneAssetRef[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function createMentionHistory(
  value: string,
  refs: SceneAssetRef[],
  selection?: EditorRange,
  maxEntries = 100
): MentionHistoryState {
  const safeSel = clampRange(selection ?? { start: value.length, end: value.length }, value.length);
  return {
    past: [{ value, refs, selection: safeSel, kind: "init", timestamp: 0 }],
    future: [],
    maxEntries: Math.max(2, maxEntries),
    coalesceBlocked: false,
  };
}

export function classifyTextEdit(
  prevValue: string,
  nextValue: string,
  beforeSelection: EditorRange,
  afterSelection: EditorRange,
  forcedKind?: MentionEditKind
): MentionEditKind {
  if (forcedKind === "discrete") return "discrete";
  const removedLen = Math.max(0, beforeSelection.end - beforeSelection.start);
  if (nextValue.length > prevValue.length) {
    const insertedLen = nextValue.length - prevValue.length + removedLen;
    if (removedLen > 0 || insertedLen > 2) return "discrete";
    const insertedStart = Math.max(0, Math.min(beforeSelection.start, afterSelection.start));
    const insertedEnd = Math.max(insertedStart, Math.min(afterSelection.end, nextValue.length));
    const insertedSlice = nextValue.slice(insertedStart, insertedEnd);
    if (insertedSlice.includes("\n")) return "discrete";
    return "typing";
  }
  if (nextValue.length < prevValue.length) {
    if (removedLen > 0 || prevValue.length - nextValue.length > 2) return "discrete";
    return "delete";
  }
  return "discrete";
}

function canCoalesce(
  previous: MentionHistoryEntry,
  nextKind: MentionEditKind,
  nextRefs: SceneAssetRef[],
  beforeSelection: EditorRange,
  now: number,
  coalesceMs: number
): boolean {
  if (nextKind !== "typing" && nextKind !== "delete") return false;
  if (previous.kind !== nextKind) return false;
  if (!sameAssetRefs(previous.refs, nextRefs)) return false;
  if (now - previous.timestamp >= coalesceMs) return false;
  if (beforeSelection.start !== beforeSelection.end) return false;
  if (nextKind === "typing") {
    return beforeSelection.start === previous.selection.end;
  }
  return beforeSelection.start === previous.selection.start;
}

export function recordMentionHistory(
  state: MentionHistoryState,
  update: {
    value: string;
    refs: SceneAssetRef[];
    beforeSelection?: EditorRange;
    afterSelection?: EditorRange;
    kind?: MentionEditKind;
    now?: number;
    coalesceMs?: number;
  }
): MentionHistoryState {
  const top = state.past[state.past.length - 1];
  if (top.value === update.value && sameAssetRefs(top.refs, update.refs)) {
    return state;
  }
  const now = update.now ?? Date.now();
  const coalesceMs = update.coalesceMs ?? DEFAULT_HISTORY_COALESCE_MS;
  const beforeSel = clampRange(update.beforeSelection ?? top.selection, top.value.length);
  const afterSel = clampRange(update.afterSelection ?? { start: update.value.length, end: update.value.length }, update.value.length);
  const refsChanged = !sameAssetRefs(top.refs, update.refs);
  const resolvedKind: MentionEditKind = refsChanged
    ? "discrete"
    : classifyTextEdit(top.value, update.value, beforeSel, afterSel, update.kind);

  if (!state.coalesceBlocked && canCoalesce(top, resolvedKind, update.refs, beforeSel, now, coalesceMs)) {
    const nextPast = state.past.slice(0, -1);
    nextPast.push({
      value: update.value,
      refs: update.refs,
      selection: afterSel,
      kind: resolvedKind,
      timestamp: now,
    });
    return { ...state, past: nextPast, future: [], coalesceBlocked: false };
  }

  const nextPast = state.past.slice();
  if (update.beforeSelection) {
    nextPast[nextPast.length - 1] = { ...top, selection: beforeSel };
  }
  nextPast.push({
    value: update.value,
    refs: update.refs,
    selection: afterSel,
    kind: resolvedKind,
    timestamp: now,
  });
  return {
    ...state,
    past: nextPast.length > state.maxEntries ? nextPast.slice(-state.maxEntries) : nextPast,
    future: [],
    coalesceBlocked: false,
  };
}

export function undoMentionHistory(
  state: MentionHistoryState
): { state: MentionHistoryState; entry: MentionHistoryEntry } | null {
  if (state.past.length < 2) return null;
  const nextPast = state.past.slice(0, -1);
  const popped = state.past[state.past.length - 1];
  const nextFuture = [...state.future, popped];
  const target = nextPast[nextPast.length - 1];
  return {
    state: { ...state, past: nextPast, future: nextFuture, coalesceBlocked: true },
    entry: target,
  };
}

export function redoMentionHistory(
  state: MentionHistoryState
): { state: MentionHistoryState; entry: MentionHistoryEntry } | null {
  if (state.future.length === 0) return null;
  const nextFuture = state.future.slice(0, -1);
  const target = state.future[state.future.length - 1];
  const nextPast = [...state.past, target];
  return {
    state: {
      ...state,
      past: nextPast.length > state.maxEntries ? nextPast.slice(-state.maxEntries) : nextPast,
      future: nextFuture,
      coalesceBlocked: true,
    },
    entry: target,
  };
}

export interface GuidelinesSyncSession {
  focused: boolean;
  recordedGlobalUndo: boolean;
  lastSyncedText: string;
  lastSyncedRefs: SceneAssetRef[];
}

export function createGuidelinesSyncSession(text: string, refs: SceneAssetRef[]): GuidelinesSyncSession {
  return {
    focused: false,
    recordedGlobalUndo: false,
    lastSyncedText: text,
    lastSyncedRefs: refs,
  };
}

export function setGuidelinesSessionFocus(session: GuidelinesSyncSession, focused: boolean): void {
  session.focused = focused;
  session.recordedGlobalUndo = false;
}

/**
 * Coordinates MentionEditor local commits/Undo/Redo with App's 12-slot global Undo stack:
 * - No-op commits (matching last synced scene state) skip onUpdate completely, preserving global Undo & Redo.
 * - The first real divergence from last synced state in a focus session ALWAYS records 1 global Undo entry
 *   (even if triggered by local Redo after a fast <500ms Undo before debounce fired).
 * - All subsequent debounces and local Undo/Redo steps within the same focus session use skipHistory=true.
 */
export function decideGuidelinesSyncCommit(
  session: GuidelinesSyncSession,
  nextText: string,
  nextRefs: SceneAssetRef[],
  explicitSkipHistory?: boolean
): { shouldUpdate: boolean; skipHistory: boolean } {
  const textChanged = nextText !== session.lastSyncedText;
  const refsChanged =
    !sameAssetRefs(nextRefs, session.lastSyncedRefs) &&
    JSON.stringify(nextRefs) !== JSON.stringify(session.lastSyncedRefs);
  if (!textChanged && !refsChanged) {
    return { shouldUpdate: false, skipHistory: true };
  }
  session.lastSyncedText = nextText;
  session.lastSyncedRefs = nextRefs;

  const skipHistory =
    explicitSkipHistory === true
      ? (session.focused ? session.recordedGlobalUndo : true)
      : (session.focused && session.recordedGlobalUndo);

  if (session.focused && !skipHistory) {
    session.recordedGlobalUndo = true;
  }
  return { shouldUpdate: true, skipHistory };
}
