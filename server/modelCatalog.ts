import type { ModelProvider, ModelLists, ProviderCatalog } from "../src/lib/modelCatalog";
import { sortModels } from "../src/lib/modelCatalog";
import { fetchOfficialPrices } from "./modelPricing";

/** Uniform credential precedence across routes: request header/override -> stored api_secrets.json -> environment variable. */
export function resolveProviderApiKey(sources: {
  headerKey?: string | null;
  storedKey?: string | null;
  envKey?: string | null;
}): string {
  for (const candidate of [sources.headerKey, sources.storedKey, sources.envKey]) {
    if (typeof candidate !== "string") continue;
    const cleaned = candidate.trim().replace(/^["']|["']$/g, "").trim();
    if (cleaned) return cleaned;
  }
  return "";
}

export function classifyModels(provider: ModelProvider, records: any[]): ModelLists {
  const result: ModelLists = { text: [], image: [], audio: [] };
  for (const record of records) {
    const id = String(provider === "gemini" ? record.name || "" : record.id || "").replace(/^models\//, "");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,160}$/.test(id)) continue;
    if (provider === "gemini") {
      const methods: string[] = record.supportedGenerationMethods || [];
      if (/^imagen-/.test(id) && methods.includes("predict")) result.image.push(id);
      else if (methods.includes("generateContent")) {
        if (/image|nano-banana/.test(id)) result.image.push(id);
        else if (/^gemini-/.test(id) && !/embed|tts|audio|live|transcribe|robotics/.test(id)) { result.text.push(id); result.audio.push(id); }
      }
    } else if (/^whisper-|transcribe/.test(id) && !/live|realtime/.test(id)) result.audio.push(id);
    else if (/^(gpt-image-|dall-e-)|^chatgpt-image/.test(id)) result.image.push(id);
    else if (/^(gpt-|o\d(?:-|$)|chatgpt-)/.test(id) && !/audio|realtime|tts|codex|search|image|transcribe|embedding/.test(id)) result.text.push(id);
  }
  return { text: sortModels(result.text), image: sortModels(result.image), audio: sortModels(result.audio) };
}
export async function fetchModelLists(provider: ModelProvider, key: string, fetcher: typeof fetch = fetch): Promise<ModelLists> {
  const records: any[] = []; const seen = new Set<string>(); let pageToken = "";
  const signal = AbortSignal.timeout(12_000);
  for (let page = 0; page < 100; page++) {
    const url = new URL(provider === "gemini" ? "https://generativelanguage.googleapis.com/v1beta/models" : "https://api.openai.com/v1/models");
    if (provider === "gemini") { url.searchParams.set("pageSize", "1000"); if (pageToken) url.searchParams.set("pageToken", pageToken); }
    const headers: Record<string, string> = provider === "gemini" ? { "x-goog-api-key": key } : { Authorization: `Bearer ${key}` };
    const response = await fetcher(url, { headers, signal });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "Chave recusada ou sem permissão para listar modelos." : response.status === 429 ? "Limite de consultas atingido; tente novamente mais tarde." : `O provedor respondeu HTTP ${response.status}.`);
    const data = await response.json(); const items = provider === "gemini" ? data.models : data.data;
    if (!Array.isArray(items)) throw new Error("O provedor retornou um catálogo inválido.");
    records.push(...items);
    if (provider === "openai" || !data.nextPageToken) return classifyModels(provider, records);
    pageToken = String(data.nextPageToken);
    if (seen.has(pageToken)) throw new Error("O provedor repetiu uma página do catálogo.");
    seen.add(pageToken);
  }
  throw new Error("O catálogo excedeu o limite de páginas da consulta.");
}
export async function fetchProviderCatalog(provider: ModelProvider, key: string, refreshPrices = false): Promise<ProviderCatalog> {
  const [models, pricing] = await Promise.allSettled([key.trim() ? fetchModelLists(provider, key.trim()) : Promise.resolve(null), fetchOfficialPrices(provider, refreshPrices)]);
  // Pricing handles its own failures. Never return provider error bodies (they may echo credentials).
  if (pricing.status !== "fulfilled") throw new Error("Falha ao consultar a tabela de preços.");
  const checkedAt = new Date().toISOString();
  if (!key.trim()) return { status: "missing-key", checkedAt, message: "Configure a chave para consultar os modelos desta conta. A lista anterior foi mantida.", pricing: pricing.value };
  if (models.status === "rejected") {
    const message = models.reason?.name === "TimeoutError" ? "A consulta de modelos excedeu 12 segundos." : /^(Chave recusada|Limite de consultas|O provedor|O catálogo)/.test(models.reason?.message) ? models.reason.message : "Não foi possível conectar ao provedor.";
    return { status: "error", checkedAt, message: `${message} A lista anterior foi mantida.`, pricing: pricing.value };
  }
  const count = models.value!.text.length + models.value!.image.length + models.value!.audio.length;
  return { status: "ok", models: models.value!, checkedAt, message: count ? "Modelos consultados na API da conta. A disponibilidade de uso depende das permissões do provedor." : "A API não retornou modelos compatíveis com os fluxos deste aplicativo.", pricing: pricing.value };
}
