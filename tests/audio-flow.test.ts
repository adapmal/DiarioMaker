import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { transformSync } from "esbuild";
import {
  buildTranscriptionForm,
  clampAudioBufferForOpenAi,
  decodeWavToMonoPcm16,
  isWhisperHallucinationText,
  parseWavHeader,
  prepareWavChunksForOpenAi,
} from "../server/audioTranscription";
import { alignAudioToExistingScenes } from "../src/lib/timecodeUtils";

test("Whisper requests real timestamps; GPT requests JSON without unsupported parameters", () => {
  const whisper = buildTranscriptionForm(new Uint8Array([1]), "voice.wav", "whisper-1");
  assert.equal(whisper.get("response_format"), "verbose_json");
  assert.deepEqual(whisper.getAll("timestamp_granularities[]"), ["word", "segment"]);
  const gpt = buildTranscriptionForm(new Uint8Array([1]), "voice.wav", "gpt-transcribe");
  assert.equal(gpt.get("model"), "gpt-transcribe");
  assert.equal(gpt.get("response_format"), "json");
  assert.deepEqual(gpt.getAll("timestamp_granularities[]"), []);
});

test("engine defaults do not lock uncontrolled engine buttons", () => {
  const source = fs.readFileSync("src/components/ScriptInputArea.tsx", "utf8");
  const code = source.slice(source.indexOf("  const [localSelectedEngine"), source.indexOf("  const [localOpenAiAudioModel"));
  const values: any[] = [];
  let cursor = 0;
  const context: any = {
    useOpenAiForPrompts: true, preferredEngine: "gemini", preferredTranscriptionEngine: "openai",
    onPreferredEngineChange: undefined, onPreferredTranscriptionEngineChange: undefined,
    React: { useState: (initial: any) => {
      const index = cursor++;
      if (!(index in values)) values[index] = initial;
      return [values[index], (next: any) => { values[index] = next; }];
    } }
  };
  const render = () => {
    cursor = 0;
    return vm.runInNewContext(transformSync("(() => {" + code + "\nreturn { selectedEngine, transcriptionEngine, selectEngine, selectTranscriptionEngine }; })()", { loader: "ts" }).code, context);
  };
  const initial = render();
  assert.equal(initial.selectedEngine, "gemini");
  initial.selectEngine("ollama");
  initial.selectTranscriptionEngine("gemini");
  const changed = render();
  assert.equal(changed.selectedEngine, "ollama");
  assert.equal(changed.transcriptionEngine, "gemini");
});

test("late FileReader callback cannot restore cleared or replaced audio", () => {
  const source = fs.readFileSync("src/components/ScriptInputArea.tsx", "utf8");
  const code = source.slice(source.indexOf("  const audioSelectionVersion"), source.indexOf("  const executeGeneration"));
  const readers: any[] = [];
  let base64: any;
  const context: any = {
    React: { useRef: (current: any) => ({ current }), useEffect: () => {} },
    FileReader: class { onload: any; aborted = false; constructor() { readers.push(this); } abort() { this.aborted = true; } readAsDataURL() {} },
    setAudioBase64: (value: any) => { base64 = value; },
    setAudioFile() {}, setAudioFileName() {}, setAudioMimeType() {}, setAudioPath() {},
    audioInputRef: { current: { value: "" } }
  };
  vm.runInNewContext(transformSync(code + "\n globalThis.select = handleAudioFileChange; globalThis.clear = handleClearAudio;", { loader: "ts" }).code, context);
  const select = () => context.select({ target: { files: [{ name: "a.wav", size: 10, type: "audio/wav" }] } });
  select();
  context.clear();
  readers[0].onload({ target: { result: "stale" } });
  assert.equal(base64, undefined);
  assert.equal(readers[0].aborted, true);
  select(); select();
  readers[1].onload({ target: { result: "old file" } });
  assert.equal(base64, undefined);
  readers[2].onload({ target: { result: "new file" } });
  assert.equal(base64, "new file");
});

test("scene generation respects explicit Gemini despite global OpenAI and returns Ollama scenes", async () => {
  const source = fs.readFileSync("src/App.tsx", "utf8");
  const code = source.slice(source.indexOf("  const handleGenerateStoryboard ="), source.indexOf("  // Regenerate prompts and description for a single Scene"));
  for (const engine of ["gemini", "openai", "ollama"]) {
    let request: any;
    const responseData = { scenes: [{ text: "Narration", prompt: "Scene" }] };
    const context: any = {
      pushToHistory() {}, setIsGenerating() {}, setError(message: string | null) { if (message) throw new Error(message); },
      setStylePreference() {}, setActiveView() {}, setScenes() {}, setNotification() {},
      openAiKey: "fake-key", openAiModel: "global-model", useOpenAiForPrompts: true,
      customApiKey: "", artisticStyles: [], ollamaUrl: "http://local", ollamaModel: "local-model",
      detectStylePreference: () => "auto",
      safeParseResponse: async () => responseData,
      fetch: async (_url: string, options: any) => {
        request = options;
        return { ok: true, json: async () => ({ response: JSON.stringify(responseData) }) };
      }, console,
    };
    vm.runInNewContext(transformSync(code + "\n globalThis.run = handleGenerateStoryboard;", { loader: "ts" }).code, context);
    const result = await context.run("Narration", "auto", undefined, engine, "chosen-model");
    assert.equal(result.length, 1);
    if (engine !== "ollama") {
      assert.equal(Boolean(request.headers["x-use-openai"]), engine === "openai");
      if (engine === "openai") assert.equal(request.headers["x-openai-model"], "chosen-model");
    }
  }
});

test("panel scroll continues at inner boundary without scrolling background", () => {
  const source = fs.readFileSync("src/App.tsx", "utf8");
  const start = source.indexOf("    const handlePanelWheel =");
  const code = source.slice(start, source.indexOf('    panel.addEventListener("wheel"', start));
  const panel: any = { scrollHeight: 1000, clientHeight: 300, scrollTop: 0, parentElement: {}, tagName: "DIV" };
  const inner: any = { scrollHeight: 200, clientHeight: 100, scrollTop: 100, parentElement: panel, tagName: "DIV" };
  const context: any = { panel, window: { getComputedStyle: () => ({ overflowY: "auto" }) } };
  vm.runInNewContext(transformSync(code + "\n globalThis.wheel = handlePanelWheel;", { loader: "ts" }).code, context);
  let prevented = false, stopped = false;
  context.wheel({ target: inner, deltaY: 30, deltaMode: 0, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(inner.scrollTop, 100);
  assert.equal(panel.scrollTop, 30);
  assert.ok(prevented && stopped);
});

test("audio-only generation uses separate transcription and scene engines and the chosen text model", async () => {
  const source = fs.readFileSync("src/App.tsx", "utf8");
  const code = source.slice(source.indexOf("  const handleGenerateStoryboardWithAudio"), source.indexOf("  // Handle mid-project audio upload"));
  for (const transcriptionEngine of ["gemini", "openai"]) {
    let request: any;
    let generatedArgs: any;
    let aligned = false;
    const context: any = {
      openAiAudioModel: "whisper-1", openAiModel: "global-model",
      useOpenAiForPrompts: true, openAiKey: "fake-test-key", customApiKey: "",
      projectName: "Test", persistence: { currentLocation: () => null },
      setIsGenerating() {}, setNotification() {}, setActiveView() {}, setShowScriptModal() {},
      setScriptText() {}, setScenes() {}, setAudioNarrationUrl() {}, setError(message: string) { throw new Error(message); },
      fetch: async (_url: string, options: any) => {
        request = options;
        return { ok: true, json: async () => ({ fullScript: "Texto narrado.", timedWords: [], scenes: [{ text: "Texto narrado." }] }) };
      },
      handleGenerateStoryboard: async (...args: any[]) => { generatedArgs = args; return [{ id: "generated", prompt: "real prompt" }]; },
      alignAudioToExistingScenes() { aligned = true; },
      console,
    };
    vm.runInNewContext(transformSync(code + "\n globalThis.run = handleGenerateStoryboardWithAudio;", { loader: "ts" }).code, context);
    await context.run({ text: "", style: "auto", audioBase64: "data:audio/wav;base64,AA==", selectedEngine: "ollama", transcriptionEngine, openAiTextModel: "chosen-model" });
    assert.equal(JSON.parse(request.body).engine, transcriptionEngine);
    assert.equal(Boolean(request.headers["x-use-openai"]), transcriptionEngine === "openai");
    assert.deepEqual(Array.from(generatedArgs), ["Texto narrado.", "auto", undefined, "ollama", "chosen-model"]);
    assert.equal(aligned, false, "no fabricated alignment when words are absent");
  }
});

function buildSyntheticWav(opts: {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: 16 | 24 | 32;
  audioFormat?: 1 | 3 | 0xfffe;
  subFormat?: 1 | 3;
  extraChunks?: Array<{ id: string; size: number }>;
  samples: (frame: number, channel: number) => number; // [-1, 1]
  totalFrames: number;
}): Buffer {
  const audioFormat = opts.audioFormat ?? 1;
  const subFormat = opts.subFormat ?? 1;
  const bytesPerSample = opts.bitsPerSample / 8;
  const blockAlign = opts.numChannels * bytesPerSample;
  const dataSize = opts.totalFrames * blockAlign;
  const fmtSize = audioFormat === 0xfffe ? 40 : 16;

  const extraChunks = opts.extraChunks ?? [];
  const extraBytes = extraChunks.reduce((acc, c) => acc + 8 + c.size + (c.size & 1), 0);
  const totalSize = 12 + (8 + fmtSize) + extraBytes + (8 + dataSize);
  const buf = Buffer.alloc(totalSize);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(totalSize - 8, 4);
  buf.write("WAVE", 8, "ascii");

  let off = 12;
  buf.write("fmt ", off, "ascii");
  buf.writeUInt32LE(fmtSize, off + 4);
  off += 8;
  buf.writeUInt16LE(audioFormat, off);
  buf.writeUInt16LE(opts.numChannels, off + 2);
  buf.writeUInt32LE(opts.sampleRate, off + 4);
  buf.writeUInt32LE(opts.sampleRate * blockAlign, off + 8);
  buf.writeUInt16LE(blockAlign, off + 12);
  buf.writeUInt16LE(opts.bitsPerSample, off + 14);
  if (audioFormat === 0xfffe) {
    buf.writeUInt16LE(22, off + 16);
    buf.writeUInt16LE(opts.bitsPerSample, off + 18);
    buf.writeUInt32LE(0, off + 20);
    buf.writeUInt16LE(subFormat, off + 24);
  }
  off += fmtSize;

  for (const c of extraChunks) {
    buf.write(c.id, off, "ascii");
    buf.writeUInt32LE(c.size, off + 4);
    off += 8 + c.size + (c.size & 1);
  }

  buf.write("data", off, "ascii");
  buf.writeUInt32LE(dataSize, off + 4);
  off += 8;

  for (let f = 0; f < opts.totalFrames; f++) {
    for (let ch = 0; ch < opts.numChannels; ch++) {
      const v = Math.max(-1, Math.min(1, opts.samples(f, ch)));
      const effectiveFmt = audioFormat === 0xfffe ? subFormat : audioFormat;
      if (effectiveFmt === 1 && opts.bitsPerSample === 16) {
        buf.writeInt16LE(Math.round(v * 32767), off);
      } else if (effectiveFmt === 1 && opts.bitsPerSample === 24) {
        const s24 = Math.round(v * 8388607);
        buf[off] = s24 & 0xff;
        buf[off + 1] = (s24 >> 8) & 0xff;
        buf[off + 2] = (s24 >> 16) & 0xff;
      } else if (effectiveFmt === 3 && opts.bitsPerSample === 32) {
        buf.writeFloatLE(v, off);
      }
      off += bytesPerSample;
    }
  }
  return buf;
}

test("24-bit stereo broadcast WAV and 32-bit float WAV downsample cleanly without silence corruption", () => {
  const sr = 48000;
  const durationSec = 2;
  const wav24 = buildSyntheticWav({
    sampleRate: sr,
    numChannels: 2,
    bitsPerSample: 24,
    extraChunks: [{ id: "bext", size: 602 }, { id: "junk", size: 28 }],
    totalFrames: sr * durationSec,
    samples: (f) => 0.6 * Math.sin((2 * Math.PI * 440 * f) / sr),
  });

  // Force clamping by passing a maxBytes smaller than wav24.length (576KB -> 120KB)
  const clamped = clampAudioBufferForOpenAi(wav24, 120_000);
  assert.ok(clamped.length <= 120_000, `clamped length ${clamped.length} must fit limit`);

  const info = parseWavHeader(clamped);
  assert.ok(info, "clamped output must be a valid WAV");
  assert.equal(info.audioFormat, 1);
  assert.equal(info.numChannels, 1);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.sampleRate, 16000);

  // Verify the actual audio waveform survived (NOT 0x80 DC or zeros!)
  let peak = 0;
  let minVal = 0;
  let maxVal = 0;
  for (let i = 0; i < info.totalFrames; i++) {
    const s = clamped.readInt16LE(info.dataOffset + i * 2) / 32768;
    if (Math.abs(s) > peak) peak = Math.abs(s);
    if (s < minVal) minVal = s;
    if (s > maxVal) maxVal = s;
  }
  assert.ok(peak > 0.5 && peak < 0.7, `expected preserved ~0.6 sine amplitude, got peak=${peak}`);
  assert.ok(minVal < -0.5 && maxVal > 0.5, "signal must oscillate symmetrically around zero");

  // Also test 32-bit IEEE float + WAVE_FORMAT_EXTENSIBLE 24-bit
  const wav32f = buildSyntheticWav({
    sampleRate: 48000,
    numChannels: 2,
    bitsPerSample: 32,
    audioFormat: 3,
    totalFrames: 4800,
    samples: (f) => 0.5 * Math.sin((2 * Math.PI * 440 * f) / 48000),
  });
  const dec32 = decodeWavToMonoPcm16(wav32f, 16000);
  assert.ok(dec32 && dec32.sampleRate === 16000);
  const peak32 = Math.max(...Array.from(dec32.samples, (x) => Math.abs(x) / 32768));
  assert.ok(peak32 > 0.45 && peak32 < 0.55, `32-bit float peak expected ~0.5, got ${peak32}`);

  const wavExt = buildSyntheticWav({
    sampleRate: 48000,
    numChannels: 2,
    bitsPerSample: 24,
    audioFormat: 0xfffe,
    subFormat: 1,
    totalFrames: 4800,
    samples: (f) => 0.4 * Math.sin((2 * Math.PI * 300 * f) / 48000),
  });
  const decExt = decodeWavToMonoPcm16(wavExt, 16000);
  assert.ok(decExt);
  const peakExt = Math.max(...Array.from(decExt.samples, (x) => Math.abs(x) / 32768));
  assert.ok(peakExt > 0.35 && peakExt < 0.45, `WAVE_FORMAT_EXTENSIBLE 24-bit peak expected ~0.4, got ${peakExt}`);
});

test("prepareWavChunksForOpenAi skips long silent gaps, preserves offsets, and rejects pure silence", () => {
  const sr = 16000;
  // 40 seconds: [0..4s silent] [4..10s speech] [10..30s dead silence] [30..35s speech] [35..40s silent]
  const wav = buildSyntheticWav({
    sampleRate: sr,
    numChannels: 1,
    bitsPerSample: 16,
    totalFrames: sr * 40,
    samples: (f) => {
      const t = f / sr;
      if ((t >= 4 && t < 10) || (t >= 30 && t < 35)) {
        return 0.5 * Math.sin(2 * Math.PI * 440 * t);
      }
      return 0;
    },
  });

  const prepared = prepareWavChunksForOpenAi(wav, { minSilenceGapSeconds: 15, maxChunkBytes: 5 * 1024 * 1024 });
  assert.equal(prepared.isWav, true);
  assert.equal(prepared.chunks.length, 2, "20s dead silence gap must split into 2 active chunks");
  assert.equal(prepared.chunks[0].startOffsetSeconds, 3, "first chunk includes 1s leading pad");
  assert.equal(prepared.chunks[1].startOffsetSeconds, 29, "second chunk preserves exact 29s timeline offset");

  // Pure silence yields zero chunks
  const silentWav = buildSyntheticWav({
    sampleRate: sr,
    numChannels: 2,
    bitsPerSample: 24,
    totalFrames: sr * 3,
    samples: () => 0,
  });
  const silentPrepared = prepareWavChunksForOpenAi(silentWav);
  assert.equal(silentPrepared.isWav, true);
  assert.equal(silentPrepared.chunks.length, 0);

  // buildTranscriptionForm fixes .mp3 filename to .wav when buffer is WAV
  const form = buildTranscriptionForm(prepared.chunks[0].buffer, "narration.mp3", "whisper-1");
  const file = form.get("file") as File;
  assert.equal(file.name, "narration.wav");
  assert.equal(file.type, "audio/wav");

  // Hallucination guard detects Amara.org boilerplate without touching normal Portuguese speech
  assert.equal(isWhisperHallucinationText("Legendas pela comunidade Amara.org"), true);
  assert.equal(isWhisperHallucinationText("  Legendas pela comunidade Amara.org.  "), true);
  assert.equal(isWhisperHallucinationText("Hoje meditamos o Evangelho segundo São Mateus."), false);
});

test("alignAudioToExistingScenes stays anchored on 1st biblical reading despite typo and aligns middle reflection + 2nd reading", () => {
  const gospelFirstReadingWithTypo =
    "A origem de Jesus Cristo foi assim Maria sua mãe estava prometida em casamento a José. " +
    "José seu marido era justo e não querendo denunciá la resolveu abandonar Maria em segredo. " +
    "Enquanto José pensava nisso reis que o anjo do Senhor apareceu de insônio e lhe disse não tenhas medo de receber Maria como tua esposa. " +
    "Ela dará à luz um filho e tu lhe darás o nome de Jesus pois ele vai salvar o seu povo de seus pecados.";

  const middleReflection =
    "Estas palavras explicam e antecipam o Natal que estamos esperando em uma família cheia de amor. " +
    "A Sagrada Família de Belém é a primeira imagem humana que ilumina a nossa vocação de cada dia. " +
    "A humanidade de Jesus Deus encarnado começou a ser moldada no aconchego do lar de Nazaré. " +
    "São João Paulo segundo ensina que a paternidade de José era autêntica e profundamente humana. " +
    "O primeiro lar de Jesus foi o carinho cotidiano de Maria e José vivendo em comunhão verdadeira.";

  const gospelSecondReadingExact =
    "Vamos ouvir novamente a Palavra de Deus. " +
    "A origem de Jesus Cristo foi assim Maria sua mãe estava prometida em casamento a José. " +
    "José seu marido era justo e não querendo denunciá la resolveu abandonar Maria em segredo. " +
    "Enquanto José pensava nisso eis que o anjo do Senhor apareceu de insônio e lhe disse não tenhas medo de receber Maria como tua esposa. " +
    "Ela dará à luz um filho e tu lhe darás o nome de Jesus pois ele vai salvar o seu povo de seus pecados.";

  const fullText = `Bom dia queridos irmãos vamos meditar hoje. ${gospelFirstReadingWithTypo} ${middleReflection} ${gospelSecondReadingExact}`;
  const timedWords = fullText.split(/\s+/).filter(Boolean).map((word, idx) => ({
    word: word.replace(/[.,!?]/g, ""),
    start: Number((10 + idx * 0.5).toFixed(2)),
    end: Number((10 + idx * 0.5 + 0.45).toFixed(2)),
  }));

  const scenes: any[] = [
    { id: "s1", text: "A origem de Jesus Cristo foi assim. Maria, sua mãe, estava prometida em casamento a José." },
    { id: "s2", text: "José, seu marido, era justo e, não querendo denunciá-la, resolveu abandonar Maria em segredo." },
    // Notice "eis" here while Whisper produced "reis" in 1st reading and "eis" in 2nd reading!
    { id: "s3", text: "Enquanto José pensava nisso, eis que o anjo do Senhor apareceu de insônio e lhe disse não tenhas medo de receber Maria como tua esposa." },
    { id: "s4", text: "Ela dará à luz um filho e tu lhe darás o nome de Jesus, pois ele vai salvar o seu povo de seus pecados." },
    { id: "s5", text: "Estas palavras explicam e antecipam o Natal que estamos esperando em uma família cheia de amor." },
    { id: "s6", text: "A Sagrada Família de Belém é a primeira imagem humana que ilumina a nossa vocação de cada dia." },
    { id: "s7", text: "A humanidade de Jesus, Deus encarnado, começou a ser moldada no aconchego do lar de Nazaré." },
    { id: "s8", text: "São João Paulo segundo ensina que a paternidade de José era autêntica e profundamente humana." },
    { id: "s9", text: "O primeiro lar de Jesus foi o carinho cotidiano de Maria e José vivendo em comunhão verdadeira." },
    { id: "s10", text: "Enquanto José pensava nisso, eis que o anjo do Senhor apareceu de insônio e lhe disse não tenhas medo de receber Maria como tua esposa." },
    { id: "s11", text: "Ela dará à luz um filho e tu lhe darás o nome de Jesus, pois ele vai salvar o seu povo de seus pecados." },
  ];

  const aligned = alignAudioToExistingScenes(scenes, timedWords);

  // s3 MUST match the 1st reading (right after s2), NOT jump to the 2nd reading!
  assert.ok(
    aligned[2].wordStartIndex! < aligned[4].wordStartIndex!,
    `1st reading s3 (${aligned[2].wordStartIndex}) must come BEFORE middle reflection s5 (${aligned[4].wordStartIndex})`
  );
  assert.equal(aligned[2].wordStartIndex, aligned[1].wordEndIndex! + 1, "s3 must start immediately after s2");
  assert.equal(aligned[3].wordStartIndex, aligned[2].wordEndIndex! + 1, "s4 must follow s3 directly");
  assert.equal(aligned[4].wordStartIndex, aligned[3].wordEndIndex! + 1, "reflection s5 must follow s4 directly");
  assert.ok(aligned[9].wordStartIndex! > aligned[8].wordEndIndex!, "2nd reading s10 must come AFTER reflection s9");
  assert.equal(aligned[10].wordEndIndex, timedWords.length - 1, "final scene s11 must end on the final word");
});
