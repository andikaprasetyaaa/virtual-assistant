/**
 * Gemini REST adapter: structured chat reasoning, natural Indonesian TTS and PCM speech-to-text.
 */

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GenerateResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
  error?: { message?: string };
}

export class GeminiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const VOICE_OPTIONS = [
  { id: 'Leda', label: 'Haerin Soft (Leda) — lembut, kalem, logat idol Korea-Indo' },
  { id: 'Achernar', label: 'Haerin Airy (Achernar) — sangat lembut & hangat' },
  { id: 'Aoede', label: 'Haerin Bright (Aoede) — manis, ceria & natural' },
  { id: 'Sulafat', label: 'Haerin Calm (Sulafat) — tenang & fokus' },
  { id: 'Zephyr', label: 'Haerin Playful (Zephyr) — ringan & ekspresif' },
  { id: 'Kore', label: 'Haerin Direct (Kore) — tegas untuk audit kritis' },
] as const;

const HAERIN_BASE_PROFILE =
  'Speak naturally in Bahasa Indonesia with the gentle, soft, airy, youthful Korean-idol vocal timbre and unhurried melodic cadence inspired by Haerin (calm, slightly shy yet warm, subtle soft Korean-Asian lilt on vowels, crisp delicate consonants, intimate close-mic video-call tone, never robotic or announcer-like).';

const EMOTION_VOICE_DIRECTION: Record<string, string> = {
  warm: `${HAERIN_BASE_PROFILE} Mood: warm, affectionate, comforting, with a gentle soft smile in the voice.`,
  happy: `${HAERIN_BASE_PROFILE} Mood: brightly smiling, softly cheerful, light melodic lift at phrase endings.`,
  proud: `${HAERIN_BASE_PROFILE} Mood: genuinely proud and encouraging, warm bright tone with soft enthusiasm.`,
  thinking: `${HAERIN_BASE_PROFILE} Mood: softly thoughtful and curious, slightly slower natural pauses as if thinking together.`,
  skeptical: `${HAERIN_BASE_PROFILE} Mood: calm, honest, gently firm devil's-advocate pushback—caring but direct, measured tempo, zero harshness.`,
  concerned: `${HAERIN_BASE_PROFILE} Mood: empathetic, softly concerned, reassuring and attentive.`,
  surprised: `${HAERIN_BASE_PROFILE} Mood: cute light surprise, bright airy inflection.`,
  neutral: `${HAERIN_BASE_PROFILE} Mood: relaxed, clear, conversational everyday tone.`,
};

export function haerinVoiceStyle(emotion: string): string {
  return EMOTION_VOICE_DIRECTION[emotion] ?? EMOTION_VOICE_DIRECTION.warm;
}

export function resolveVoice(requested: string | null | undefined, fallback: string): string {
  // Gracefully map legacy local VoxCPM2 voice IDs to matched Haerin cloud voices
  const legacyMap: Record<string, string> = {
    haerin_soft: 'Leda',
    haerin_warm: 'Achernar',
    haerin_cheerful: 'Aoede',
    haerin_calm: 'Sulafat',
  };
  const mapped = requested ? (legacyMap[requested] ?? requested) : fallback;
  return VOICE_OPTIONS.some((v) => v.id === mapped) ? mapped : fallback;
}

export class GeminiClient {
  constructor(private readonly apiKey: string) {}

  private async generate(model: string, body: unknown, timeoutMs: number): Promise<GeminiPart[]> {
    const res = await fetch(`${API_BASE}/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new GeminiError(`Gemini ${model} ${res.status}: ${detail.slice(0, 240)}`, res.status);
    }
    const data = (await res.json()) as GenerateResponse;
    return data.candidates?.[0]?.content?.parts ?? [];
  }

  /** JSON-mode reasoning call returning the parsed object. */
  async generateJson<T>(model: string, system: string, contents: GeminiContent[], schema: unknown): Promise<T> {
    const parts = await this.generate(
      model,
      {
        systemInstruction: { parts: [{ text: system }] },
        contents,
        generationConfig: {
          temperature: 0.75,
          responseMimeType: 'application/json',
          responseSchema: schema,
        },
      },
      25_000,
    );
    const text = parts.map((p) => p.text ?? '').join('');
    return JSON.parse(text) as T;
  }

  /** Natural Indonesian neural speech. Always returns a browser-decodable WAV. */
  async synthesize(model: string, text: string, voice: string, style: string): Promise<Uint8Array> {
    const parts = await this.generate(
      model,
      {
        contents: [{ role: 'user', parts: [{ text: `${style}\n${text}` }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      },
      28_000,
    );
    const inline = parts.find((p) => p.inlineData)?.inlineData;
    if (!inline) throw new GeminiError('TTS returned no audio', 502);
    const bytes = base64ToBytes(inline.data);
    const mime = inline.mimeType.toLowerCase();
    if (mime.includes('wav')) return bytes;
    const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);
    return pcm16ToWav(bytes, rate);
  }

  /** Transcribes browser audio (webm/ogg/mp4/wav) or raw PCM16 spoken in Indonesian. */
  async transcribeAudio(model: string, audioBase64: string, mimeType: string): Promise<string> {
    const parts = await this.generate(
      model,
      {
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: 'Transkripsikan ucapan dalam audio ini persis apa adanya (Bahasa Indonesia, boleh campur Inggris). Balas HANYA teks transkripnya tanpa tanda kutip. Jika hening atau tidak jelas, balas kosong.',
              },
              { inlineData: { mimeType, data: audioBase64 } },
            ],
          },
        ],
        generationConfig: { temperature: 0 },
      },
      20_000,
    );
    return parts
      .map((p) => p.text ?? '')
      .join('')
      .trim();
  }

  /** Transcribes 16-bit mono PCM (base64) spoken in Indonesian. */
  async transcribePcm(model: string, pcmBase64: string, sampleRate: number): Promise<string> {
    const wav = pcm16ToWav(base64ToBytes(pcmBase64), sampleRate);
    return this.transcribeAudio(model, bytesToBase64(wav), 'audio/wav');
  }
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

export function pcm16ToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const writeStr = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, 'data');
  v.setUint32(40, pcm.length, true);
  const out = new Uint8Array(44 + pcm.length);
  out.set(new Uint8Array(header), 0);
  out.set(pcm, 44);
  return out;
}
