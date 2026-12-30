import { closeContext } from './audioContext';
import { type AppAudioEvent, type AudioApp, desktop } from './desktop';
import { MicCapture, type PcmChunkCallback } from './micCapture';
import {
  CHUNK_DURATION_MS,
  computeRmsLevel,
  createSilence100ms,
  INPUT_CHUNK_SAMPLES,
  INPUT_SAMPLE_RATE,
} from './pcmUtils';

const PREFIX = 'app:';
const BROWSERS = new Set([
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'browser.exe', // Cốc Cốc
  'opera.exe',
]);

const FRAME_SAMPLES = 320; // mỗi gói từ tiến trình phụ là 20 ms ở 16 kHz
const SOURCE_ACTIVE_MS = 100;
const MAX_WAIT_FRAMES = 15;
const QUIET_AFTER_MS = 300;

export const appSourceId = (exe: string) => `${PREFIX}${exe}`;
export const isAppSource = (sourceId: string) => sourceId.startsWith(PREFIX);
export const exeOf = (sourceId: string) => sourceId.slice(PREFIX.length);
export const isBrowser = (exe: string) => BROWSERS.has(exe);

export async function listAudioApps(): Promise<AudioApp[]> {
  const apps = (await desktop?.listAudioApps().catch(() => [])) ?? [];
  return apps.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

interface RecordingFeed {
  ctx: AudioContext;
  stream: MediaStream;
  node?: AudioWorkletNode;
}

interface AppCaptureEvents {
  onOpenChange: (open: boolean) => void;
  onMicApps: (apps: AudioApp[]) => void;
  onLost: () => void;
}

/** Thu tiếng khách: từ thiết bị, từ mọi tiếng của máy, hoặc từ riêng một chương trình. */
export class ClientCapture extends MicCapture {
  private app: AppSession | null = null;

  public async startApp(
    exe: string,
    onChunk: PcmChunkCallback,
    { onOpenChange, onMicApps, onLost }: AppCaptureEvents
  ): Promise<void> {
    this.closeApp();
    const session = new AppSession(onChunk, onOpenChange, onMicApps, () => {
      if (this.app !== session) return;
      this.closeApp();
      onLost();
    });
    this.app = session;
    await session.open(exe);
  }

  public override getStream(): MediaStream | null {
    return this.app?.getStream() ?? super.getStream();
  }

  public override stop(): Promise<void> {
    this.closeApp();
    return super.stop();
  }

  private closeApp(): void {
    this.app?.close();
    this.app = null;
  }
}

/**
 * Chuyển thẳng từng mẫu tiếng tới máy dịch, không đi qua AudioContext:
 * hai bộ âm thanh lệch nhịp nhau sẽ tạo ra quãng ngắt giữa lời nói.
 */
class AppSession {
  private id: number | null = null;
  private closed = false;
  private unsubscribe: (() => void) | undefined;
  private quietTimer = 0;
  private lastPacketAt = 0;
  private rest = new Uint8Array(0);
  /** Một chương trình có thể phát tiếng từ nhiều tiến trình gốc. */
  private sources = new Map<number, { frames: Int16Array[]; at: number }>();
  private chunk = createSilence100ms();
  private filled = 0;
  private recording: RecordingFeed | null = null;

  constructor(
    private onChunk: PcmChunkCallback,
    private onOpenChange: (open: boolean) => void,
    private onMicApps: (apps: AudioApp[]) => void,
    private onEnd: () => void
  ) {}

  public async open(exe: string): Promise<void> {
    if (!desktop) throw new Error('Chỉ có trong app Windows.');
    this.unsubscribe = desktop.onAppAudio((id, event) => {
      if (id === this.id) this.handle(event); // bỏ gói còn sót của lần nghe trước
    });
    // Chương trình không phát gì thì vẫn gửi im lặng đều đặn để phiên dịch không bị đóng
    this.quietTimer = window.setInterval(() => {
      if (performance.now() - this.lastPacketAt > QUIET_AFTER_MS) this.emit(createSilence100ms());
    }, CHUNK_DURATION_MS);

    const id = await desktop.startAppAudio(exe);
    if (this.closed) void desktop.stopAppAudio(id);
    else this.id = id;
  }

  public close(): void {
    this.closed = true;
    this.unsubscribe?.();
    window.clearInterval(this.quietTimer);
    if (this.id !== null) void desktop?.stopAppAudio(this.id);
    this.id = null;
    void closeContext(this.recording?.ctx ?? null);
    this.recording = null;
  }

  /** Chỉ tạo khi cần ghi âm. */
  public getStream(): MediaStream {
    if (!this.recording) {
      const ctx = new AudioContext({ sampleRate: INPUT_SAMPLE_RATE });
      const output = ctx.createMediaStreamDestination();
      const recording: RecordingFeed = { ctx, stream: output.stream };
      this.recording = recording;
      void ctx.audioWorklet
        .addModule('/pcm-stream-processor.js')
        .then(() => {
          if (this.recording !== recording) return;
          recording.node = new AudioWorkletNode(ctx, 'pcm-stream-processor', {
            numberOfInputs: 0,
            outputChannelCount: [1],
          });
          recording.node.connect(output);
        })
        .catch(() => undefined);
    }
    return this.recording.stream;
  }

  private handle(event: AppAudioEvent): void {
    if (event.type === 'open') this.onOpenChange(event.count > 0);
    else if (event.type === 'mic') this.onMicApps(event.apps);
    else if (event.type === 'end') this.onEnd();
    else this.read(event.bytes);
  }

  /** Tách từng gói [nguồn][số mẫu][mẫu...]; phần chưa đủ một gói để dành cho lần sau. */
  private read(incoming: Uint8Array): void {
    const bytes = new Uint8Array(this.rest.length + incoming.length);
    bytes.set(this.rest);
    bytes.set(incoming, this.rest.length);
    const view = new DataView(bytes.buffer);
    const now = performance.now();
    this.lastPacketAt = now;

    const size = 4 + FRAME_SAMPLES * 2;
    let at = 0;
    for (; at + size <= bytes.length; at += size) {
      const id = view.getUint16(at, true);
      const source = this.sources.get(id) ?? { frames: [], at: now };
      source.frames.push(new Int16Array(bytes.buffer.slice(at + 4, at + size)));
      source.at = now;
      this.sources.set(id, source);
    }
    this.rest = bytes.slice(at);
    this.mix(now);
  }

  private mix(now: number): void {
    for (;;) {
      for (const [id, source] of this.sources) {
        if (source.frames.length === 0 && now - source.at > SOURCE_ACTIVE_MS) this.sources.delete(id);
      }
      const sources = [...this.sources.values()];
      const waiting = Math.max(0, ...sources.map((s) => s.frames.length));
      // Đợi đủ mọi nguồn để ghép đúng lúc, nhưng không đợi mãi một nguồn bị khựng
      if (waiting === 0 || (waiting < MAX_WAIT_FRAMES && sources.some((s) => s.frames.length === 0))) return;

      const frames = sources.flatMap((s) => s.frames.shift() ?? []);
      for (let i = 0; i < FRAME_SAMPLES; i++) {
        const sum = frames.reduce((total, frame) => total + frame[i], 0);
        this.chunk[this.filled + i] = Math.max(-32768, Math.min(32767, sum));
      }
      this.filled += FRAME_SAMPLES;
      if (this.filled === INPUT_CHUNK_SAMPLES) {
        this.emit(this.chunk);
        this.chunk = createSilence100ms();
        this.filled = 0;
      }
    }
  }

  private emit(chunk: Int16Array): void {
    this.recording?.node?.port.postMessage(chunk);
    this.onChunk(chunk, computeRmsLevel(chunk), false);
  }
}
