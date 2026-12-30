import { closeContext, resumeContext } from './audioContext';
import { hasSound, OUTPUT_SAMPLE_RATE } from './pcmUtils';

interface AudioContextWithSink extends AudioContext {
  setSinkId?: (sinkId: string) => Promise<void>;
  sinkId?: string;
}

interface HTMLAudioElementWithSink extends Omit<HTMLAudioElement, 'setSinkId'> {
  setSinkId?: (sinkId: string) => Promise<void>;
}

export interface SinkApplyResult {
  applied: boolean;
  note?: string;
}

/**
 * Bộ phát PCM 16-bit, 24 kHz, mono nối tiếp không chồng tiếng.
 * Hỗ trợ chọn thiết bị phát qua setSinkId (ưu tiên AudioContext.setSinkId,
 * dự phòng HTMLAudioElement.setSinkId). Không mở được thiết bị đã chọn thì báo lỗi,
 * KHÔNG tự chuyển sang loa khác: khách sẽ không nghe được mà bạn không biết.
 */
export class AudioOutputPlayer {
  private ctx: AudioContextWithSink | null = null;
  private gainNode: GainNode | null = null;
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private audioEl: HTMLAudioElementWithSink | null = null;
  private usingAudioElementRoute = false;

  private activeSources = new Set<AudioBufferSourceNode>();
  private audibleSources = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private sinkId = '';
  private isPlaying = false;
  private idleTimer: number | null = null;
  private onPlaybackStateChange: (playing: boolean) => void;

  constructor(onPlaybackStateChange: (playing: boolean) => void) {
    this.onPlaybackStateChange = onPlaybackStateChange;
  }

  public static isSinkSelectionSupported(): boolean {
    if (typeof window === 'undefined') return false;
    const ctxProto = AudioContext?.prototype as AudioContextWithSink | undefined;
    const audioProto = HTMLAudioElement?.prototype as HTMLAudioElementWithSink | undefined;
    return (
      typeof ctxProto?.setSinkId === 'function' ||
      typeof audioProto?.setSinkId === 'function'
    );
  }

  private async ensureContext(): Promise<AudioContextWithSink> {
    if (this.ctx && this.ctx.state !== 'closed') {
      const { ctx } = this;
      await this.resumeOrDrop(ctx);
      return ctx;
    }

    let ctx: AudioContextWithSink;
    try {
      ctx = new AudioContext({
        sampleRate: OUTPUT_SAMPLE_RATE,
        latencyHint: 'interactive',
      }) as AudioContextWithSink;
    } catch {
      ctx = new AudioContext({ latencyHint: 'interactive' }) as AudioContextWithSink;
    }

    const gainNode = ctx.createGain();
    gainNode.gain.value = 1;

    this.ctx = ctx;
    this.gainNode = gainNode;
    this.usingAudioElementRoute = false;

    if (typeof ctx.setSinkId === 'function') {
      gainNode.connect(ctx.destination);
      if (this.sinkId) {
        try {
          await ctx.setSinkId(this.sinkId);
        } catch {
          // Rơi về loa mặc định nếu thiết bị không dùng được
        }
      }
    } else {
      const audioProto = HTMLAudioElement.prototype as HTMLAudioElementWithSink;
      if (typeof audioProto.setSinkId === 'function' && this.sinkId) {
        this.attachAudioElementRoute(ctx, gainNode);
        if (this.audioEl && this.audioEl.setSinkId) {
          try {
            await this.audioEl.setSinkId(this.sinkId);
          } catch {
            this.detachAudioElementRoute();
            gainNode.connect(ctx.destination);
          }
        }
      } else {
        gainNode.connect(ctx.destination);
      }
    }

    await this.resumeOrDrop(ctx);
    return ctx;
  }

  /** Bộ âm thanh bị treo thì bỏ đi, để lần sau tạo bộ mới. */
  private async resumeOrDrop(ctx: AudioContextWithSink): Promise<void> {
    try {
      await resumeContext(ctx);
    } catch (err) {
      if (this.ctx === ctx) {
        this.detachAudioElementRoute();
        this.ctx = null;
        this.gainNode = null;
      }
      void closeContext(ctx);
      throw err;
    }
  }

  private attachAudioElementRoute(ctx: AudioContextWithSink, gainNode: GainNode) {
    if (this.usingAudioElementRoute) return;
    const dest = ctx.createMediaStreamDestination();
    gainNode.disconnect();
    gainNode.connect(dest);

    const audio = new Audio() as HTMLAudioElementWithSink;
    audio.autoplay = true;
    audio.srcObject = dest.stream;
    void audio.play().catch(() => {
      // Sẽ phát lại khi có tương tác người dùng
    });

    this.streamDest = dest;
    this.audioEl = audio;
    this.usingAudioElementRoute = true;
  }

  private detachAudioElementRoute() {
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.srcObject = null;
      this.audioEl = null;
    }
    if (this.streamDest) {
      try {
        this.streamDest.disconnect();
      } catch {
        // Bỏ qua
      }
      this.streamDest = null;
    }
    this.usingAudioElementRoute = false;
  }

  public async setSinkId(deviceId: string): Promise<SinkApplyResult> {
    this.sinkId = deviceId === 'default' ? '' : deviceId;

    if (!AudioOutputPlayer.isSinkSelectionSupported()) {
      return this.sinkId
        ? { applied: false, note: 'Trình duyệt này không cho chọn thiết bị phát. Hãy dùng Chrome hoặc Edge.' }
        : { applied: true };
    }
    if (!this.ctx || this.ctx.state === 'closed') return { applied: true };

    try {
      if (typeof this.ctx.setSinkId === 'function') {
        await this.ctx.setSinkId(this.sinkId);
      } else if (this.gainNode) {
        this.attachAudioElementRoute(this.ctx, this.gainNode);
        await this.audioEl?.setSinkId?.(this.sinkId);
      }
      return { applied: true };
    } catch {
      this.stopImmediately();
      return { applied: false, note: 'Không mở được thiết bị phát đã chọn. Hãy chọn lại thiết bị khác.' };
    }
  }

  public async prepare(): Promise<void> {
    try {
      await this.ensureContext();
    } catch {
      await this.ensureContext(); // thử lại một lần với bộ âm thanh mới
    }
  }

  public async enqueuePcm24k(pcm: Int16Array): Promise<void> {
    if (pcm.length === 0) return;
    const ctx = await this.ensureContext();
    if (!this.gainNode) return;

    // Đảm bảo gain đang mở khi có âm thanh tiếng Anh mới
    if (this.gainNode.gain.value < 0.99) {
      this.gainNode.gain.setValueAtTime(1, ctx.currentTime);
    }

    const float32 = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) {
      float32[i] = pcm[i] / 32768;
    }

    const buffer = ctx.createBuffer(1, float32.length, OUTPUT_SAMPLE_RATE);
    buffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gainNode);

    const now = ctx.currentTime;
    if (this.nextPlayTime < now + 0.01) {
      this.nextPlayTime = now + 0.015;
    }

    const startTime = this.nextPlayTime;
    this.nextPlayTime = startTime + buffer.duration;

    this.activeSources.add(source);
    if (hasSound(pcm)) {
      this.audibleSources.add(source);
      this.setPlaying(true);
    }

    source.onended = () => {
      source.disconnect();
      this.activeSources.delete(source);
      if (this.audibleSources.delete(source) && this.audibleSources.size === 0) {
        this.scheduleIdleCheck();
      }
    };

    try {
      source.start(startTime);
    } catch {
      this.activeSources.delete(source);
      if (this.audibleSources.delete(source) && this.audibleSources.size === 0) {
        this.setPlaying(false);
      }
    }
  }

  private scheduleIdleCheck() {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
    }
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = null;
      if (this.audibleSources.size === 0) {
        this.setPlaying(false);
      }
    }, 140);
  }

  private setPlaying(playing: boolean) {
    if (playing && this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.isPlaying !== playing) {
      this.isPlaying = playing;
      this.onPlaybackStateChange(playing);
    }
  }

  /**
   * Ngắt tiếng ngay lập tức (dùng khi bấm Dừng, mất mạng hoặc gặp lỗi).
   */
  public stopImmediately(): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    if (this.ctx && this.gainNode && this.ctx.state !== 'closed') {
      try {
        this.gainNode.gain.setValueAtTime(0, this.ctx.currentTime);
      } catch {
        // Bỏ qua
      }
    }

    for (const source of this.activeSources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Nguồn có thể đã kết thúc
      }
      try {
        source.disconnect();
      } catch {
        // Bỏ qua
      }
    }
    this.activeSources.clear();
    this.audibleSources.clear();
    this.nextPlayTime = 0;
    this.setPlaying(false);
  }

  public async dispose(): Promise<void> {
    this.stopImmediately();
    this.detachAudioElementRoute();
    await closeContext(this.ctx);
    this.ctx = null;
    this.gainNode = null;
  }
}
