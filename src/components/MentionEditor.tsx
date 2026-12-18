import React, { useLayoutEffect, useRef } from "react";
import type { SceneAssetRef } from "../lib/libraryTypes";
import { editorSelection, editorText, paintMentionDocument, replaceEditorText, restoreEditorSelection } from "../lib/mentionDocument";
import {
  clampRange,
  createMentionHistory,
  recordMentionHistory,
  redoMentionHistory,
  sameAssetRefs,
  undoMentionHistory,
  type EditorRange,
  type MentionEditKind,
  type MentionHistoryState,
} from "../lib/mentionHistory";

export interface MentionEditorHandle {
  focusAt: (position: number) => void;
  markDiscreteEdit: (afterCursor?: number) => void;
  element: () => HTMLDivElement | null;
}

export default function MentionEditor({
  resetKey,
  value,
  refs,
  busy,
  handle,
  canChooseVersion,
  onChange,
  onCommit,
  onCursor,
  onKeyDown,
  onVersion,
  onFocus,
  onBlur,
}: {
  resetKey?: string;
  value: string;
  refs: SceneAssetRef[];
  busy: boolean;
  handle: React.MutableRefObject<MentionEditorHandle | null>;
  canChooseVersion?: (ref: SceneAssetRef) => boolean;
  onChange: (text: string) => void;
  onCommit: (text: string, refs: SceneAssetRef[], options?: { skipHistory?: boolean }) => void;
  onCursor: (position: number) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onVersion: (id: string, anchor: HTMLElement) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const latest = useRef({ value, refs });
  latest.current = { value, refs };
  const lastResetKey = useRef(resetKey);
  const history = useRef<MentionHistoryState>(createMentionHistory(value, refs));
  const lastSelection = useRef<EditorRange>({ start: value.length, end: value.length });
  const beforeInputSelection = useRef<EditorRange | null>(null);
  const pendingEdit = useRef<{
    beforeSelection?: EditorRange;
    afterSelection?: EditorRange;
    kind?: MentionEditKind;
    now: number;
  } | null>(null);
  const restoring = useRef(false);
  const pendingSelection = useRef<EditorRange | null>(null);
  const signature = refs
    .map(r => `${r.id}:${r.mention}:${r.name}:${r.versionName || ""}:${canChooseVersion ? (canChooseVersion(r) ? "1" : "0") : "1"}`)
    .join("|");
  const renderedSignature = useRef("");

  useLayoutEffect(() => {
    const node = root.current;
    if (!node || composing.current) return;

    if (lastResetKey.current !== resetKey) {
      lastResetKey.current = resetKey;
      history.current = createMentionHistory(value, refs);
      lastSelection.current = { start: value.length, end: value.length };
      pendingEdit.current = null;
      restoring.current = false;
      pendingSelection.current = null;
    }

    const selection = editorSelection(node);
    if (editorText(node) !== value || renderedSignature.current !== signature) {
      paintMentionDocument(node, value, refs, canChooseVersion);
      renderedSignature.current = signature;
      if (selection && pendingSelection.current === null) {
        const clamped = clampRange(selection, value.length);
        restoreEditorSelection(node, clamped.start, clamped.end);
        lastSelection.current = clamped;
      }
    }

    if (pendingSelection.current !== null) {
      const targetSel = clampRange(pendingSelection.current, value.length);
      node.focus();
      restoreEditorSelection(node, targetSel.start, targetSel.end);
      lastSelection.current = targetSel;
      onCursor(targetSel.start);
      pendingSelection.current = null;
    }

    const top = history.current.past[history.current.past.length - 1];
    if (restoring.current) {
      restoring.current = false;
      pendingEdit.current = null;
    } else if (top.value !== value || !sameAssetRefs(top.refs, refs)) {
      const localEdit = pendingEdit.current;
      pendingEdit.current = null;
      if (localEdit) {
        history.current = recordMentionHistory(history.current, {
          value,
          refs,
          beforeSelection: localEdit.beforeSelection,
          afterSelection: localEdit.afterSelection ?? clampRange(lastSelection.current, value.length),
          kind: localEdit.kind,
          now: localEdit.now,
        });
      } else {
        // Truly external change (Global Undo/Redo, batch update, reload): reset local stack to stay consistent.
        history.current = createMentionHistory(value, refs, clampRange(lastSelection.current, value.length));
      }
    }
  }, [resetKey, value, signature, refs]);

  handle.current = {
    element: () => root.current,
    markDiscreteEdit: afterCursor => {
      pendingEdit.current = {
        beforeSelection: lastSelection.current,
        afterSelection: afterCursor !== undefined ? { start: afterCursor, end: afterCursor } : undefined,
        kind: "discrete",
        now: Date.now(),
      };
    },
    focusAt: position => {
      const target = { start: position, end: position };
      pendingSelection.current = target;
      requestAnimationFrame(() => {
        if (root.current) {
          const clamped = clampRange(target, editorText(root.current).length);
          root.current.focus();
          restoreEditorSelection(root.current, clamped.start, clamped.end);
          lastSelection.current = clamped;
          onCursor(clamped.start);
          pendingSelection.current = null;
        }
      });
    },
  };

  const reportCursor = () => {
    if (!root.current) return;
    const sel = editorSelection(root.current);
    if (sel) {
      lastSelection.current = sel;
      onCursor(sel.start);
    } else {
      onCursor(latest.current.value.length);
    }
  };

  const insert = (text: string, forcedKind?: MentionEditKind) => {
    const node = root.current;
    if (!node || busy) return;
    const current = editorText(node);
    const selection = editorSelection(node) || clampRange(lastSelection.current, current.length);
    const normalized = text.replace(/\r\n?/g, "\n");
    const replacement = replaceEditorText(current, selection.start, selection.end, normalized);
    const afterSel = { start: replacement.cursor, end: replacement.cursor };
    if (replacement.text !== current) {
      pendingEdit.current = {
        beforeSelection: selection,
        afterSelection: afterSel,
        kind: forcedKind,
        now: Date.now(),
      };
    }
    paintMentionDocument(node, replacement.text, refs, canChooseVersion);
    restoreEditorSelection(node, replacement.cursor);
    lastSelection.current = afterSel;
    onChange(replacement.text);
    onCursor(replacement.cursor);
  };

  const undo = (redo: boolean) => {
    if (busy) return;
    const step = redo ? redoMentionHistory(history.current) : undoMentionHistory(history.current);
    if (!step) return;
    history.current = step.state;
    restoring.current = true;
    pendingSelection.current = step.entry.selection;
    onCommit(step.entry.value, step.entry.refs, { skipHistory: true });
  };

  const copy = (event: React.ClipboardEvent, cut: boolean) => {
    if (!root.current) return;
    const selection = editorSelection(root.current);
    if (!selection) return;
    event.preventDefault();
    event.stopPropagation();
    event.clipboardData.setData("text/plain", editorText(root.current).slice(selection.start, selection.end));
    if (cut && !busy) insert("", "discrete");
  };

  return (
    <div
      ref={root}
      role="textbox"
      aria-label="Instruções para criação"
      aria-multiline="true"
      aria-readonly={busy}
      contentEditable={!busy}
      suppressContentEditableWarning
      className="min-h-[116px] max-h-[420px] overflow-y-auto overscroll-contain resize-y px-3 py-2 text-[13px] leading-6 text-white whitespace-pre-wrap break-words outline-none"
      onFocus={() => {
        reportCursor();
        onFocus();
      }}
      onBlur={onBlur}
      onSelect={reportCursor}
      onKeyUp={reportCursor}
      onMouseUp={reportCursor}
      onScroll={reportCursor}
      onCompositionStart={() => {
        composing.current = true;
        if (root.current) beforeInputSelection.current = editorSelection(root.current) || lastSelection.current;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        if (root.current) {
          const nextText = editorText(root.current);
          const afterSel = editorSelection(root.current) || { start: nextText.length, end: nextText.length };
          if (nextText !== latest.current.value) {
            pendingEdit.current = {
              beforeSelection: beforeInputSelection.current || lastSelection.current,
              afterSelection: afterSel,
              kind: "discrete",
              now: Date.now(),
            };
          }
          beforeInputSelection.current = null;
          lastSelection.current = afterSel;
          onChange(nextText);
          onCursor(afterSel.start);
        }
      }}
      onInput={() => {
        if (!composing.current && root.current) {
          const nextText = editorText(root.current);
          const afterSel = editorSelection(root.current) || { start: nextText.length, end: nextText.length };
          if (nextText !== latest.current.value) {
            pendingEdit.current = {
              beforeSelection: beforeInputSelection.current || lastSelection.current,
              afterSelection: afterSel,
              now: Date.now(),
            };
          }
          beforeInputSelection.current = null;
          lastSelection.current = afterSel;
          onChange(nextText);
          onCursor(afterSel.start);
        }
      }}
      onBeforeInput={event => {
        if (root.current) beforeInputSelection.current = editorSelection(root.current) || lastSelection.current;
        const type = (event.nativeEvent as InputEvent).inputType;
        if (type === "insertParagraph" || type === "insertLineBreak") {
          event.preventDefault();
          insert("\n", "discrete");
        }
        if (type === "historyUndo" || type === "historyRedo") {
          event.preventDefault();
          undo(type === "historyRedo");
        }
      }}
      onMouseDown={event => {
        const button = (event.target as HTMLElement).closest<HTMLElement>("[data-version-ref]");
        if (button) {
          event.preventDefault();
          event.stopPropagation();
          onVersion(button.dataset.versionRef!, button);
        }
      }}
      onKeyDown={event => {
        if (composing.current || event.nativeEvent.isComposing) return;
        const button = (event.target as HTMLElement).closest<HTMLElement>("[data-version-ref]");
        if (button && ["Enter", " "].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          onVersion(button.dataset.versionRef!, button);
          return;
        }
        if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) {
          event.preventDefault();
          event.stopPropagation();
          undo(event.key.toLowerCase() === "y" || event.shiftKey);
          return;
        }
        if (!busy && root.current && ["Backspace", "Delete"].includes(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const selection = editorSelection(root.current);
          if (selection && selection.start === selection.end) {
            let offset = 0;
            for (const child of Array.from(root.current.childNodes) as Node[]) {
              const length = editorText(child).length;
              if (
                child instanceof Element &&
                child.hasAttribute("data-mention") &&
                (event.key === "Backspace" ? offset + length === selection.start : offset === selection.start)
              ) {
                event.preventDefault();
                const current = editorText(root.current);
                const replacement = replaceEditorText(current, offset, offset + length, "");
                const afterSel = { start: offset, end: offset };
                pendingEdit.current = {
                  beforeSelection: selection,
                  afterSelection: afterSel,
                  kind: "discrete",
                  now: Date.now(),
                };
                paintMentionDocument(root.current, replacement.text, refs, canChooseVersion);
                restoreEditorSelection(root.current, offset);
                lastSelection.current = afterSel;
                onChange(replacement.text);
                onCursor(offset);
                return;
              }
              offset += length;
            }
          }
        }
        onKeyDown(event);
        if (!event.defaultPrevented && event.key === "Enter") {
          event.preventDefault();
          insert("\n", "discrete");
        }
      }}
      onCopy={event => copy(event, false)}
      onCut={event => copy(event, true)}
      onPaste={event => {
        event.preventDefault();
        event.stopPropagation();
        insert(event.clipboardData.getData("text/plain"), "discrete");
      }}
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        event.stopPropagation();
        const dropped = event.dataTransfer.getData("text/plain");
        if (dropped) insert(dropped, "discrete");
      }}
    />
  );
}
