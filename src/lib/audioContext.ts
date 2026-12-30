const RESUME_TIMEOUT_MS = 3000;
const CLOSE_TIMEOUT_MS = 1000;

export class AudioStartAborted extends Error {
  public constructor() {
    super('Đã dừng trong lúc đang mở âm thanh.');
    this.name = 'AbortError';
  }
}

/** Chromium đôi khi không bao giờ trả lời resume(), nên phải giới hạn thời gian chờ. */
export function resumeContext(ctx: AudioContext, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new AudioStartAborted());
  if (ctx.state === 'running') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      () => finish(() => reject(new Error('Bộ âm thanh của máy không phản hồi.'))),
      RESUME_TIMEOUT_MS
    );
    const onAbort = () => finish(() => reject(new AudioStartAborted()));
    const finish = (settle: () => void) => {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    ctx.resume().then(
      () => finish(resolve),
      (err: unknown) => finish(() => reject(err))
    );
  });
}

/** Đóng mà không chờ mãi: close() cũng có thể treo khi resume() đang treo. */
export async function closeContext(ctx: AudioContext | null): Promise<void> {
  if (!ctx || ctx.state === 'closed') return;
  await Promise.race([
    ctx.close().catch(() => undefined),
    new Promise<void>((resolve) => window.setTimeout(resolve, CLOSE_TIMEOUT_MS)),
  ]);
}
