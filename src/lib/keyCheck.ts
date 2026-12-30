import { GoogleGenAI, type Session } from '@google/genai';
import { classifyLiveApiError } from './errorMessages';
import { LIVE_TRANSLATE_MODEL, liveConfig, type VoiceName } from './liveTranslateClient';

export interface KeyCheckResult {
  ok: boolean;
  message: string;
}

const TIMEOUT_MS = 15_000;

/** Mở thử một phiên dịch thật rồi đóng ngay. Không gửi âm thanh nên gần như không tốn lượt. */
export async function checkKey(
  apiKey: string,
  voiceName: VoiceName,
  signal: AbortSignal
): Promise<KeyCheckResult> {
  if (!navigator.onLine) return failure(new Error('offline'));

  let timer = 0;
  let connecting: Promise<Session> | null = null;
  try {
    connecting = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' }).live.connect({
      model: LIVE_TRANSLATE_MODEL,
      config: liveConfig(voiceName, 'en'),
      callbacks: { onmessage: () => {} },
    });
    await Promise.race([
      connecting,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS);
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    ]);
    return { ok: true, message: 'Key hoạt động. Đã mở được phiên dịch với Google.' };
  } catch (err) {
    return failure(err);
  } finally {
    window.clearTimeout(timer);
    // Kể cả khi phiên mở xong sau lúc hết giờ hoặc bị hủy
    connecting?.then((session) => session.close()).catch(() => {});
  }
}

function failure(err: unknown): KeyCheckResult {
  const raw = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const bad = (message: string) => ({ ok: false, message });

  if (raw.includes('location')) {
    return bad('Google chưa hỗ trợ vùng mạng bạn đang dùng. Nếu đang bật VPN, hãy tắt rồi thử lại.');
  }
  const kind = classifyLiveApiError(err).kind;
  // SDK luôn viết "Live connection closed..." nên lời từ chối có lý do cũng bị xếp nhầm là lỗi mạng
  const refusal = err instanceof Error ? err.message.match(/\(code (\d+)\): (.+)/s) : null;
  if (kind === 'network' && refusal && refusal[1] !== '1006' && refusal[2] !== 'Abnormal closure.') {
    return bad(`Google có trả lời nhưng không mở được phiên dịch. Lý do Google đưa ra: ${refusal[2]}`);
  }
  switch (kind) {
    case 'invalid-key':
      return bad(
        raw.includes('not valid') || raw.includes('invalid')
          ? 'Google không nhận key này. Sao chép lại toàn bộ key trong Google AI Studio rồi dán lại.'
          : 'Google từ chối key này. Kiểm tra trong Google AI Studio xem key còn bật và được dùng Gemini API không.'
      );
    case 'quota-exceeded':
      return bad('Google nhận key, nhưng đã hết lượt miễn phí. Chờ ít phút rồi thử lại.');
    case 'network':
      return bad('Chưa kết nối được tới Google nên chưa biết key đúng hay sai. Kiểm tra mạng rồi thử lại.');
    default:
      return bad(`Key này không mở được model dịch ${LIVE_TRANSLATE_MODEL}.`);
  }
}
