import {
  GoogleGenAI,
  type LiveConnectConfig,
  type LiveServerMessage,
  Modality,
  type Session,
} from '@google/genai';
import { logConnection } from './connectionLog';
import {
  type AppErrorInfo,
  classifyLiveApiError,
  createMissingKeyError,
  createReconnectExhaustedError,
} from './errorMessages';
import { base64ToInt16, hasSound, int16ToBase64 } from './pcmUtils';

export const LIVE_TRANSLATE_MODEL = 'gemini-4-live-translate';

export const VOICE_OPTIONS = [
  'Kore',
  'Aoede',
  'Leda',
  'Zephyr',
  'Puck',
  'Charon',
  'Orus',
  'Fenrir',
] as const;

/** Không chỉ định giọng thì Gemini nói bằng giọng bắt chước chính người đang nói. */
export const OWN_VOICE = 'own';

export type VoiceName = (typeof VOICE_OPTIONS)[number] | typeof OWN_VOICE;
export type TargetLanguageCode = 'en' | 'vi';

export type ConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'rotating';

export interface LiveSessionStatus {
  phase: ConnectionPhase;
  reconnectAttempt: number;
  maxReconnectAttempts: number;
  notice?: string;
}

export interface SubtitleUpdateEvent {
  type: 'input' | 'interim-input' | 'output' | 'turn-complete';
  text?: string;
  finished?: boolean;
}

export interface LiveTranslateCallbacks {
  onAudio24k: (pcm: Int16Array) => void;
  onMustSilence: () => void;
  onStatusChange: (status: LiveSessionStatus) => void;
  onSubtitle: (event: SubtitleUpdateEvent) => void;
  onLatencyMeasured: (latencyMs: number) => void;
  onError: (error: AppErrorInfo | null) => void;
}

const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_BACKOFF_MS = [1000, 2000, 3000, 5000, 7000];
const SPEECH_RMS_THRESHOLD = 0.035;
const SENTENCE_GAP_MS = 1200; // nghỉ lâu hơn mức này thì tính là câu mới
const UNANSWERED_SPEECH_MS = 8000; // tiếng động không được dịch thì bỏ, không tính vào câu sau
const STABLE_SESSION_MS = 10_000; // kết nối sống ngắn hơn mức này thì vẫn tính là nối hỏng
const STUCK_LOUD_CHUNKS = 120; // 12 giây có tiếng mà máy dịch không ra chữ nào thì mở kết nối mới
const STUCK_RETRY_MS = 30_000; // sau đó thưa dần, vì có thể chỉ là tiếng ồn
const STUCK_RETRY_MAX_MS = 240_000;
const LOG_EVERY_CHUNKS = 100; // 10 giây

/** Google chỉ nhận chỉ dẫn lúc mở phiên, và chỉ dẫn phải khớp với ngôn ngữ đích. */
function instructionFor(target: TargetLanguageCode, names: string[], context: string): string {
  const setting =
    target === 'en'
      ? 'You are interpreting a live business call into English. The speaker is the author of the background notes below, talking to a client.'
      : 'You are interpreting a live business call into Vietnamese. The speaker is a client, talking to the author of the background notes below.';
  return [
    context
      ? `${setting} Use the notes only to choose the right meaning of ambiguous words, the right names and the right forms of address; never add them to the translation. Background notes: ${context}`
      : names.length > 0 && 'This is a business call.',
    names.length > 0 &&
      `Glossary of names and terms that may come up; when you hear one of them, write and say it exactly like this: ${names.join('; ')}.`,
  ]
    .filter(Boolean)
    .join(context ? '\n' : ' ');
}

/** Dùng chung cho cuộc gọi và nút Kiểm tra key, để kiểm tra đúng thứ sẽ chạy. */
export function liveConfig(
  voiceName: VoiceName,
  targetLanguageCode: TargetLanguageCode,
  names: string[] = [],
  context = ''
): LiveConnectConfig {
  const systemInstruction = instructionFor(targetLanguageCode, names, context);
  return {
    responseModalities: [Modality.AUDIO],
    translationConfig: { targetLanguageCode, echoTargetLanguage: false },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    ...(voiceName !== OWN_VOICE && {
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
    }),
    ...(systemInstruction && { systemInstruction }),
  };
}

export class LiveTranslateClient {
  private callbacks: LiveTranslateCallbacks;
  private apiKey = '';
  private voiceName: VoiceName = 'Kore';
  private targetLanguageCode: TargetLanguageCode = 'en';
  private names: string[] = [];
  private context = '';

  private session: Session | null = null;
  private sessionReady = false;
  private intentionalCloseSessions = new WeakSet<Session>();

  private active = false;
  /** Tăng mỗi lần bắt đầu hoặc dừng, để kết nối mở dở của lần trước tự hủy. */
  private generation = 0;
  private rotating = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private lastErrorMessage = '';

  // Độ trễ = từ lúc bắt đầu nói một câu đến lúc có tiếng dịch đầu tiên của câu đó
  private speechStartAt: number | null = null;
  private lastSpeechAt = 0;
  private latencyMeasured = false;

  private openedAt = 0;
  private loudUnanswered = 0;
  private stuckRetryMs = STUCK_RETRY_MS;
  private nextStuckRetryAt = 0;
  private counts = { sent: 0, loud: 0, messages: 0, heard: 0, translated: 0, voiced: 0 };

  private boundOnline = () => this.handleNetworkOnline();
  private boundOffline = () => this.handleNetworkOffline();

  constructor(callbacks: LiveTranslateCallbacks) {
    this.callbacks = callbacks;
  }

  public isActive(): boolean {
    return this.active;
  }

  public async start(
    apiKey: string,
    voiceName: VoiceName,
    targetLanguageCode: TargetLanguageCode = 'en',
    names: string[] = [],
    context = ''
  ): Promise<boolean> {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      this.callbacks.onMustSilence();
      this.callbacks.onError(createMissingKeyError());
      return false;
    }

    this.stop();
    const { generation } = this;

    this.apiKey = trimmedKey;
    this.voiceName = voiceName;
    this.targetLanguageCode = targetLanguageCode;
    this.names = names;
    this.context = context;
    this.active = true;
    this.rotating = false;
    this.reconnectAttempts = 0;
    this.lastErrorMessage = '';
    this.openedAt = 0;
    this.stuckRetryMs = STUCK_RETRY_MS;
    this.nextStuckRetryAt = 0;
    this.resetLatencyTrackers();
    this.resetCounts();
    this.log('bat dau');

    window.addEventListener('online', this.boundOnline);
    window.addEventListener('offline', this.boundOffline);

    if (!navigator.onLine) {
      this.callbacks.onMustSilence();
      this.scheduleReconnect(
        classifyLiveApiError(new Error('offline'))
      );
      return true;
    }

    this.callbacks.onError(null);
    this.emitStatus('connecting', 'Đang kết nối tới Gemini Live...');

    try {
      await this.openSession(false);
      return generation === this.generation;
    } catch (err) {
      if (generation !== this.generation) return false;
      const info = classifyLiveApiError(err);
      this.log(`khong mo duoc: ${String(err)}`);
      this.callbacks.onMustSilence();
      if (info.retryable && this.active) {
        this.scheduleReconnect(info);
        return true;
      }
      this.stopInternal(false);
      this.callbacks.onError(info);
      return false;
    }
  }

  public async switchVoice(newVoice: VoiceName): Promise<void> {
    this.voiceName = newVoice;
    if (!this.active) return;
    if (this.rotating) return;
    await this.rotateSession('Đang áp dụng giọng mới...');
  }

  /**
   * Gửi gói PCM 16-bit, 16 kHz, mono 100 ms liên tục (kể cả khi im lặng).
   */
  public sendPcm100ms(pcm16k: Int16Array, level: number, isSilent: boolean): void {
    if (!this.active || !this.session || !this.sessionReady) return;

    const now = performance.now();
    if (!isSilent && level >= SPEECH_RMS_THRESHOLD) {
      const gap = now - this.lastSpeechAt;
      const newSentence = this.latencyMeasured ? gap > SENTENCE_GAP_MS : gap > UNANSWERED_SPEECH_MS;
      if (this.speechStartAt === null || newSentence) {
        this.speechStartAt = now;
        this.latencyMeasured = false;
      }
      this.lastSpeechAt = now;
      this.counts.loud += 1;
      this.loudUnanswered += 1;
    }
    this.counts.sent += 1;
    if (this.counts.sent >= LOG_EVERY_CHUNKS) this.logCounts();
    this.reopenIfStuck(now);

    try {
      this.session.sendRealtimeInput({
        audio: {
          data: int16ToBase64(pcm16k),
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch (err) {
      // Nếu WebSocket vừa rớt khi đang gửi, cắt tiếng và kích hoạt nối lại
      const failedSession = this.session;
      this.sessionReady = false;
      if (failedSession && !this.intentionalCloseSessions.has(failedSession)) {
        this.handleUnexpectedDisconnect(err);
      }
    }
  }

  public stop(): void {
    this.stopInternal(true);
  }

  private log(text: string): void {
    logConnection(this.targetLanguageCode === 'en' ? 'toi' : 'khach', text);
  }

  private logCounts(): void {
    const { sent, loud, messages, heard, translated, voiced } = this.counts;
    this.log(
      `gui ${sent} goi, co tieng ${loud} | nhan ${messages} tin: nghe ra ${heard}, dich ${translated}, co giong ${voiced}`
    );
    this.resetCounts();
  }

  private resetCounts(): void {
    this.counts = { sent: 0, loud: 0, messages: 0, heard: 0, translated: 0, voiced: 0 };
  }

  /** Có tiếng nói lâu mà máy dịch không ra chữ nào: kết nối có thể đã treo, mở kết nối mới. */
  private reopenIfStuck(now: number): void {
    if (this.loudUnanswered < STUCK_LOUD_CHUNKS || now < this.nextStuckRetryAt || this.rotating) return;
    this.loudUnanswered = 0;
    this.nextStuckRetryAt = now + this.stuckRetryMs;
    this.stuckRetryMs = Math.min(this.stuckRetryMs * 2, STUCK_RETRY_MAX_MS);
    this.log('co tieng nhung khong ra chu, mo ket noi moi');
    void this.rotateSession('Máy dịch không phản hồi — đang mở kết nối mới...');
  }

  private stopInternal(clearError: boolean): void {
    if (this.active) {
      if (this.counts.sent > 0) this.logCounts();
      this.log('dung');
    }
    this.generation += 1;
    this.active = false;
    this.rotating = false;
    this.sessionReady = false;
    this.reconnectAttempts = 0;

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    window.removeEventListener('online', this.boundOnline);
    window.removeEventListener('offline', this.boundOffline);

    if (this.session) {
      this.closeSessionQuietly(this.session);
      this.session = null;
    }

    this.resetLatencyTrackers();
    this.callbacks.onMustSilence();
    if (clearError) {
      this.callbacks.onError(null);
    }
    this.emitStatus('idle');
  }

  private resetLatencyTrackers(): void {
    this.speechStartAt = null;
    this.lastSpeechAt = 0;
    this.latencyMeasured = false;
  }

  private closeSessionQuietly(session: Session): void {
    this.intentionalCloseSessions.add(session);
    try {
      session.close();
    } catch {
      // Bỏ qua lỗi khi đóng socket
    }
  }

  private emitStatus(phase: ConnectionPhase, notice?: string): void {
    this.callbacks.onStatusChange({
      phase,
      reconnectAttempt: this.reconnectAttempts,
      maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS,
      notice,
    });
  }

  private async openSession(isRotation: boolean): Promise<Session> {
    const ai = new GoogleGenAI({
      apiKey: this.apiKey,
      apiVersion: 'v1beta',
    });

    const { generation } = this;
    let sessionRef: Session | null = null;
    let connectSettled = false;

    const session = await ai.live.connect({
      model: LIVE_TRANSLATE_MODEL,
      config: liveConfig(this.voiceName, this.targetLanguageCode, this.names, this.context),
      callbacks: {
        onopen: () => {
          // WebSocket đã mở; SDK tự chờ setupComplete trước khi resolve connect()
        },
        onmessage: (message: LiveServerMessage) => {
          if (sessionRef && this.intentionalCloseSessions.has(sessionRef)) {
            return;
          }
          // Chấp nhận thông điệp sau khi phiên đã gắn làm phiên hoạt động
          if (!connectSettled) {
            return;
          }
          if (sessionRef && sessionRef === this.session) {
            this.handleServerMessage(sessionRef, message);
          }
        },
        onerror: (event: ErrorEvent) => {
          const errMsg = event?.message || 'WebSocket connection error';
          this.lastErrorMessage = errMsg;
          this.log(`loi: ${errMsg}`);
          if (!connectSettled) {
            // SDK sẽ tự reject promise connect()
            return;
          }
          if (sessionRef && !this.intentionalCloseSessions.has(sessionRef) && sessionRef === this.session) {
            this.handleUnexpectedDisconnect(new Error(errMsg));
          }
        },
        onclose: (event: CloseEvent) => {
          const reason = [
            event?.code ? `code=${event.code}` : '',
            event?.reason || '',
            this.lastErrorMessage,
          ]
            .filter(Boolean)
            .join(' ');
          if (!sessionRef || !this.intentionalCloseSessions.has(sessionRef)) {
            this.log(`Google dong ket noi: ${reason || 'khong ro ly do'}`);
          }

          if (!connectSettled) {
            // SDK sẽ tự reject promise connect() kèm lý do đóng
            return;
          }

          if (sessionRef && this.intentionalCloseSessions.has(sessionRef)) {
            return;
          }

          if (this.active && sessionRef === this.session) {
            this.handleUnexpectedDisconnect(null, reason);
          }
        },
      },
    });

    sessionRef = session;
    connectSettled = true;

    // Người dùng đã bấm Dừng, hoặc dừng rồi bắt đầu lại, trong lúc đang bắt tay kết nối
    if (generation !== this.generation) {
      this.closeSessionQuietly(session);
      return session;
    }

    if (isRotation) {
      const oldSession = this.session;
      this.session = session;
      this.sessionReady = true;
      if (oldSession && oldSession !== session) {
        this.closeSessionQuietly(oldSession);
      }
    } else {
      this.session = session;
      this.sessionReady = true;
    }

    this.openedAt = performance.now();
    this.loudUnanswered = 0;
    this.lastErrorMessage = '';
    this.log(isRotation ? 'da doi sang ket noi moi' : 'da ket noi');
    this.callbacks.onError(null);
    this.emitStatus('connected');

    return session;
  }

  private handleServerMessage(sourceSession: Session, message: LiveServerMessage): void {
    if (!this.active || sourceSession !== this.session) return;
    this.counts.messages += 1;

    if (message.setupComplete) {
      this.sessionReady = true;
      this.callbacks.onError(null);
      this.emitStatus('connected');
    }

    // Nhận goAway -> chủ động mở phiên mới liền mạch trước khi phiên cũ bị ngắt
    if (message.goAway) {
      const timeLeft = message.goAway.timeLeft ? ` (${message.goAway.timeLeft})` : '';
      this.log(`Google bao sap het phien${timeLeft}`);
      void this.rotateSession(`Phiên sắp hết hạn${timeLeft} — đang mở phiên mới...`);
    }

    const content = message.serverContent;
    if (!content) return;

    if (content.interrupted) {
      this.callbacks.onMustSilence();
      this.resetLatencyTrackers();
    }

    if (content.interimInputTranscription?.text) {
      this.callbacks.onSubtitle({
        type: 'interim-input',
        text: content.interimInputTranscription.text,
        finished: content.interimInputTranscription.finished,
      });
    }

    if (content.inputTranscription?.text || content.outputTranscription?.text) {
      this.loudUnanswered = 0;
      this.stuckRetryMs = STUCK_RETRY_MS;
      if (content.inputTranscription?.text) this.counts.heard += 1;
      if (content.outputTranscription?.text) this.counts.translated += 1;
    }

    if (content.inputTranscription?.text) {
      this.callbacks.onSubtitle({
        type: 'input',
        text: content.inputTranscription.text,
        finished: content.inputTranscription.finished,
      });
    }

    if (content.outputTranscription?.text) {
      this.callbacks.onSubtitle({
        type: 'output',
        text: content.outputTranscription.text,
        finished: content.outputTranscription.finished,
      });
    }

    const parts = content.modelTurn?.parts;
    if (Array.isArray(parts)) {
      for (const part of parts) {
        const inline = part.inlineData;
        if (!inline?.data) continue;
        const mime = (inline.mimeType || '').toLowerCase();
        if (!mime || mime.startsWith('audio/pcm')) {
          const pcm24k = base64ToInt16(inline.data);
          if (pcm24k.length > 0) {
            if (hasSound(pcm24k)) {
              this.counts.voiced += 1;
              this.recordLatency();
            }
            this.callbacks.onAudio24k(pcm24k);
          }
        }
      }
    }

    if (content.turnComplete || content.generationComplete) {
      this.callbacks.onSubtitle({ type: 'turn-complete' });
    }
  }

  private recordLatency(): void {
    if (this.speechStartAt === null || this.latencyMeasured) return;
    this.latencyMeasured = true;
    this.callbacks.onLatencyMeasured(Math.round(performance.now() - this.speechStartAt));
  }

  private async rotateSession(notice: string): Promise<void> {
    if (!this.active || this.rotating) return;
    const { generation } = this;
    this.rotating = true;
    this.emitStatus('rotating', notice);

    try {
      await this.openSession(true);
    } catch (err) {
      if (generation !== this.generation) return;
      const info = classifyLiveApiError(err);
      this.log(`khong doi duoc ket noi: ${String(err)}`);
      this.callbacks.onMustSilence();
      if (info.retryable && this.active) {
        this.scheduleReconnect(info);
      } else {
        this.stopInternal(false);
        this.callbacks.onError(info);
      }
    } finally {
      if (generation === this.generation) this.rotating = false;
    }
  }

  private handleNetworkOffline(): void {
    if (!this.active) return;
    this.callbacks.onMustSilence();
    if (this.session) {
      this.closeSessionQuietly(this.session);
      this.session = null;
    }
    this.sessionReady = false;
    this.scheduleReconnect(classifyLiveApiError(new Error('offline')));
  }

  private handleNetworkOnline(): void {
    if (!this.active) return;
    if (this.reconnectTimer !== null && !this.session) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      void this.attemptReconnectNow();
    }
  }

  private handleUnexpectedDisconnect(err: unknown, closeReason?: string): void {
    if (!this.active) return;

    this.sessionReady = false;
    if (this.session) {
      this.closeSessionQuietly(this.session);
      this.session = null;
    }

    // Bắt buộc: lỗi hoặc mất mạng thì phát im lặng ngay
    this.callbacks.onMustSilence();

    const info = classifyLiveApiError(err, closeReason);
    if (!info.retryable) {
      this.stopInternal(false);
      this.callbacks.onError(info);
      return;
    }

    this.scheduleReconnect(info);
  }

  private scheduleReconnect(triggerError: AppErrorInfo): void {
    if (!this.active) return;
    if (this.reconnectTimer !== null) return;

    // Nối được rồi rớt ngay thì vẫn cộng dồn, nếu không sẽ nối lại mãi mà không báo
    if (this.openedAt > 0 && performance.now() - this.openedAt > STABLE_SESSION_MS) {
      this.reconnectAttempts = 0;
    }
    this.openedAt = 0;

    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.stopInternal(false);
      this.callbacks.onError(createReconnectExhaustedError());
      return;
    }

    this.reconnectAttempts += 1;
    const delayMs =
      RECONNECT_BACKOFF_MS[Math.min(this.reconnectAttempts - 1, RECONNECT_BACKOFF_MS.length - 1)];

    this.callbacks.onError({
      ...triggerError,
      title: `Mất kết nối — đang tự nối lại (lần ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`,
    });
    this.emitStatus(
      'reconnecting',
      `Đang tự nối lại lần ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}...`
    );

    this.log(`noi lai lan ${this.reconnectAttempts} sau ${delayMs} ms`);

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptReconnectNow();
    }, delayMs);
  }

  private async attemptReconnectNow(): Promise<void> {
    if (!this.active) return;

    if (!navigator.onLine) {
      this.scheduleReconnect(classifyLiveApiError(new Error('offline')));
      return;
    }

    const { generation } = this;
    try {
      await this.openSession(false);
    } catch (err) {
      if (generation !== this.generation) return;
      const info = classifyLiveApiError(err);
      this.log(`khong noi lai duoc: ${String(err)}`);
      this.callbacks.onMustSilence();
      if (!info.retryable) {
        this.stopInternal(false);
        this.callbacks.onError(info);
        return;
      }
      this.scheduleReconnect(info);
    }
  }
}
