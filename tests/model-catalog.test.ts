import test from "node:test";
import assert from "node:assert/strict";
import { classifyModels, fetchModelLists, resolveProviderApiKey } from "../server/modelCatalog";
import { fetchOfficialPrices, parseOfficialPrices } from "../server/modelPricing";
import { buildGeminiImageModelChoices, isImageModelChoiceEnabled, modelPriceInfo, retainPreviousPrices, toggleImageModelSelection, type ProviderCatalog } from "../src/lib/modelCatalog";
import { resolveImageModel } from "../server/imageGeneration";

const checkedAt = "2026-12-12T12:00:00.000Z";
// Synthetic rates in the official page's table shapes; no live credentials/network in tests.
const openai = `### Standard pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-example | $1.00 | $3.00 | $0.10 |
### Fast pricing data
| gpt-example | $2.00 | $6.00 | $0.20 |
Images
Standard
### Grouped Pricing Table data
| Model | Modality | Input | Output | Cached input |
| gpt-image-example | Image | $8.00 | $30.00 | $2.00 |
| gpt-image-example | Text | $5.00 | - | $1.25 |
Batch
| gpt-image-example | Image | $4.00 | $15.00 | $1.00 |
Audio
Speech and transcription
### Grouped Pricing Table data
| Model | Details | Input | Output | Estimated cost |
| Whisper | Transcription | - | - | $0.006 / minute |
Audio understanding`;
const gemini = `## Gemini Example {% id="gemini-example" %}
{% tab title="Standard" %}
{% table %}
* Feature
* Free Tier
* Paid Tier, per 1M tokens in USD
---
* Input price
* Free of charge
* $2.00, prompts <= 200k tokens
  $4.00, prompts > 200k tokens
---
* Output price
* Free of charge
* $12.00 (text) $60.00 (images)
  Equivalent to $0.10 per 1K image
{% /table %}
{% /tab %}
{% tab title="Batch" %}
{% table %}
* Input price
* Free of charge
* $1.00
{% /table %}
{% /tab %}`;

test("Gemini follows all pages and authenticates in headers, never in URLs", async () => {
  const urls: string[] = [];
  const fetcher = (async (url, options) => {
    urls.push(String(url)); assert.equal((options!.headers as any)["x-goog-api-key"], "test-secret");
    return Response.json(urls.length === 1 ? { models: [{ name: "models/gemini-example", supportedGenerationMethods: ["generateContent"] }], nextPageToken: "page two" } : { models: [{ name: "models/gemini-example-image", supportedGenerationMethods: ["generateContent"] }, { name: "models/imagen-example", supportedGenerationMethods: ["predict"] }] });
  }) as typeof fetch;
  const result = await fetchModelLists("gemini", "test-secret", fetcher);
  assert.deepEqual(result.image, ["gemini-example-image", "imagen-example"]);
  assert.deepEqual(result.text, ["gemini-example"]);
  assert.ok(urls[1].includes("pageToken=page+two")); assert.ok(urls.every(url => !url.includes("test-secret")));
});
test("failed and malformed model requests do not masquerade as fallback success", async () => {
  await assert.rejects(fetchModelLists("openai", "fake", (async () => new Response("private error", { status: 401 })) as typeof fetch), /Chave recusada/);
  await assert.rejects(fetchModelLists("openai", "fake", (async () => Response.json({ error: "bad" })) as typeof fetch), /catálogo inválido/);
  await assert.rejects(fetchModelLists("gemini", "fake", (async () => Response.json({ models: [], nextPageToken: "same" })) as typeof fetch), /repetiu uma página/);
  assert.deepEqual(await fetchModelLists("openai", "fake", (async () => Response.json({ data: [] })) as typeof fetch), { text: [], image: [], audio: [] });
});
test("classification separates image/transcription and excludes incompatible realtime tools", () => {
  const result = classifyModels("openai", ["o4-mini", "gpt-6-sol", "gpt-image-2", "gpt-4o-transcribe", "gpt-realtime", "gpt-audio", "gpt-codex", "gpt-6-sol"].map(id => ({ id })));
  assert.deepEqual(result, { text: ["gpt-6-sol", "o4-mini"], image: ["gpt-image-2"], audio: ["gpt-4o-transcribe"] });
  assert.deepEqual(classifyModels("gemini", [{ name: "gemini-example" }, { name: "gemini-example-tts", supportedGenerationMethods: ["generateContent"] }]), { text: [], image: [], audio: [] });
});
test("OpenAI prices retain Standard rates, units and both image input modalities", () => {
  const prices = parseOfficialPrices("openai", openai, checkedAt);
  assert.match(prices["gpt-example"].label, /entrada \$1.00, saída \$3.00/);
  assert.match(prices["gpt-image-example"].label, /1M tokens.*imagem: entrada \$8.00, saída \$30.00; texto: entrada \$5.00/);
  assert.match(prices["whisper-1"].label, /minuto/); assert.equal(prices["gpt-example"].checkedAt, checkedAt);
});
test("Gemini keeps paid-tier, context and image resolution qualifiers", () => {
  const prices = parseOfficialPrices("gemini", gemini, checkedAt);
  assert.match(prices["gemini-example"].label, /plano pago/);
  assert.match(prices["gemini-example"].label, /<= 200k tokens \$4.00, prompts > 200k/);
  assert.match(prices["gemini-example"].label, /per 1K image/);
  assert.doesNotMatch(prices["gemini-example"].label, /Free of charge/);
});
test("column order is read from labels; missing labels never become guessed rates", () => {
  const changed = openai.replace("| Model | Input | Output | Cached input |", "| Model | Input | Cached input | Output |");
  assert.match(parseOfficialPrices("openai", changed, checkedAt)["gpt-example"].label, /saída \$0.10/);
  const missing = openai.replace("| Model | Input | Output | Cached input |", "| Model | Unknown | Unknown | Cached input |");
  assert.equal(parseOfficialPrices("openai", missing, checkedAt)["gpt-example"], undefined);
});
test("prices retained after a server restart remain dated and marked stale", () => {
  const previous: ProviderCatalog = { status: "ok", checkedAt, message: "", pricing: { status: "ok", checkedAt, source: "official", message: "", entries: parseOfficialPrices("openai", openai, checkedAt) } };
  const next: ProviderCatalog = { ...previous, pricing: { status: "error", source: "official", message: "failed", entries: {} } };
  const result = retainPreviousPrices(next, previous);
  assert.equal(result.pricing.status, "stale"); assert.equal(result.pricing.checkedAt, checkedAt);
  assert.deepEqual(result.pricing.entries, previous.pricing.entries);
  assert.notEqual(result, next); assert.equal(next.pricing.status, "error");
});
test("image aliases use the same provider ID for pricing and generation", () => {
  const resolved = resolveImageModel("nano_banana");
  assert.equal(modelPriceInfo("nano_banana", { [resolved.model]: { label: "verified-price", source: "official", checkedAt } }).priceLabel, "verified-price");
  assert.equal(resolveImageModel("gemini-nano-banana-3").model, "gemini-nano-banana-3");
  assert.match(modelPriceInfo("o4-mini", {}).source, /openai/); assert.match(modelPriceInfo("dall-e-3", {}).source, /openai/);
});
test("unknown layouts and unknown model versions never invent a price", () => {
  assert.deepEqual(parseOfficialPrices("gemini", gemini.replace("Paid Tier, per 1M tokens in USD", "Unknown units"), checkedAt), {});
  assert.deepEqual(parseOfficialPrices("openai", "<html>Temporarily unavailable</html>", checkedAt), {});
  const prices = parseOfficialPrices("openai", openai, checkedAt);
  assert.match(modelPriceInfo("gpt-example-2099-01-01", prices).priceLabel, /não verificado/);
  assert.match(modelPriceInfo("nano_banana", {}).priceLabel, /não verificado/);
});
test("pricing failures preserve the original date and explicitly mark cached rates stale", async () => {
  const first = await fetchOfficialPrices("openai", true, (async () => new Response(openai)) as typeof fetch);
  assert.equal(first.status, "ok");
  const second = await fetchOfficialPrices("openai", true, (async () => new Response("unavailable", { status: 503 })) as typeof fetch);
  assert.equal(second.status, "stale"); assert.equal(second.checkedAt, first.checkedAt); assert.deepEqual(second.entries, first.entries);
});
test("resolveProviderApiKey unifies header, api_secrets.json and env precedence without blank overrides", () => {
  assert.equal(resolveProviderApiKey({ headerKey: ' "hdr-key" ', storedKey: "stored-key", envKey: "env-key" }), "hdr-key");
  assert.equal(resolveProviderApiKey({ headerKey: "   ", storedKey: "stored-key", envKey: "env-key" }), "stored-key");
  assert.equal(resolveProviderApiKey({ headerKey: undefined, storedKey: "", envKey: "'env-key'" }), "env-key");
  assert.equal(resolveProviderApiKey({ headerKey: "", storedKey: null, envKey: undefined }), "");
});
test("Gemini image model list deduplicates aliases vs canonical IDs and preserves existing selections", () => {
  const afterOk = buildGeminiImageModelChoices(["gemini-2.5-flash-image", "gemini-3-pro-image-preview", "imagen-3.0-generate-002"], "ok");
  assert.deepEqual(afterOk.map(item => item.id), ["nano_banana", "gemini-3-pro-image-preview", "imagen-3.0-generate-002"]);
  assert.equal(afterOk.filter(item => item.canonicalId === "gemini-2.5-flash-image").length, 1);

  // Preview versions still never inherit stable model pricing.
  const stablePrices = parseOfficialPrices("gemini", gemini.replace('id="gemini-example"', 'id="gemini-3-pro-image"'), checkedAt);
  assert.match(modelPriceInfo("gemini-3-pro-image-preview", stablePrices).priceLabel, /não verificado/);

  // Existing selection saved under canonical ID is recognized and cleanly toggled without dropping to zero models.
  assert.equal(isImageModelChoiceEnabled(["gemini-2.5-flash-image"], afterOk[0]), true);
  assert.deepEqual(toggleImageModelSelection(["gemini-2.5-flash-image", "chatgpt_dalle3"], "nano_banana", "gemini-2.5-flash-image"), ["chatgpt_dalle3"]);
  assert.deepEqual(toggleImageModelSelection(["gemini-2.5-flash-image"], "nano_banana", "gemini-2.5-flash-image"), ["gemini-2.5-flash-image"]);
  assert.deepEqual(toggleImageModelSelection(["chatgpt_dalle3"], "nano_banana", "gemini-2.5-flash-image"), ["chatgpt_dalle3", "nano_banana"]);
});
