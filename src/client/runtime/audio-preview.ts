import {
  DEFAULT_ALARM_SOUND_ID,
  getBundledNaturalSound,
  isBundledNaturalSoundId,
  resolvePlayableSoundId,
  type AlarmSoundId,
} from '@/domain/scheduler';

const MAX_PREVIEW_DURATION_SEC = 15;

let sharedAudioContext: AudioContext | null = null;
let activeSource: AudioBufferSourceNode | null = null;
let activeStopTimer: ReturnType<typeof setTimeout> | null = null;
let previewSeq = 0;
const decodedBufferCache = new Map<string, AudioBuffer>();

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new Ctor();
  }
  return sharedAudioContext;
}

export function stopActiveSoundPreview(): void {
  previewSeq += 1;
  if (activeStopTimer !== null) {
    clearTimeout(activeStopTimer);
    activeStopTimer = null;
  }
  if (activeSource) {
    const src = activeSource;
    activeSource = null;
    src.onended = null;
    try {
      src.stop();
      src.disconnect();
    } catch {
      // ignore already-stopped node
    }
  }
}

/**
 * Plays a bundled natural non-musical `.wav` sound preview using CSP-safe
 * `AudioContext.decodeAudioData` (no `blob:`/`data:` media-src required).
 * Always fetches strictly from the local origin (`/sounds/natural/<id>.wav`),
 * never through remote `API_BASE_URL`.
 */
export async function previewNaturalSound(
  soundId: AlarmSoundId,
  onEnded?: () => void,
): Promise<{ ok: boolean; error?: string }> {
  stopActiveSoundPreview();
  const mySeq = previewSeq;

  if (soundId === 'silent') {
    onEnded?.();
    return { ok: true };
  }

  const resolved = resolvePlayableSoundId(soundId, false);
  if (resolved === 'silent') {
    onEnded?.();
    return { ok: true };
  }
  const playableId = isBundledNaturalSoundId(resolved)
    ? resolved
    : DEFAULT_ALARM_SOUND_ID;

  const ctx = getAudioContext();
  if (!ctx) {
    return { ok: false, error: 'المتصفح لا يدعم تشغيل الصوت في هذه البيئة.' };
  }

  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (mySeq !== previewSeq) {
      return { ok: true };
    }

    const assetPath = getBundledNaturalSound(playableId).relativePath;
    // Relative `./sounds/...` ensures base `./` works in both Next.js root & Vite native WebView
    const fetchUrl =
      typeof window !== 'undefined' &&
      (window.location.protocol === 'file:' ||
        window.location.pathname.endsWith('.html'))
        ? `.${assetPath}`
        : assetPath;

    let audioBuffer = decodedBufferCache.get(playableId) ?? null;
    if (!audioBuffer) {
      const res = await fetch(fetchUrl, { cache: 'force-cache' });
      if (mySeq !== previewSeq) {
        return { ok: true };
      }
      if (!res.ok) {
        return { ok: false, error: 'تعذر تحميل ملف الصوت المحلي.' };
      }
      const arrayBuf = await res.arrayBuffer();
      if (mySeq !== previewSeq) {
        return { ok: true };
      }
      audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));
      decodedBufferCache.set(playableId, audioBuffer);
    }

    if (mySeq !== previewSeq) {
      return { ok: true };
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);
    activeSource = source;

    let endedFired = false;
    const fireEndedOnce = () => {
      if (endedFired) return;
      endedFired = true;
      onEnded?.();
    };

    source.onended = () => {
      if (activeSource === source) {
        activeSource = null;
      }
      if (activeStopTimer !== null) {
        clearTimeout(activeStopTimer);
        activeStopTimer = null;
      }
      fireEndedOnce();
    };

    const playDuration = Math.min(
      audioBuffer.duration || 3,
      MAX_PREVIEW_DURATION_SEC,
    );
    source.start(0, 0, playDuration);
    activeStopTimer = setTimeout(() => {
      if (mySeq !== previewSeq) return;
      stopActiveSoundPreview();
      fireEndedOnce();
    }, Math.ceil(playDuration * 1000) + 200);

    return { ok: true };
  } catch {
    if (mySeq === previewSeq) {
      stopActiveSoundPreview();
    }
    return { ok: false, error: 'تعذر تشغيل معاينة الصوت.' };
  }
}
