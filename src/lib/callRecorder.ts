import type { SpeakerRole } from './conversation';
import { desktop } from './desktop';

const MIME_TYPE = 'audio/webm;codecs=opus';
const BITS_PER_SECOND = 24000; // khoảng 11 MB mỗi giờ, đủ rõ cho lời nói
const FLUSH_MS = 5000;

/** Ghi một phía của cuộc gọi ra file, cứ 5 giây ghi xuống đĩa một lần để không mất khi máy tắt đột ngột. */
export class CallRecorder {
  private ctx: AudioContext | null = null;
  private gate: GainNode | null = null;
  private recorder: MediaRecorder | null = null;
  private muted = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private role: SpeakerRole,
    private onError: () => void
  ) {}

  /** Trả về tên file và thời điểm bắt đầu để dò lại từng câu. */
  public async start(
    stream: MediaStream,
    callId: string
  ): Promise<{ role: SpeakerRole; file: string; startedAt: number }> {
    await this.stop();
    const ctx = new AudioContext();
    const gate = ctx.createGain();
    gate.gain.value = this.muted ? 0 : 1;
    const output = ctx.createMediaStreamDestination();
    output.channelCount = 1;
    ctx.createMediaStreamSource(stream).connect(gate).connect(output);

    const now = new Date();
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
      .map((n) => String(n).padStart(2, '0'))
      .join('');
    const file = `${callId}_${time}_${this.role === 'me' ? 'toi' : 'khach'}.webm`;

    const recorder = new MediaRecorder(output.stream, {
      mimeType: MIME_TYPE,
      audioBitsPerSecond: BITS_PER_SECOND,
    });
    recorder.ondataavailable = ({ data }) => {
      if (data.size === 0) return;
      this.writing = this.writing
        .then(async () => desktop?.appendRecording(file, new Uint8Array(await data.arrayBuffer())))
        .catch(() => this.onError());
    };
    this.ctx = ctx;
    this.gate = gate;
    this.recorder = recorder;
    recorder.start(FLUSH_MS);
    return { role: this.role, file, startedAt: now.getTime() };
  }

  /** Tắt mic thì bản ghi cũng im lặng, không lưu lời nói riêng. */
  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.gate) this.gate.gain.value = muted ? 0 : 1;
  }

  public async stop(): Promise<void> {
    const { recorder, ctx } = this;
    this.recorder = null;
    this.gate = null;
    this.ctx = null;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        recorder.addEventListener('stop', () => resolve(), { once: true });
        recorder.stop();
      });
    }
    await ctx?.close().catch(() => undefined);
    await this.writing;
  }
}
