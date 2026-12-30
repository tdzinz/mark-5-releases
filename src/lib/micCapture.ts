import { AudioStartAborted, closeContext, resumeContext } from './audioContext';
import {
  CHUNK_DURATION_MS,
  INPUT_CHUNK_SAMPLES,
  INPUT_SAMPLE_RATE,
  computeRmsLevel,
  createSilence100ms,
  mixAudioBufferToMono,
  resampleMonoTo16kPcm,
} from './pcmUtils';

export type PcmChunkCallback = (pcm16k: Int16Array, level: number, isSilent: boolean) => void;

export interface CaptureOptions {
  /** Gọi khi nguồn tiếng tự ngắt: rút mic, ngừng chia sẻ tab... Không gọi khi app chủ động dừng. */
  onLost?: () => void;
  /** Tiếng khách là tiếng đã xử lý sẵn: không khử vọng/lọc ồn, không tự đổi sang mic khác. */
  rawDevice?: boolean;
}

/**
 * Thu âm từ micro qua AudioWorkletNode -> xuất gói PCM 16-bit 16 kHz mono mỗi 100 ms.
 * Luôn nối qua GainNode gain=0 để bảo đảm tuyệt đối không bao giờ phát tiếng Việt gốc ra loa.
 */
export class MicCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentSink: GainNode | null = null;
  private muted = false;
  private queue: Promise<void> = Promise.resolve();
  private aborter = new AbortController();

  /** Mở và đóng lần lượt: đóng giữa lúc đang mở dở sẽ làm bộ thu bị treo. */
  private inTurn(action: () => Promise<void>): Promise<void> {
    const result = this.queue.then(action);
    this.queue = result.catch(() => undefined);
    return result;
  }

  public start(
    deviceId: string | undefined,
    onChunk: PcmChunkCallback,
    options: CaptureOptions = {}
  ): Promise<void> {
    const { signal } = this.aborter;
    return this.inTurn(() => this.openDevice(deviceId, onChunk, options, signal));
  }

  private async openDevice(
    deviceId: string | undefined,
    onChunk: PcmChunkCallback,
    { onLost, rawDevice = false }: CaptureOptions,
    signal: AbortSignal
  ): Promise<void> {
    await this.close();
    if (signal.aborted) throw new AudioStartAborted();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Trình duyệt không hỗ trợ thu âm micro (getUserMedia).');
    }

    const audioConstraints: MediaTrackConstraints = {
      channelCount: 1,
      echoCancellation: !rawDevice,
      noiseSuppression: !rawDevice,
      autoGainControl: !rawDevice,
      ...(deviceId && deviceId !== 'default' ? { deviceId: { exact: deviceId } } : {}),
    };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
    } catch (err) {
      // Nếu thiết bị cụ thể không còn tồn tại, thử fallback về micro mặc định
      if (
        !rawDevice &&
        deviceId &&
        deviceId !== 'default' &&
        err instanceof DOMException &&
        (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')
      ) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
      } else {
        throw err;
      }
    }

    await this.attachStream(stream, onChunk, onLost, signal);
  }

  /**
   * Gắn luồng MediaStream có sẵn (ví dụ âm thanh lấy từ tab cuộc họp qua getDisplayMedia).
   * Tự động tắt mọi track hình ảnh nếu có và khóa đầu ra = 0 để không lặp âm thanh gốc.
   */
  public startWithStream(
    stream: MediaStream,
    onChunk: PcmChunkCallback,
    options: CaptureOptions = {}
  ): Promise<void> {
    const { signal } = this.aborter;
    return this.inTurn(() => this.openStream(stream, onChunk, options, signal));
  }

  private async openStream(
    stream: MediaStream,
    onChunk: PcmChunkCallback,
    { onLost }: CaptureOptions,
    signal: AbortSignal
  ): Promise<void> {
    await this.close();
    // Tắt track video nếu getDisplayMedia đi kèm video
    for (const vt of stream.getVideoTracks()) {
      vt.stop();
      stream.removeTrack(vt);
    }
    if (stream.getAudioTracks().length === 0) {
      throw new Error('NO_AUDIO_TRACK');
    }
    await this.attachStream(stream, onChunk, onLost, signal);
  }

  private async attachStream(
    stream: MediaStream,
    onChunk: PcmChunkCallback,
    onLost: (() => void) | undefined,
    signal: AbortSignal
  ): Promise<void> {
    this.stream = stream;
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (this.stream === stream) onLost?.();
      });
    }
    try {
      try {
        await this.connect(stream, onChunk, signal);
      } catch (err) {
        if (signal.aborted) throw err;
        await this.closeGraph(); // thử lại một lần với bộ âm thanh mới
        await this.connect(stream, onChunk, signal);
      }
    } catch (err) {
      await this.close(); // lỗi giữa chừng thì không được để mic mở
      throw err;
    }
  }

  private async connect(
    stream: MediaStream,
    onChunk: PcmChunkCallback,
    signal: AbortSignal
  ): Promise<void> {
    if (signal.aborted) throw new AudioStartAborted();
    // Để trình duyệt tự hạ về 16 kHz: có lọc nhiễu, rõ tiếng hơn tự lấy mẫu trong worklet
    const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: INPUT_SAMPLE_RATE });
    this.ctx = ctx;

    await ctx.audioWorklet.addModule('/pcm-capture-processor.js');

    const source = ctx.createMediaStreamSource(stream);
    const worklet = new AudioWorkletNode(ctx, 'pcm-capture-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      outputChannelCount: [1],
    });

    // Khóa âm lượng đầu ra = 0 để chắc chắn âm thanh gốc KHÔNG BAO GIỜ lọt ra loa
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;

    source.connect(worklet);
    worklet.connect(silentSink);
    silentSink.connect(ctx.destination);

    worklet.port.postMessage({ type: 'setMuted', muted: this.muted });
    worklet.port.onmessage = (event) => {
      const data = event.data;
      if (data && data.type === 'pcm' && data.pcmBuffer instanceof ArrayBuffer) {
        const pcm = new Int16Array(data.pcmBuffer);
        onChunk(pcm, Number(data.level) || 0, Boolean(data.muted));
      }
    };

    this.sourceNode = source;
    this.workletNode = worklet;
    this.silentSink = silentSink;

    await resumeContext(ctx, signal);
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'setMuted', muted });
    }
  }

  /** Luồng đang thu, để ghi âm song song. */
  public getStream(): MediaStream | null {
    return this.stream;
  }

  public isRunning(): boolean {
    return this.ctx !== null && this.ctx.state !== 'closed';
  }

  /** Tắt mic ngay lập tức, kể cả khi đang mở dở, rồi mới dọn phần còn lại. */
  public stop(): Promise<void> {
    this.aborter.abort();
    this.aborter = new AbortController();
    this.stopTracks();
    return this.inTurn(() => this.close());
  }

  private stopTracks(): void {
    const { stream } = this;
    this.stream = null;
    stream?.getTracks().forEach((track) => track.stop());
  }

  private async close(): Promise<void> {
    this.stopTracks();
    await this.closeGraph();
  }

  private async closeGraph(): Promise<void> {
    const { ctx, sourceNode, workletNode, silentSink } = this;
    this.ctx = null;
    this.sourceNode = null;
    this.workletNode = null;
    this.silentSink = null;
    if (workletNode) workletNode.port.onmessage = null;
    workletNode?.disconnect();
    sourceNode?.disconnect();
    silentSink?.disconnect();
    await closeContext(ctx);
  }
}

export interface FileStreamProgress {
  fileName: string;
  currentSec: number;
  totalSec: number;
  trailingSilence: boolean;
}

/**
 * Đọc file ghi âm tiếng Việt, chuyển thành PCM 16-bit 16 kHz mono và gửi gói 100 ms theo thời gian thực.
 * Tuyệt đối không phát file gốc ra loa; chỉ gửi lên Gemini để nhận giọng tiếng Anh đã dịch.
 */
export class AudioFileStreamer {
  private timerId: number | null = null;
  private running = false;

  public async startFile(
    file: File,
    onChunk: PcmChunkCallback,
    onProgress: (progress: FileStreamProgress) => void,
    onDone: () => void
  ): Promise<void> {
    this.stop();

    const arrayBuffer = await file.arrayBuffer();
    const decodeCtx = new AudioContext({ sampleRate: INPUT_SAMPLE_RATE });
    let audioBuffer: AudioBuffer;
    try {
      audioBuffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
    } finally {
      await decodeCtx.close().catch(() => undefined);
    }

    const mono = mixAudioBufferToMono(audioBuffer);
    const pcm16k = resampleMonoTo16kPcm(mono, audioBuffer.sampleRate);
    const totalChunks = Math.ceil(pcm16k.length / INPUT_CHUNK_SAMPLES);
    const trailingSilenceChunks = 30; // 3 giây im lặng sau khi hết file để dịch nốt câu cuối
    const totalSec = pcm16k.length / 16000;

    let chunkIndex = 0;
    const startWallTime = performance.now();
    this.running = true;

    const tick = () => {
      if (!this.running) return;

      if (chunkIndex < totalChunks) {
        const offset = chunkIndex * INPUT_CHUNK_SAMPLES;
        const slice = new Int16Array(INPUT_CHUNK_SAMPLES);
        const available = Math.min(INPUT_CHUNK_SAMPLES, pcm16k.length - offset);
        slice.set(pcm16k.subarray(offset, offset + available), 0);

        const level = computeRmsLevel(slice);
        onChunk(slice, level, false);
        onProgress({
          fileName: file.name,
          currentSec: Math.min(totalSec, ((chunkIndex + 1) * CHUNK_DURATION_MS) / 1000),
          totalSec,
          trailingSilence: false,
        });
      } else if (chunkIndex < totalChunks + trailingSilenceChunks) {
        onChunk(createSilence100ms(), 0, true);
        onProgress({
          fileName: file.name,
          currentSec: totalSec,
          totalSec,
          trailingSilence: true,
        });
      } else {
        this.running = false;
        this.timerId = null;
        onDone();
        return;
      }

      chunkIndex += 1;
      const expectedNext = startWallTime + chunkIndex * CHUNK_DURATION_MS;
      const delay = Math.max(0, expectedNext - performance.now());
      this.timerId = window.setTimeout(tick, delay);
    };

    tick();
  }

  public isRunning(): boolean {
    return this.running;
  }

  public stop(): void {
    this.running = false;
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }
}
