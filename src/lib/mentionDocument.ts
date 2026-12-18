import type { SceneAssetRef } from "./libraryTypes";
import { instructionSegments } from "./instructionEditor";

/** The saved document is always plain text. Chips are atomic views of @tokens. */
export function editorText(node: Node): string {
  if (node.nodeType === 3) return node.textContent || "";
  if (!(node instanceof Element)) return Array.from(node.childNodes).map(editorText).join("");
  if (node.hasAttribute("data-mention")) return `@${node.getAttribute("data-mention")}`;
  if (node.tagName === "BR") return node.hasAttribute("data-editor-end") ? "" : "\n";
  return Array.from(node.childNodes).map((child, index) => {
    const block = child instanceof Element && /^(DIV|P)$/.test(child.tagName);
    return `${block && index > 0 ? "\n" : ""}${editorText(child)}`;
  }).join("");
}

export function editorSelection(root: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const offset = (node: Node, at: number) => {
    const prefix = document.createRange(); prefix.selectNodeContents(root); prefix.setEnd(node, at);
    return editorText(prefix.cloneContents()).length;
  };
  return { start: offset(range.startContainer, range.startOffset), end: offset(range.endContainer, range.endOffset) };
}

export function restoreEditorSelection(root: HTMLElement, start: number, end = start) {
  const point = (offset: number): [Node, number] => {
    let remaining = Math.max(0, offset);
    for (let i = 0; i < root.childNodes.length; i++) {
      const node = root.childNodes[i]; const length = editorText(node).length;
      if (remaining <= length) {
        if (node.nodeType === 3) return [node, Math.min(remaining, length)];
        return [root, i + (remaining > 0 ? 1 : 0)];
      }
      remaining -= length;
    }
    return [root, root.childNodes.length];
  };
  const a = point(start); const b = point(end); const range = document.createRange();
  range.setStart(...a); range.setEnd(...b); const selection = window.getSelection();
  selection?.removeAllRanges(); selection?.addRange(range);
}

export function paintMentionDocument(
  root: HTMLElement,
  text: string,
  refs: SceneAssetRef[],
  canChooseVersion?: (ref: SceneAssetRef) => boolean
) {
  const fragment = document.createDocumentFragment();
  const byMention = new Map(refs.map(ref => [ref.mention, ref]));
  for (const part of instructionSegments(text, refs)) {
    const ref = part.linked ? byMention.get(part.text.slice(1)) : undefined;
    if (!ref) { fragment.append(document.createTextNode(part.text)); continue; }
    const chip = document.createElement("span");
    chip.contentEditable = "false"; chip.dataset.mention = ref.mention; chip.dataset.linkedMention = "true";
    chip.className = "inline-flex items-center align-baseline rounded-full border border-[#D4AF37]/70 text-[11px] leading-[16px] whitespace-nowrap max-w-full";
    chip.title = `@${ref.mention}`;
    const name = document.createElement("span"); name.textContent = ref.name;
    name.className = "px-2 text-stone-200 truncate";
    const selectable = canChooseVersion ? canChooseVersion(ref) : Boolean(ref.sourceId);
    if (selectable) {
      const version = document.createElement("button"); version.type = "button"; version.tabIndex = 0;
      version.dataset.versionRef = ref.id; version.setAttribute("aria-label", `Trocar versão de ${ref.name}`);
      version.setAttribute("aria-haspopup", "menu");
      version.className = "px-2 rounded-r-full border-l border-[#D4AF37]/45 bg-[#D4AF37]/15 text-[#D4AF37] hover:bg-[#D4AF37]/25 shrink-0";
      version.textContent = `${ref.versionName || "Base"} ▾`;
      chip.append(name, version);
    } else if (ref.versionName) {
      const version = document.createElement("span");
      version.className = "px-2 rounded-r-full border-l border-[#D4AF37]/45 bg-[#D4AF37]/10 text-[#D4AF37]/80 shrink-0";
      version.textContent = ref.versionName;
      chip.append(name, version);
    } else {
      chip.append(name);
    }
    fragment.append(chip);
  }
  if (text.endsWith("\n") || !text) { const end = document.createElement("br"); end.dataset.editorEnd = "true"; fragment.append(end); }
  root.replaceChildren(fragment);
}

export function replaceEditorText(text: string, start: number, end: number, insertion: string) {
  return { text: text.slice(0, start) + insertion + text.slice(end), cursor: start + insertion.length };
}
