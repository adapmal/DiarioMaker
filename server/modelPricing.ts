import { PRICE_SOURCES, type ModelProvider, type ModelPrice, type PriceCatalog } from "../src/lib/modelCatalog";

const clean = (value: string) => value.replace(/\{%[\s\S]*?%\}/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/<\/?[A-Za-z][^>]*>/g, "").replace(/\s+/g, " ").trim();
const amount = (value: string) => /^\$\d+(?:\.\d+)?$/.test(value.trim());
function tables(markdown: string) {
  const result: { columns: string[]; rows: string[][] }[] = [];
  let current: typeof result[number] | undefined;
  for (const line of markdown.split("\n")) {
    if (!line.trim().startsWith("|")) { current = undefined; continue; }
    const cells = line.split("|").slice(1, -1).map(v => v.trim());
    if (cells[0] === "Model") { current = { columns: cells.map(v => v.toLowerCase()), rows: [] }; result.push(current); }
    else if (current && cells.length === current.columns.length && !cells.every(v => /^:?-+:?$/.test(v))) current.rows.push(cells);
  }
  return result;
}

/** Fail closed on unknown layouts. Preserve tier/context/modality qualifiers; never infer a fixed image cost. */
export function parseOfficialPrices(provider: ModelProvider, markdown: string, checkedAt: string): Record<string, ModelPrice> {
  const entries: Record<string, ModelPrice> = {};
  const add = (id: string, label: string) => { if (/^[a-z0-9][a-z0-9._-]+$/.test(id) && !entries[id]) entries[id] = { label, checkedAt, source: PRICE_SOURCES[provider] }; };
  if (provider === "openai") {
    const standard = markdown.match(/### Standard pricing data\s+([\s\S]*?)(?=### Fast pricing data|### Flex pricing data|\nImages\s*\n|$)/)?.[1] || "";
    for (const table of tables(standard)) for (const cells of table.rows) {
      const index = (short: string, normal: string) => table.columns.indexOf(table.columns.includes(short) ? short : normal);
      const input = cells[index("short context input", "input")]; const output = cells[index("short context output", "output")];
      const longInput = cells[table.columns.indexOf("long context input")]; const longOutput = cells[table.columns.indexOf("long context output")];
      const id = cells[0]?.match(/^([a-z0-9._-]+)(?:\s+\(([^)]+)\))?$/);
      if (!id || !amount(input || "") || !amount(output || "")) continue;
      const long = amount(longInput || "") && amount(longOutput || "");
      add(id[1], `USD / 1M tokens · Standard${id[2] ? ` (${id[2]})` : long ? " · contexto curto" : ""}: entrada ${input}, saída ${output}${long ? `; contexto longo: entrada ${longInput}, saída ${longOutput}` : ""}. Cache e ferramentas têm tarifas próprias.`);
    }
    const images = markdown.match(/\nImages\s*\n([\s\S]*?)(?=\nAudio\s*\n|$)/)?.[1] || "";
    const imageStandard = images.match(/(?:^|\n)Standard\s*\n([\s\S]*?)(?=\n(?:Batch|Fast|Flex|Priority)\s*\n|$)/)?.[1] || "";
    const imageRows = new Map<string, string[]>();
    for (const table of tables(imageStandard)) for (const c of table.rows) {
      const modality = c[table.columns.indexOf("modality")]; const input = c[table.columns.indexOf("input")]; const output = c[table.columns.indexOf("output")];
      if (!/^gpt-image-/.test(c[0] || "") || !["Image", "Text"].includes(modality) || !amount(input || "")) continue;
      const rows = imageRows.get(c[0]) || [];
      rows.push(`${modality === "Image" ? "imagem" : "texto"}: entrada ${input}${amount(output || "") ? `, saída ${output}` : ""}`); imageRows.set(c[0], rows);
    }
    for (const [id, rows] of imageRows) add(id, `USD / 1M tokens · Standard · ${rows.join("; ")}. Custo final depende da resolução, qualidade e referências; cache tem tarifa própria.`);
    const audio = markdown.match(/\nSpeech and transcription\s*\n([\s\S]*?)(?=\nAudio understanding\s*\n|$)/)?.[1] || "";
    for (const table of tables(audio)) for (const c of table.rows) {
      const details = c[table.columns.indexOf("details")]; const cost = c[table.columns.indexOf("estimated cost")];
      if (/^Transcription/.test(details || "") && /^\$[\d.]+ \/ minute$/.test(cost || "")) add(c[0] === "Whisper" ? "whisper-1" : c[0], `USD · estimativa de transcrição: ${cost.replace("minute", "minuto")}.`);
    }
  } else {
    for (const section of markdown.split(/^## /m).slice(1)) {
      const id = section.match(/^[^\n]*\{% id="([a-z0-9._-]+)" %\}/)?.[1];
      const standard = section.match(/\{% tab title="Standard" %\}([\s\S]*?)\{% \/tab %\}/)?.[1];
      const table = standard?.match(/\{% table %\}([\s\S]*?)\{% \/table %\}/)?.[1];
      if (!id || !table) continue;
      const rows = table.split(/^\s*---\s*$/m).map(row => row.split(/^\s*\* /m).slice(1).map(clean));
      if (rows[0]?.length !== 3 || !/Paid Tier, per 1M tokens in USD/.test(rows[0][2])) continue;
      const input = rows.find(r => /^Input price/.test(r[0])); const output = rows.find(r => /^Output price/.test(r[0]));
      if (input?.length !== 3 || output?.length !== 3 || !input[2].includes("$") || !output[2].includes("$")) continue;
      add(id, `USD · Standard, plano pago · entrada: ${input[2]}; saída: ${output[2]}. Valores por 1M tokens, salvo unidade indicada. Cache e ferramentas cobrados à parte.`);
    }
  }
  return entries;
}

const cache = new Map<ModelProvider, PriceCatalog>();
const pending = new Map<ModelProvider, Promise<PriceCatalog>>();
export async function fetchOfficialPrices(provider: ModelProvider, force = false, fetcher: typeof fetch = fetch): Promise<PriceCatalog> {
  const previous = cache.get(provider);
  if (!force && previous?.checkedAt && Date.now() - Date.parse(previous.checkedAt) < 600_000) return previous;
  if (pending.has(provider)) return pending.get(provider)!;
  const task = (async (): Promise<PriceCatalog> => {
    try {
      const response = await fetcher(PRICE_SOURCES[provider] + ".md", { signal: AbortSignal.timeout(12_000), headers: { Accept: "text/markdown, text/plain" } });
      if (!response.ok) throw new Error("pricing-http");
      const reader = response.body?.getReader(); if (!reader) throw new Error("pricing-body");
      let text = ""; let bytes = 0; const decoder = new TextDecoder();
      try { while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > 1_000_000) throw new Error("pricing-size"); text += decoder.decode(part.value, { stream: true }); } text += decoder.decode(); }
      finally { await reader.cancel().catch(() => {}); }
      const checkedAt = new Date().toISOString(); const entries = parseOfficialPrices(provider, text, checkedAt);
      if (!Object.keys(entries).length) throw new Error("pricing-layout");
      const result: PriceCatalog = { status: "ok", entries, checkedAt, source: PRICE_SOURCES[provider], message: "Tabela oficial consultada; modelos sem correspondência exata ficam com preço não verificado." };
      cache.set(provider, result); return result;
    } catch {
      return { status: previous ? "stale" : "error", entries: previous?.entries || {}, checkedAt: previous?.checkedAt, source: PRICE_SOURCES[provider], message: previous ? "Não foi possível renovar os preços; exibindo a consulta anterior, com sua data." : "Não foi possível verificar os preços na tabela oficial." };
    }
  })();
  pending.set(provider, task);
  try { return await task; } finally { pending.delete(provider); }
}
