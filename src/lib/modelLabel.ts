export function formatModelDisplayLabel(m: string, defaultOpenAiModel?: string): { badge: string; display: string } {
  if (!m) return { badge: "IA", display: "padrão" };
  const lower = m.toLowerCase();

  if (lower.startsWith("ollama:") || lower.includes("ollama")) {
    const rawName = m.replace(/^ollama:/i, "").split(":")[0];
    const parts = rawName.split("/");
    const shortName = parts.pop() || rawName;
    const truncated = shortName.length > 16 ? shortName.slice(0, 14) + "..." : shortName;
    return { badge: "🦙 Ollama", display: truncated };
  }

  if (
    lower.startsWith("openai:") ||
    lower.startsWith("gpt") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower === "chatgpt_dalle3"
  ) {
    let clean = m.replace(/^openai:/i, "");
    if (clean === "chatgpt_dalle3") clean = defaultOpenAiModel || "gpt-image-2";
    const truncated = clean.length > 18 ? clean.slice(0, 15) + "..." : clean;
    return { badge: "🎨 OpenAI", display: truncated };
  }

  if (lower.startsWith("gemini") || lower.startsWith("imagen") || lower.startsWith("nano_banana")) {
    let clean = m;
    if (m === "nano_banana") clean = "NB2 Lite";
    else if (m === "nano_banana_pro") clean = "NB Pro";
    else if (m === "nano_banana_2") clean = "NB2";
    const truncated = clean.length > 18 ? clean.slice(0, 15) + "..." : clean;
    return { badge: "♊ Google", display: truncated };
  }

  const truncated = m.length > 18 ? m.slice(0, 15) + "..." : m;
  return { badge: "⚡ IA", display: truncated };
}
