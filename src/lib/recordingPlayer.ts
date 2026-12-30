import { desktop } from './desktop';

/** Phát lại bản ghi cuộc gọi từ một thời điểm. Mỗi lúc chỉ phát một bản. */
export class RecordingPlayer {
  private audio = new Audio();
  private url = '';
  private token = 0;

  constructor(private onEnd: () => void) {
    this.audio.addEventListener('ended', () => this.stop());
  }

  public async play(file: string, seconds: number): Promise<void> {
    this.release();
    const token = ++this.token;
    const bytes = await desktop?.readRecording(file);
    if (!bytes || token !== this.token) return;
    this.url = URL.createObjectURL(new Blob([bytes], { type: 'audio/webm' }));
    const { audio } = this;
    audio.src = this.url;
    await this.once('loadedmetadata');
    if (token !== this.token) return;
    if (!Number.isFinite(audio.duration)) {
      // File ghi dần không có sẵn độ dài: nhảy tới cuối một lần để trình phát dò ra
      audio.currentTime = 1e7;
      await this.once('durationchange');
    }
    if (token !== this.token) return;
    audio.currentTime = Math.min(Math.max(0, seconds), audio.duration);
    await audio.play();
  }

  public stop(): void {
    this.token += 1;
    this.release();
    this.onEnd();
  }

  private once(event: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = new AbortController();
      const options = { once: true, signal: done.signal };
      this.audio.addEventListener(event, () => (done.abort(), resolve()), options);
      this.audio.addEventListener('error', () => (done.abort(), reject(new Error('PLAYBACK'))), options);
    });
  }

  private release(): void {
    this.audio.pause();
    this.audio.removeAttribute('src');
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = '';
  }
}
