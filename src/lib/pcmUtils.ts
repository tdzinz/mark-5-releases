export const INPUT_SAMPLE_RATE = 16000;
export const OUTPUT_SAMPLE_RATE = 24000;
export const CHUNK_DURATION_MS = 100;
export const INPUT_CHUNK_SAMPLES = (INPUT_SAMPLE_RATE * CHUNK_DURATION_MS) / 1000; // 1600

export function createSilence100ms(): Int16Array {
  return new Int16Array(INPUT_CHUNK_SAMPLES);
}

export function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(slice));
  }
  return btoa(binary);
}

export function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const byteLength = binary.length;
  // Bảo đảm độ dài chẵn (2 byte / mẫu Int16)
  const usableLength = byteLength - (byteLength % 2);
  const buffer = new ArrayBuffer(usableLength);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < usableLength; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(buffer);
}

export function computeRmsLevel(pcm: Int16Array): number {
  if (pcm.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] / 32768;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / pcm.length);
  return Math.min(1, rms * 3.8);
}

/** Gói có tiếng thật hay chỉ là im lặng (máy chủ có thể gửi cả gói im lặng). */
export function hasSound(pcm: Int16Array): boolean {
  return pcm.some((v) => v > 200 || v < -200);
}

export function float32ToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

export function mixAudioBufferToMono(audioBuffer: AudioBuffer): Float32Array {
  const channels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;
  if (channels === 1) {
    return audioBuffer.getChannelData(0).slice();
  }
  const mixed = new Float32Array(length);
  for (let c = 0; c < channels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < length; i++) {
      mixed[i] += data[i] / channels;
    }
  }
  return mixed;
}

export function resampleMonoTo16kPcm(
  mono: Float32Array,
  sourceSampleRate: number
): Int16Array {
  if (Math.abs(sourceSampleRate - INPUT_SAMPLE_RATE) < 1) {
    return float32ToInt16(mono);
  }
  const ratio = sourceSampleRate / INPUT_SAMPLE_RATE;
  const targetLength = Math.max(1, Math.round(mono.length / ratio));
  const resampled = new Float32Array(targetLength);

  for (let i = 0; i < targetLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = mono[Math.min(idx, mono.length - 1)] ?? 0;
    const s1 = mono[Math.min(idx + 1, mono.length - 1)] ?? s0;
    resampled[i] = s0 + (s1 - s0) * frac;
  }

  return float32ToInt16(resampled);
}
