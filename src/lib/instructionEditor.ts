import type { SceneAssetRef } from "./libraryTypes";

export function instructionSegments(text: string, refs: SceneAssetRef[]) {
  const linked = new Set(refs.filter(ref => ref.kind !== "style").map(ref => ref.mention));
  const segments: { text: string; linked: boolean }[] = [];
  let start = 0;
  for (const match of text.matchAll(/(^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu)) {
    const index = match.index! + match[1].length;
    if (index > start) segments.push({ text: text.slice(start, index), linked: false });
    const call = `@${match[2]}`;
    segments.push({ text: call, linked: linked.has(match[2]) });
    start = index + call.length;
  }
  if (start < text.length) segments.push({ text: text.slice(start), linked: false });
  return segments;
}

/** The popup always stays inside the textarea, including when it is resized or scrolled. */
export function placeMentionPopup(width: number, height: number, x: number, y: number, lineHeight: number, count: number) {
  const margin = 4;
  const popupWidth = Math.max(0, Math.min(360, width - margin * 2));
  const popupHeight = Math.max(0, Math.min(120, height - margin * 2, Math.max(1, count) * 30 + 4));
  const below = y + lineHeight + 2;
  const top = below + popupHeight <= height - margin ? below : y - popupHeight - 2;
  return { left: Math.max(margin, Math.min(x, width - popupWidth - margin)), top: Math.max(margin, Math.min(top, height - popupHeight - margin)), width: popupWidth, maxHeight: popupHeight };
}

export function mentionPopupAtCaret(input: HTMLTextAreaElement, count: number) {
  const style = getComputedStyle(input); const mirror = document.createElement("div");
  Object.assign(mirror.style, { position: "fixed", visibility: "hidden", pointerEvents: "none", left: "-10000px", top: "0", boxSizing: "border-box", width: `${input.clientWidth}px`, whiteSpace: "pre-wrap", overflowWrap: "break-word", padding: style.padding, font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, tabSize: style.tabSize });
  mirror.textContent = input.value.slice(0, input.selectionStart);
  const marker = document.createElement("span"); marker.textContent = input.value.slice(input.selectionStart) || "."; mirror.append(marker); document.body.append(mirror);
  try {
    return placeMentionPopup(input.clientWidth, input.clientHeight, marker.offsetLeft - input.scrollLeft, marker.offsetTop - input.scrollTop, parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4, count);
  } finally { mirror.remove(); }
}
