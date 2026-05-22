// Offscreen audio player.
//
// Why this file exists: Chrome MV3 forbids autoplay on programmatic popup
// windows (chrome.windows.create without a user gesture). The quiz popup used
// to play its appear-sound directly in the quiz page, which started silently
// failing once Chrome tightened the autoplay policy.
//
// Offscreen documents created with reason AUDIO_PLAYBACK are explicitly
// allowed to play audio without a user gesture, so we delegate the whole
// sound pipeline here. The background service worker sends a single message
// (OFFSCREEN_PLAY_POPUP_SOUND) and this script handles it.

type PopupSoundVariant = 'default' | 'notification' | 'custom';

interface PlayPopupSoundMessage {
  type: 'OFFSCREEN_PLAY_POPUP_SOUND';
  variant: PopupSoundVariant;
  /** Normalized 0..1 volume. */
  volume: number;
  /** Only provided when variant === 'custom'. */
  customDataUrl?: string;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function playCustom(dataUrl: string, volume: number): void {
  try {
    console.log('[offscreen] custom audio start volume=%s urlHead=%s', volume, dataUrl.slice(0, 48));
    const audio = new Audio(dataUrl);
    audio.volume = volume * volume; // perceptual taper — matches QuizCard behaviour
    void audio.play()
      .then(() => console.log('[offscreen] custom audio playback started'))
      .catch((err) => {
        // Surface the reason so we can tell NotAllowedError from decode errors.
        console.warn('[offscreen] custom audio play rejected', err);
      });
  } catch (err) {
    console.warn('[offscreen] custom audio construct failed', err);
  }
}

// Build a short chime as an in-memory WAV file and return it as a data URL.
// We synthesize PCM samples directly instead of relying on the Web Audio
// API's OscillatorNode because AudioContext in MV3 offscreen documents
// sometimes stays SUSPENDED even after resume() — the context requires a
// user gesture, which an offscreen doc spawned by the background SW never
// receives. HTMLAudioElement (new Audio().play()) IS explicitly allowed in
// offscreen docs created with reason 'AUDIO_PLAYBACK', so we feed it a raw
// WAV data URL and bypass the Web Audio autoplay gate entirely.
function buildChimeWavDataUrl(variant: 'default' | 'notification', volume: number): string {
  const sampleRate = 22050;
  const durationSec = variant === 'notification' ? 0.33 : 0.24;
  const samples = Math.floor(sampleRate * durationSec);
  const isNotification = variant === 'notification';
  const pcm = new Int16Array(samples);

  for (let i = 0; i < samples; i++) {
    const t = i / sampleRate;
    let freq: number;
    let envelope: number;

    if (isNotification) {
      if (t < 0.16) {
        const r = Math.min(1, t / 0.12);
        freq = 740 + (980 - 740) * r;
        envelope = t < 0.03 ? t / 0.03 : Math.max(0, 1 - (t - 0.03) / 0.19);
      } else {
        freq = 1240;
        const t2 = t - 0.16;
        envelope = t2 < 0.02 ? t2 / 0.02 : Math.max(0, 1 - (t2 - 0.02) / 0.15);
      }
    } else {
      const r = Math.min(1, t / 0.12);
      freq = 660 + (840 - 660) * r;
      envelope = t < 0.03 ? t / 0.03 : Math.max(0, 1 - (t - 0.03) / 0.19);
    }

    const sample = Math.sin(2 * Math.PI * freq * t) * envelope * volume * 0.6;
    pcm[i] = Math.max(-32767, Math.min(32767, Math.round(sample * 32767)));
  }

  const dataSize = pcm.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);         // PCM chunk size
  view.setUint16(20, 1, true);          // PCM format
  view.setUint16(22, 1, true);          // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true);          // block align
  view.setUint16(34, 16, true);         // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  new Uint8Array(buffer, 44).set(new Uint8Array(pcm.buffer));

  // Base64 encode the ArrayBuffer. btoa needs a binary string, so we chunk to
  // stay under String.fromCharCode's argument-length limit on large buffers.
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
  }
  return 'data:audio/wav;base64,' + btoa(binary);
}

function playBuiltIn(variant: 'default' | 'notification', volume: number): void {
  try {
    const url = buildChimeWavDataUrl(variant, volume);
    console.log('[offscreen] builtin chime variant=%s volume=%s urlSize=%s', variant, volume, url.length);
    const audio = new Audio(url);
    audio.volume = 1; // volume is already baked into the PCM samples
    void audio.play()
      .then(() => console.log('[offscreen] builtin chime playback started'))
      .catch((err) => {
        console.warn('[offscreen] builtin chime play rejected', err);
      });
  } catch (err) {
    console.warn('[offscreen] builtin chime build failed', err);
  }
}

console.log('[offscreen] audio module loaded, registering onMessage listener');

chrome.runtime.onMessage.addListener((rawMsg: unknown, _sender, sendResponse) => {
  const msg = rawMsg as Record<string, unknown> | null;
  if (!msg || typeof msg.type !== 'string') return;

  // Readiness probe — the background SW polls this after creating the
  // offscreen document so it knows our message listener is wired up before
  // dispatching the actual audio command. Eliminates the race where
  // chrome.offscreen.createDocument resolves before audio.ts has loaded.
  if (msg.type === 'OFFSCREEN_PING') {
    console.log('[offscreen] PING received, replying with PONG');
    sendResponse({ ok: true, ready: true });
    return;
  }

  if (msg.type !== 'OFFSCREEN_PLAY_POPUP_SOUND') return;

  const play = msg as Partial<PlayPopupSoundMessage>;
  console.log('[offscreen] PLAY request', { variant: play.variant, volume: play.volume, hasCustomUrl: !!play.customDataUrl });
  const volume = clamp01(typeof play.volume === 'number' ? play.volume : 0);
  if (volume <= 0) {
    console.warn('[offscreen] play skipped — volume is 0 or NaN');
    sendResponse({ ok: true, skipped: 'volume=0' });
    return;
  }

  if (play.variant === 'custom' && typeof play.customDataUrl === 'string' && play.customDataUrl.length > 0) {
    playCustom(play.customDataUrl, volume);
  } else {
    playBuiltIn(play.variant === 'default' ? 'default' : 'notification', volume);
  }

  sendResponse({ ok: true });
});
