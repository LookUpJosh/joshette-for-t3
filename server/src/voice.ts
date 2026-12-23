import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

export interface VoiceOption {
  id: string;
  name: string;
  accent: string;
  style: string;
  gender: "female" | "male";
}

export const DEFAULT_VOICE_ID = "en-US-BrianNeural";

// The free Edge endpoint throttles "Multilingual" voices to 3-9s per sentence and often drops the
// connection; the standard voice of the same name answers in well under a second.
const REPLACED_VOICE_IDS: Record<string, string> = {
  "en-US-BrianMultilingualNeural": "en-US-BrianNeural",
  "en-US-AvaMultilingualNeural": "en-US-AvaNeural",
  "en-US-EmmaMultilingualNeural": "en-US-EmmaNeural",
};

export const VOICE_CATALOG: VoiceOption[] = [
  { id: "en-US-BrianNeural", name: "Brian", accent: "US", style: "Deep & reassuring (recommended)", gender: "male" },
  { id: "en-US-JennyNeural", name: "Jenny", accent: "US", style: "Crisp & natural", gender: "female" },
  { id: "en-US-AriaNeural", name: "Aria", accent: "US", style: "Clear & articulate", gender: "female" },
  { id: "en-GB-SoniaNeural", name: "Sonia", accent: "UK", style: "Warm British", gender: "female" },
  { id: "en-US-GuyNeural", name: "Guy", accent: "US", style: "Calm & natural", gender: "male" },
  { id: "en-US-AvaNeural", name: "Ava", accent: "US", style: "Warm & expressive", gender: "female" },
  { id: "en-US-EmmaNeural", name: "Emma", accent: "US", style: "Bright & conversational", gender: "female" },
];

const ALLOWED_VOICE_IDS = new Set(VOICE_CATALOG.map((v) => v.id));

export function isValidVoiceId(voiceId: string | undefined | null): voiceId is string {
  return typeof voiceId === "string" && ALLOWED_VOICE_IDS.has(voiceId);
}

/** Canonical id for a requested or saved voice; undefined when unknown. */
export function resolveVoiceId(voiceId: unknown): string | undefined {
  if (typeof voiceId !== "string") return undefined;
  const id = REPLACED_VOICE_IDS[voiceId] ?? voiceId;
  return isValidVoiceId(id) ? id : undefined;
}

export function getVoiceConfig() {
  const hasGroq = Boolean((process.env.GROQ_API_KEY || "").trim());
  const hasOpenAI = Boolean((process.env.OPENAI_API_KEY || "").trim());
  return {
    voices: VOICE_CATALOG,
    defaultVoiceId: DEFAULT_VOICE_ID,
    whisperEnabled: hasGroq || hasOpenAI,
    ttsProvider:
      hasOpenAI && (process.env.JOSHETTE_TTS_PROVIDER || "").toLowerCase() === "openai"
        ? "openai"
        : "neural",
  };
}

/**
 * Strip markdown formatting, code fences, URLs, and file paths so spoken
 * replies sound like natural human speech instead of punctuation soup.
 */
export function prepareTextForSpeech(raw: string): string {
  if (!raw) return "";
  let text = raw;

  // Replace fenced code blocks with a brief natural cue
  text = text.replace(/```[\s\S]*?```/g, " I included the code in the chat. ");

  // Convert markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

  // Strip bare URLs
  text = text.replace(/https?:\/\/\S+/gi, "");

  // Shorten Windows / POSIX absolute file paths to just the filename
  text = text.replace(/[A-Za-z]:\\(?:[^\s\\]+\\)+([^\s\\]+)/g, "$1");
  text = text.replace(/(?:\/[A-Za-z0-9._-]+){3,}\/([A-Za-z0-9._-]+)/g, "$1");

  // Unwrap inline code backticks
  text = text.replace(/`([^`]+)`/g, "$1");

  // Remove markdown headings, bold/italic markers, blockquotes, horizontal rules, tables
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^\s*[-*•]\s+/gm, "");
  text = text.replace(/^\s*\d+\.\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, " ");
  text = text.replace(/\|/g, ", ");
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/__([^_]+)__/g, "$1");
  text = text.replace(/\*([^*]+)\*/g, "$1");
  text = text.replace(/(^|\s)_([^_]+)_(\s|$)/g, "$1$2$3");
  text = text.replace(/~~([^~]+)~~/g, "$1");

  // Remove most decorative emojis so TTS doesn't pause awkwardly
  text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "");

  // Normalize whitespace & newlines into smooth pauses
  text = text.replace(/\r?\n{2,}/g, ". ");
  text = text.replace(/\r?\n/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(/\.{2,}/g, ".");
  text = text.replace(/\.\s*\./g, ".");

  return text.slice(0, 2400).trim();
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatRatePercent(rate: number): string {
  const clamped = Math.min(1.4, Math.max(0.75, Number.isFinite(rate) ? rate : 1.0));
  const pct = Math.round((clamped - 1.0) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

const TTS_CACHE_MAX = 64;
const ttsCache = new Map<string, { buffer: Buffer; mimeType: string }>();

function getCachedTts(key: string): { buffer: Buffer; mimeType: string } | undefined {
  const hit = ttsCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU recency
  ttsCache.delete(key);
  ttsCache.set(key, hit);
  return hit;
}

function putCachedTts(key: string, value: { buffer: Buffer; mimeType: string }): void {
  if (value.buffer.length > 512 * 1024) return;
  if (ttsCache.has(key)) ttsCache.delete(key);
  ttsCache.set(key, value);
  while (ttsCache.size > TTS_CACHE_MAX) {
    const oldest = ttsCache.keys().next().value;
    if (oldest !== undefined) ttsCache.delete(oldest);
    else break;
  }
}

// Persistent warm Edge TTS WebSocket pool keyed by voiceId so per-sentence synthesis
// skips the ~1-2s TLS + WebSocket + speech.config handshake on every sentence.
interface WarmEdgeEntry {
  tts: MsEdgeTTS;
  ready: Promise<void>;
  lastUsedMs: number;
}

const warmEdgeClients = new Map<string, WarmEdgeEntry>();
const WARM_TTL_MS = 45_000;

function evictWarmClient(voice: string, expected?: MsEdgeTTS): void {
  const existing = warmEdgeClients.get(voice);
  if (!existing) return;
  if (expected && existing.tts !== expected) return;
  warmEdgeClients.delete(voice);
  try {
    existing.tts.close();
  } catch {
    // ignore
  }
}

async function getWarmEdgeClient(voice: string): Promise<MsEdgeTTS> {
  const now = Date.now();
  const existing = warmEdgeClients.get(voice);
  if (existing) {
    if (now - existing.lastUsedMs < WARM_TTL_MS) {
      existing.lastUsedMs = now;
      await existing.ready;
      return existing.tts;
    }
    evictWarmClient(voice, existing.tts);
  }

  // Keep pool compact (max 3 warm voice sockets)
  while (warmEdgeClients.size >= 3) {
    const oldestKey = warmEdgeClients.keys().next().value;
    if (oldestKey) evictWarmClient(oldestKey);
    else break;
  }

  const tts = new MsEdgeTTS({ connectionTimeoutMs: 8000, synthesisTimeoutMs: 18000 });
  const ready = tts
    .setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    .catch((err) => {
      evictWarmClient(voice, tts);
      throw err;
    });
  warmEdgeClients.set(voice, { tts, ready, lastUsedMs: now });
  await ready;
  return tts;
}

/**
 * Pre-warm the Edge TTS WebSocket right when a voice turn starts so the socket is
 * already open and handshaked before sentence 1 finishes generating.
 */
export function warmVoiceTts(voiceId?: string): void {
  const openaiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (openaiKey && (process.env.JOSHETTE_TTS_PROVIDER || "").toLowerCase() === "openai") {
    return;
  }
  const voice = resolveVoiceId(voiceId) ?? DEFAULT_VOICE_ID;
  void getWarmEdgeClient(voice).catch(() => {
    // best-effort pre-warm; synthesizeSpeech handles retries
  });
}

async function runEdgeTtsOnce(tts: MsEdgeTTS, cleanText: string, rateNum: number): Promise<Buffer> {
  const { audioStream } = tts.toStream(escapeXml(cleanText), {
    rate: formatRatePercent(rateNum),
  });

  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Neural TTS timed out"));
    }, 18_000);

    audioStream.on("data", (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    audioStream.on("end", () => {
      clearTimeout(timer);
      resolve();
    });
    audioStream.on("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const buffer = Buffer.concat(chunks);
  if (buffer.length === 0) {
    throw new Error("Neural TTS returned empty audio stream");
  }
  return buffer;
}

export async function synthesizeSpeech(params: {
  text: string;
  voiceId?: string;
  rate?: number;
}): Promise<{ buffer: Buffer; mimeType: string }> {
  const cleanText = prepareTextForSpeech(params.text);
  if (!cleanText) {
    throw new Error("Nothing speakable in text.");
  }

  const voice = resolveVoiceId(params.voiceId) ?? DEFAULT_VOICE_ID;
  const rateNum = typeof params.rate === "number" && Number.isFinite(params.rate) ? params.rate : 1.04;
  const provider =
    (process.env.OPENAI_API_KEY || "").trim() &&
    (process.env.JOSHETTE_TTS_PROVIDER || "").toLowerCase() === "openai"
      ? "openai"
      : "neural";

  const cacheKey = `${provider}|${voice}|${rateNum.toFixed(2)}|${cleanText}`;
  const cached = getCachedTts(cacheKey);
  if (cached) return cached;

  // Optional OpenAI TTS if explicitly enabled via JOSHETTE_TTS_PROVIDER=openai
  const openaiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (provider === "openai" && openaiKey) {
    const openaiVoice = voice.includes("Andrew") || voice.includes("Brian") ? "onyx" : "nova";
    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        authorization: `Bearer ${openaiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.JOSHETTE_OPENAI_TTS_MODEL || "gpt-4o-mini-tts",
        voice: openaiVoice,
        input: cleanText,
        response_format: "mp3",
        speed: Math.min(1.4, Math.max(0.75, rateNum)),
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI TTS failed (${res.status})`);
    }
    const arr = await res.arrayBuffer();
    const out = { buffer: Buffer.from(arr), mimeType: "audio/mpeg" };
    putCachedTts(cacheKey, out);
    return out;
  }

  // Default: free, studio-quality Microsoft Edge Neural TTS over a warm persistent WebSocket
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    let tts: MsEdgeTTS | undefined;
    try {
      tts = await getWarmEdgeClient(voice);
      const buffer = await runEdgeTtsOnce(tts, cleanText, rateNum);
      const out = { buffer, mimeType: "audio/mpeg" };
      putCachedTts(cacheKey, out);
      return out;
    } catch (err) {
      lastErr = err;
      if (tts) evictWarmClient(voice, tts);
      else evictWarmClient(voice);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Neural TTS failed");
}

/**
 * Optional server-side Whisper transcription when GROQ_API_KEY or OPENAI_API_KEY is configured.
 */
export async function transcribeAudio(params: {
  buffer: Buffer;
  mimeType: string;
  filename?: string;
}): Promise<string> {
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const openaiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (!groqKey && !openaiKey) {
    throw new Error("Server transcription requires GROQ_API_KEY or OPENAI_API_KEY.");
  }

  const ext = params.mimeType.includes("mp4") || params.mimeType.includes("m4a")
    ? "m4a"
    : params.mimeType.includes("ogg")
      ? "ogg"
      : params.mimeType.includes("wav")
        ? "wav"
        : "webm";

  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.buffer)], { type: params.mimeType || "audio/webm" });
  form.append("file", blob, params.filename || `voice.${ext}`);

  const endpoint = groqKey
    ? "https://api.groq.com/openai/v1/audio/transcriptions"
    : "https://api.openai.com/v1/audio/transcriptions";
  const model = groqKey
    ? process.env.JOSHETTE_WHISPER_MODEL || "whisper-large-v3-turbo"
    : process.env.JOSHETTE_WHISPER_MODEL || "whisper-1";
  form.append("model", model);
  form.append("language", "en");

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${groqKey || openaiKey}`,
    },
    body: form,
  });

  const data = (await res.json().catch(() => ({}))) as { text?: string; error?: { message?: string } };
  if (!res.ok) {
    throw new Error(data.error?.message || `Transcription failed (${res.status})`);
  }
  return (data.text || "").trim();
}
