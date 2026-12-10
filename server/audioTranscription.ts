export interface WavInfo {
  audioFormat: number; // 1 = PCM, 3 = IEEE Float
  numChannels: number;
  sampleRate: number;
  bitsPerSample: number;
  blockAlign: number;
  dataOffset: number;
  dataSize: number;
  totalFrames: number;
}

export interface PreparedAudioChunk {
  buffer: Buffer;
  startOffsetSeconds: number;
  durationSeconds: number;
}

export interface PreparedWavChunksResult {
  isWav: boolean;
  chunks: PreparedAudioChunk[];
  sampleRate: number;
  totalDurationSeconds: number;
}

const KNOWN_HALLUCINATION_PATTERNS: RegExp[] = [
  /^legendas\s+pela\s+comunidade\s+amara\.?org[.\s!?,;:]*$/i,
  /^amara\.?org[.\s!?,;:]*$/i,
  /^subtitles\s+by\s+the\s+amara\.?org\s+community[.\s!?,;:]*$/i,
];

/** Detects standalone boilerplate strings commonly hallucinated by Whisper on dead silence. */
export function isWhisperHallucinationText(text: string): boolean {
  const cleaned = String(text || "").trim();
  if (!cleaned) return false;
  return KNOWN_HALLUCINATION_PATTERNS.some((re) => re.test(cleaned));
}

function isWavBuffer(bytes: Uint8Array): boolean {
  return (
    bytes.length > 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // RIFF
    bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45 // WAVE
  );
}

/**
 * Parses RIFF/WAVE headers, supporting standard PCM (8/16/24/32-bit), IEEE Float (32/64-bit),
 * WAVE_FORMAT_EXTENSIBLE (0xFFFE), and broadcast WAVs with extra chunks (bext, junk, LIST, etc.).
 */
export function parseWavHeader(buffer: Buffer): WavInfo | null {
  if (!buffer || buffer.length <= 44 || !isWavBuffer(buffer)) return null;

  let offset = 12;
  let fmtOffset = -1;
  let fmtSize = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const chunkDataOffset = offset + 8;

    if (chunkId === "fmt ") {
      fmtOffset = chunkDataOffset;
      fmtSize = size;
    } else if (chunkId === "data") {
      dataOffset = chunkDataOffset;
      dataSize = Math.min(size, Math.max(0, buffer.length - dataOffset));
      break;
    }

    const step = 8 + size + (size & 1);
    if (step <= 0 || offset + step <= offset) break;
    offset += step;
  }

  if (fmtOffset === -1 || fmtSize < 16 || dataOffset === -1 || dataSize <= 0) return null;
  if (fmtOffset + 16 > buffer.length) return null;

  let audioFormat = buffer.readUInt16LE(fmtOffset);
  const numChannels = buffer.readUInt16LE(fmtOffset + 2);
  const sampleRate = buffer.readUInt32LE(fmtOffset + 4);
  const blockAlign = buffer.readUInt16LE(fmtOffset + 12);
  const bitsPerSample = buffer.readUInt16LE(fmtOffset + 14);

  // Unwrap WAVE_FORMAT_EXTENSIBLE (0xFFFE) to underlying PCM (1) or IEEE Float (3) subformat
  if (audioFormat === 0xfffe && fmtSize >= 40 && fmtOffset + 26 <= buffer.length) {
    audioFormat = buffer.readUInt16LE(fmtOffset + 24);
  }

  const isSupportedPcm = audioFormat === 1 && (bitsPerSample === 8 || bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isSupportedFloat = audioFormat === 3 && (bitsPerSample === 32 || bitsPerSample === 64);
  if (!isSupportedPcm && !isSupportedFloat) return null;

  const bytesPerSample = bitsPerSample / 8;
  const effectiveBlockAlign = blockAlign >= numChannels * bytesPerSample ? blockAlign : numChannels * bytesPerSample;
  if (numChannels < 1 || sampleRate <= 0 || effectiveBlockAlign <= 0) return null;

  const totalFrames = Math.floor(dataSize / effectiveBlockAlign);
  if (totalFrames <= 0) return null;

  return {
    audioFormat,
    numChannels,
    sampleRate,
    bitsPerSample,
    blockAlign: effectiveBlockAlign,
    dataOffset,
    dataSize,
    totalFrames,
  };
}

/**
 * Decodes any supported PCM/Float WAV into mono 16-bit signed PCM at <= targetSampleRate
 * using box-averaged anti-aliasing downsampling in a single pass.
 */
export function decodeWavToMonoPcm16(
  buffer: Buffer,
  targetSampleRate: number = 16000
): { samples: Int16Array; sampleRate: number; info: WavInfo } | null {
  const info = parseWavHeader(buffer);
  if (!info) return null;

  const dstSampleRate = Math.min(info.sampleRate, Math.max(4000, Math.floor(targetSampleRate)));
  const ratio = info.sampleRate / dstSampleRate;
  const dstFrames = Math.max(1, Math.floor(info.totalFrames / ratio));
  const samples = new Int16Array(dstFrames);

  const { audioFormat, numChannels, bitsPerSample, blockAlign, dataOffset, totalFrames } = info;
  const bytesPerSample = bitsPerSample / 8;
  const invChannels = 1 / numChannels;

  if (audioFormat === 1 && bitsPerSample === 24) {
    const scale = 1 / 8388608;
    for (let outIdx = 0; outIdx < dstFrames; outIdx++) {
      const srcStart = Math.floor(outIdx * ratio);
      const srcEnd = Math.min(totalFrames, Math.max(srcStart + 1, Math.floor((outIdx + 1) * ratio)));
      let acc = 0;
      for (let f = srcStart; f < srcEnd; f++) {
        let framePos = dataOffset + f * blockAlign;
        let chSum = 0;
        for (let c = 0; c < numChannels; c++) {
          const s = ((buffer[framePos] | (buffer[framePos + 1] << 8) | (buffer[framePos + 2] << 16)) << 8) >> 8;
          chSum += s * scale;
          framePos += 3;
        }
        acc += chSum * invChannels;
      }
      const avg = acc / (srcEnd - srcStart);
      const clamped = avg < -1 ? -1 : avg > 1 ? 1 : avg;
      samples[outIdx] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
  } else if (audioFormat === 1 && bitsPerSample === 16) {
    const scale = 1 / 32768;
    for (let outIdx = 0; outIdx < dstFrames; outIdx++) {
      const srcStart = Math.floor(outIdx * ratio);
      const srcEnd = Math.min(totalFrames, Math.max(srcStart + 1, Math.floor((outIdx + 1) * ratio)));
      let acc = 0;
      for (let f = srcStart; f < srcEnd; f++) {
        let framePos = dataOffset + f * blockAlign;
        let chSum = 0;
        for (let c = 0; c < numChannels; c++) {
          const s = ((buffer[framePos] | (buffer[framePos + 1] << 8)) << 16) >> 16;
          chSum += s * scale;
          framePos += 2;
        }
        acc += chSum * invChannels;
      }
      const avg = acc / (srcEnd - srcStart);
      const clamped = avg < -1 ? -1 : avg > 1 ? 1 : avg;
      samples[outIdx] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
  } else {
    for (let outIdx = 0; outIdx < dstFrames; outIdx++) {
      const srcStart = Math.floor(outIdx * ratio);
      const srcEnd = Math.min(totalFrames, Math.max(srcStart + 1, Math.floor((outIdx + 1) * ratio)));
      let acc = 0;
      for (let f = srcStart; f < srcEnd; f++) {
        let framePos = dataOffset + f * blockAlign;
        let chSum = 0;
        for (let c = 0; c < numChannels; c++) {
          let val = 0;
          if (audioFormat === 1 && bitsPerSample === 8) {
            val = (buffer[framePos] - 128) / 128;
          } else if (audioFormat === 1 && bitsPerSample === 32) {
            val = buffer.readInt32LE(framePos) / 2147483648;
          } else if (audioFormat === 3 && bitsPerSample === 32) {
            val = buffer.readFloatLE(framePos);
          } else if (audioFormat === 3 && bitsPerSample === 64) {
            val = buffer.readDoubleLE(framePos);
          }
          if (Number.isFinite(val)) chSum += val;
          framePos += bytesPerSample;
        }
        acc += chSum * invChannels;
      }
      const avg = acc / (srcEnd - srcStart);
      const clamped = avg < -1 ? -1 : avg > 1 ? 1 : avg;
      samples[outIdx] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
  }

  return { samples, sampleRate: dstSampleRate, info };
}

/** Encodes mono Int16 PCM samples into a clean standard 44-byte-header WAV Buffer. */
export function encodeMonoPcmWav(samples: Int16Array, sampleRate: number, bitsPerSample: 8 | 16 = 16): Buffer {
  const bytesPerSample = bitsPerSample / 8;
  const pcmByteLength = samples.length * bytesPerSample;
  const out = Buffer.allocUnsafe(44 + pcmByteLength);

  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + pcmByteLength, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // Mono
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * bytesPerSample, 28); // Byte rate
  out.writeUInt16LE(bytesPerSample, 32); // Block align
  out.writeUInt16LE(bitsPerSample, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(pcmByteLength, 40);

  if (bitsPerSample === 16) {
    let dst = 44;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      out[dst++] = s & 0xff;
      out[dst++] = (s >> 8) & 0xff;
    }
  } else {
    let dst = 44;
    for (let i = 0; i < samples.length; i++) {
      const u8 = Math.round((samples[i] + 32768) / 256);
      out[dst++] = u8 < 0 ? 0 : u8 > 255 ? 255 : u8;
    }
  }

  return out;
}

/**
 * Downsamples an oversized WAV buffer (including 24-bit / 32-bit PCM & IEEE Float)
 * cleanly to a mono WAV strictly within maxBytes without corrupting sample bit depth.
 */
export function clampAudioBufferForOpenAi(buffer: Buffer, maxBytes: number = 22 * 1024 * 1024): Buffer {
  if (!buffer || buffer.length <= maxBytes) return buffer;

  const info = parseWavHeader(buffer);
  if (!info) return buffer;

  try {
    const durationSec = info.totalFrames / info.sampleRate;
    const maxPcmBytes = Math.max(4000, maxBytes - 44);
    const maxSampleRate16 = Math.floor(maxPcmBytes / (durationSec * 2));

    let targetRate: number;
    let outputBits: 8 | 16;

    if (maxSampleRate16 >= 5500) {
      targetRate = Math.min(info.sampleRate, 16000, maxSampleRate16);
      outputBits = 16;
    } else {
      const maxSampleRate8 = Math.floor(maxPcmBytes / durationSec);
      targetRate = Math.min(info.sampleRate, 16000, Math.max(4000, maxSampleRate8));
      outputBits = 8;
    }

    const decoded = decodeWavToMonoPcm16(buffer, targetRate);
    if (!decoded) return buffer;

    const maxAllowedSamples = Math.floor(maxPcmBytes / (outputBits / 8));
    const boundedSamples = decoded.samples.length > maxAllowedSamples
      ? decoded.samples.subarray(0, maxAllowedSamples)
      : decoded.samples;

    const result = encodeMonoPcmWav(boundedSamples, decoded.sampleRate, outputBits);
    console.log(
      `[Audio Transcoder Server] Downsampled WAV (${info.bitsPerSample}-bit ${info.numChannels}ch ${info.sampleRate}Hz) from ${(buffer.length / 1024 / 1024).toFixed(2)}MB down to ${(result.length / 1024 / 1024).toFixed(2)}MB (${decoded.sampleRate}Hz Mono ${outputBits}-bit PCM)`
    );
    return result;
  } catch (err) {
    console.warn("[Audio Transcoder Server] WAV downsampling failed, keeping original:", err);
    return buffer;
  }
}

/**
 * Prepares a WAV buffer for OpenAI Whisper at native 16 kHz 16-bit Mono quality:
 * - Decodes 8/16/24/32-bit PCM & 32/64-bit Float WAVs accurately
 * - Skips long dead-silence gaps (>= minSilenceGapSeconds) that trigger Whisper hallucinations
 * - Splits long speech segments into <= maxChunkBytes chunks at the quietest natural pause
 *   while recording exact startOffsetSeconds for seamless timeline timestamp restoration.
 */
export function prepareWavChunksForOpenAi(
  buffer: Buffer,
  options: {
    maxChunkBytes?: number;
    targetSampleRate?: number;
    minSilenceGapSeconds?: number;
    silenceThreshold?: number;
  } = {}
): PreparedWavChunksResult {
  const maxChunkBytes = options.maxChunkBytes ?? 19 * 1024 * 1024; // ~9.9 min at 16kHz 16-bit mono
  const targetSampleRate = options.targetSampleRate ?? 16000;
  const minSilenceGapSeconds = options.minSilenceGapSeconds ?? 15;
  const silenceThreshold = options.silenceThreshold ?? 0.002; // ~ -54 dBFS

  const decoded = decodeWavToMonoPcm16(buffer, targetSampleRate);
  if (!decoded) {
    return {
      isWav: false,
      chunks: [{ buffer, startOffsetSeconds: 0, durationSeconds: 0 }],
      sampleRate: 0,
      totalDurationSeconds: 0,
    };
  }

  const { samples, sampleRate } = decoded;
  const totalSamples = samples.length;
  const totalDurationSeconds = totalSamples / sampleRate;
  const peakIntThreshold = Math.max(1, Math.round(silenceThreshold * 32768));

  // 1. Scan 1-second windows to detect active speech regions
  const totalSeconds = Math.ceil(totalSamples / sampleRate);
  const rawActiveRegions: Array<[number, number]> = [];
  let activeStartSec = -1;

  for (let sec = 0; sec < totalSeconds; sec++) {
    const start = sec * sampleRate;
    const end = Math.min(totalSamples, start + sampleRate);
    let peak = 0;
    for (let i = start; i < end; i++) {
      const a = samples[i] < 0 ? -samples[i] : samples[i];
      if (a > peak) {
        peak = a;
        if (peak >= peakIntThreshold) break;
      }
    }
    const isActive = peak >= peakIntThreshold;
    if (isActive && activeStartSec === -1) {
      activeStartSec = sec;
    } else if (!isActive && activeStartSec !== -1) {
      rawActiveRegions.push([activeStartSec, sec]);
      activeStartSec = -1;
    }
  }
  if (activeStartSec !== -1) {
    rawActiveRegions.push([activeStartSec, totalSeconds]);
  }

  if (rawActiveRegions.length === 0) {
    return {
      isWav: true,
      chunks: [],
      sampleRate,
      totalDurationSeconds,
    };
  }

  // 2. Merge active regions separated by less than minSilenceGapSeconds and add 1s safety padding
  const mergedRegions: Array<[number, number]> = [];
  for (const [s, e] of rawActiveRegions) {
    if (mergedRegions.length > 0 && s - mergedRegions[mergedRegions.length - 1][1] < minSilenceGapSeconds) {
      mergedRegions[mergedRegions.length - 1][1] = e;
    } else {
      mergedRegions.push([s, e]);
    }
  }

  const paddedSampleRanges: Array<[number, number]> = [];
  for (const [s, e] of mergedRegions) {
    const startSample = Math.max(0, (s - 1) * sampleRate);
    const endSample = Math.min(totalSamples, (e + 1) * sampleRate);
    if (paddedSampleRanges.length > 0 && startSample <= paddedSampleRanges[paddedSampleRanges.length - 1][1]) {
      paddedSampleRanges[paddedSampleRanges.length - 1][1] = Math.max(
        paddedSampleRanges[paddedSampleRanges.length - 1][1],
        endSample
      );
    } else if (endSample > startSample) {
      paddedSampleRanges.push([startSample, endSample]);
    }
  }

  // 3. Split any region larger than maxChunkBytes at the quietest pause near the boundary
  const maxChunkSamples = Math.max(sampleRate, Math.floor((maxChunkBytes - 44) / 2));
  const searchWindowSamples = Math.min(Math.floor(maxChunkSamples * 0.25), 25 * sampleRate);
  const rmsWindowSamples = Math.max(1, Math.floor(sampleRate * 0.25));
  const chunks: PreparedAudioChunk[] = [];

  for (const [rangeStart, rangeEnd] of paddedSampleRanges) {
    let cursor = rangeStart;
    while (rangeEnd - cursor > maxChunkSamples) {
      const hardLimit = cursor + maxChunkSamples;
      const searchStart = Math.max(cursor + Math.floor(maxChunkSamples * 0.5), hardLimit - searchWindowSamples);
      let bestSplit = hardLimit;
      let lowestEnergy = Infinity;

      for (let pos = searchStart; pos + rmsWindowSamples <= hardLimit; pos += rmsWindowSamples) {
        let energy = 0;
        for (let i = pos; i < pos + rmsWindowSamples; i++) {
          const v = samples[i];
          energy += v * v;
        }
        if (energy < lowestEnergy) {
          lowestEnergy = energy;
          bestSplit = pos + Math.floor(rmsWindowSamples / 2);
        }
      }

      if (bestSplit <= cursor) bestSplit = hardLimit;
      const slice = samples.subarray(cursor, bestSplit);
      chunks.push({
        buffer: encodeMonoPcmWav(slice, sampleRate, 16),
        startOffsetSeconds: cursor / sampleRate,
        durationSeconds: slice.length / sampleRate,
      });
      cursor = bestSplit;
    }

    if (rangeEnd > cursor) {
      const slice = samples.subarray(cursor, rangeEnd);
      chunks.push({
        buffer: encodeMonoPcmWav(slice, sampleRate, 16),
        startOffsetSeconds: cursor / sampleRate,
        durationSeconds: slice.length / sampleRate,
      });
    }
  }

  return {
    isWav: true,
    chunks,
    sampleRate,
    totalDurationSeconds,
  };
}

/** Whisper alone supports the word/segment timestamp request used by this app. */
export function buildTranscriptionForm(audio: Uint8Array, filename: string, model: string) {
  const form = new FormData();
  const audioIsWav = isWavBuffer(audio);
  let effectiveFilename = filename || (audioIsWav ? "narration.wav" : "narration.mp3");
  if (audioIsWav && !effectiveFilename.toLowerCase().endsWith(".wav")) {
    effectiveFilename = effectiveFilename.replace(/\.[^.]+$/, "") + ".wav";
  }
  const mime = audioIsWav || effectiveFilename.toLowerCase().endsWith(".wav") ? "audio/wav" : "audio/mpeg";
  form.append("file", new Blob([new Uint8Array(audio)], { type: mime }), effectiveFilename);
  form.append("model", model);
  form.append("response_format", model === "whisper-1" ? "verbose_json" : "json");
  if (model === "whisper-1") {
    form.append("timestamp_granularities[]", "word");
    form.append("timestamp_granularities[]", "segment");
  }
  form.append("language", "pt");
  return form;
}
