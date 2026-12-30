import {
  Eye,
  EyeSlash,
  FileAudio,
  Microphone,
  MicrophoneSlash,
  Play,
  Stop,
} from '@phosphor-icons/react';
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DialogueView } from './components/DialogueView';
import { ExportMenu } from './components/ExportMenu';
import { HistoryPanel } from './components/HistoryPanel';
import { type AiTask, NotesPanel } from './components/NotesPanel';
import { SourcePicker } from './components/SourcePicker';
import { StudioSelect } from './components/StudioSelect';
import { SwitchRow } from './components/SwitchRow';
import { UpdateNotice, VersionRow } from './components/UpdateNotice';
import {
  appSourceId,
  ClientCapture,
  exeOf,
  isAppSource,
  isBrowser,
  listAudioApps,
} from './lib/appAudio';
import { AudioOutputPlayer, type SinkApplyResult } from './lib/audioOutputPlayer';
import { CallAiError, recordingFor, separatePeople, writeNotes } from './lib/callAi';
import { CallRecorder } from './lib/callRecorder';
import { logConnection } from './lib/connectionLog';
import {
  applySubtitle,
  type Conversation,
  type DialogueTurn,
  finalizeAll,
  finalizeUnanswered,
  isStale,
  loadConversation,
  newConversation,
  type SpeakerRole,
  storeConversation,
} from './lib/conversation';
import { type AudioApp, type BadgeState, desktop } from './lib/desktop';
import {
  SOURCE_NOTES,
  appNote,
  callsElsewhere,
  clientSpeakerOptionsWithNotes,
  headphoneOptionsWithNotes,
  micOptionsWithNotes,
  recommendedFirst,
} from './lib/deviceNotes';
import {
  type AudioDeviceOption,
  isVirtualDevice,
  loadSavedDevices,
  pickDevice,
  realMics,
  saveDevices,
} from './lib/devices';
import {
  type AppErrorInfo,
  classifyMicrophoneError,
  createMissingKeyError,
} from './lib/errorMessages';
import { type KeyCheckResult, checkKey } from './lib/keyCheck';
import { type ExportFormat, exportCall, toText, withFixedWords } from './lib/exporters';
import {
  LiveTranslateClient,
  type LiveSessionStatus,
  OWN_VOICE,
  type SubtitleUpdateEvent,
  VOICE_OPTIONS,
  type VoiceName,
} from './lib/liveTranslateClient';
import { AudioFileStreamer, type FileStreamProgress, MicCapture } from './lib/micCapture';
import { CHUNK_DURATION_MS, createSilence100ms } from './lib/pcmUtils';
import { useAppUpdate } from './lib/useAppUpdate';
import { loadPrefs, parseWords, PEEK_KEYS, type Prefs, savePrefs, TALK_KEYS } from './lib/prefs';
import { RecordingPlayer } from './lib/recordingPlayer';

type ErrorScope = 'app' | 'me' | 'client' | 'ai';
type Tab = 'talk' | 'notes' | 'history';

const TABS: { value: Tab; label: string }[] = [
  { value: 'talk', label: 'Hội thoại' },
  { value: 'notes', label: 'Ghi chú' },
  ...(desktop ? [{ value: 'history' as const, label: 'Lịch sử' }] : []),
];

/** Ít câu hơn mức này thì chưa đủ nội dung để tự viết ghi chú. */
const MIN_TURNS_FOR_NOTES = 4;
const LIVE_NOTES_EVERY_MS = 120_000;
const LIVE_NOTES_RETRY_MS = 600_000;
const CLIENT_STREAM_TIMEOUT_MS = 5000;
const TALK_KEY_TAIL_MS = 300; // thả phím hơi sớm vẫn không mất âm cuối

const CLIENT_SOURCE_OFF = '__off__';
/** Trình duyệt: tiếng của tab họp. App Windows: mọi tiếng đang phát ra loa mặc định. */
const CLIENT_SOURCE_STREAM = '__stream__';

const SAMPLE_DIALOGUE: DialogueTurn[] = (
[
  {
    id: 'sample-1',
    speaker: 'me',
    sourceText: 'Chào buổi sáng anh David, cảm ơn anh đã sắp xếp thời gian họp hôm nay.',
    sourceInterim: '',
    translatedText: 'Good morning David, thank you for making time for today’s call.',
    finalized: true,
  },
  {
    id: 'sample-2',
    speaker: 'client',
    sourceText: 'Thanks for having me. Could you walk me through the updated delivery timeline?',
    sourceInterim: '',
    translatedText: 'Cảm ơn bạn. Bạn có thể nói qua về tiến độ bàn giao mới cập nhật không?',
    finalized: true,
  },
  {
    id: 'sample-3',
    speaker: 'me',
    sourceText: 'Bản thử nghiệm sẽ xong vào thứ Năm, rồi thứ Sáu bên em bàn giao đầy đủ.',
    sourceInterim: '',
    translatedText:
      'The staging build will be ready on Thursday, and we’ll complete the full handover on Friday.',
    finalized: true,
  },
  {
    id: 'sample-4',
    speaker: 'client',
    sourceText: 'Sounds good. Let’s also review the pricing before we wrap up.',
    sourceInterim: '',
    translatedText: 'Nghe ổn đấy. Trước khi kết thúc, mình xem lại phần chi phí nữa nhé.',
    finalized: true,
  },
] satisfies Omit<DialogueTurn, 'startedAt' | 'updatedAt'>[]).map((turn) => ({
  ...turn,
  startedAt: 0,
  updatedAt: 0,
}));

const NARROW_QUERY = '(max-width: 960px)';
const STORAGE_KEY_API = 'mark5_gemini_api_key';
const STORAGE_KEY_VOICE = 'mark5_voice_name';
const ENV_API_KEY = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined)?.trim() ?? '';

function formatDuration(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

export default function App() {
  const [apiKey, setApiKey] = useState<string>(() => {
    if (desktop) return '';
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY_API);
      if (saved && saved.trim()) return saved;
    } catch {
      // Bỏ qua
    }
    return ENV_API_KEY;
  });
  const [showApiKey, setShowApiKey] = useState(false);
  const [keyCheck, setKeyCheck] = useState<KeyCheckResult | 'checking' | null>(null);
  const keyCheckRef = useRef<AbortController | null>(null);
  const [showSample, setShowSample] = useState(false);
  const [compact, setCompact] = useState(false);
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Người dùng tự ẩn hoặc hiện cột cài đặt; null là theo trạng thái cuộc gọi. */
  const [railChoice, setRailChoice] = useState<'hidden' | 'shown' | null>(null);
  const [hotkey, setHotkey] = useState('');
  const [runHotkey, setRunHotkey] = useState('');
  /** Đã bấm Bắt đầu nhưng còn đang mở mic và loa. */
  const [isOpening, setIsOpening] = useState(false);

  const [mics, setMics] = useState<AudioDeviceOption[]>([]);
  const [speakers, setSpeakers] = useState<AudioDeviceOption[]>([]);

  // Chiều 1: Tôi nói (Việt) -> Khách nghe (Anh)
  const [selectedMicId, setSelectedMicId] = useState<string>('default');
  const [clientSpeakerId, setClientSpeakerId] = useState<string>('default');
  const [voiceName, setVoiceName] = useState<VoiceName>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY_VOICE) as VoiceName | null;
      if (saved && [...VOICE_OPTIONS, OWN_VOICE].includes(saved)) return saved;
    } catch {
      // Bỏ qua
    }
    return 'Kore';
  });

  // Chiều 2: Khách nói (Anh) -> Tôi đọc / nghe (Việt)
  const [clientInputSource, setClientInputSource] = useState<string>(
    () => loadSavedDevices().clientSource ?? (desktop ? CLIENT_SOURCE_STREAM : CLIENT_SOURCE_OFF)
  );
  const [audioApps, setAudioApps] = useState<AudioApp[]>([]);
  const [micApps, setMicApps] = useState<AudioApp[]>([]);
  const [pickingSource, setPickingSource] = useState(false);
  const update = useAppUpdate();
  const [clientAppOpen, setClientAppOpen] = useState(true);
  const [speakVietnameseToMe, setSpeakVietnameseToMe] = useState<boolean>(false);
  const [myHeadphoneId, setMyHeadphoneId] = useState<string>('default');
  const [clientInputLevel, setClientInputLevel] = useState(0);

  const [isRunning, setIsRunning] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [isGuestListening, setIsGuestListening] = useState(false);
  const [sessionStatus, setSessionStatus] = useState<LiveSessionStatus>({
    phase: 'idle',
    reconnectAttempt: 0,
    maxReconnectAttempts: 5,
  });
  const [clientStatus, setClientStatus] = useState<LiveSessionStatus['phase']>('idle');
  // Mỗi chiều giữ lỗi riêng: nối lại xong chiều nào thì xóa lỗi của chiều đó
  const [errors, setErrors] = useState<Partial<Record<ErrorScope, AppErrorInfo | null>>>({});
  const setError = useCallback((scope: ErrorScope, info: AppErrorInfo | null) => {
    setErrors((prev) => ({ ...prev, [scope]: info }));
  }, []);

  const [conversation, setConversation] = useState<Conversation>(loadConversation);
  const { turns } = conversation;
  /** Cuộc cũ đang mở từ Lịch sử; null là đang xem cuộc hiện tại. */
  const [viewing, setViewing] = useState<Conversation | null>(null);
  const [tab, setTab] = useState<Tab>('talk');
  const [highlightId, setHighlightId] = useState('');
  const [playingId, setPlayingId] = useState('');
  const [aiBusy, setAiBusy] = useState<AiTask | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [hiddenFromCapture, setHiddenFromCapture] = useState(true);
  const [talkKeyHeld, setTalkKeyHeld] = useState(false);
  const words = useMemo(() => parseWords(prefs.words), [prefs.words]);
  const shown = useMemo(
    () => withFixedWords(viewing ?? conversation, words.fix),
    [viewing, conversation, words]
  );
  /** Mic đang đóng: người dùng tắt, hoặc đang ở chế độ giữ phím mà chưa giữ. */
  const micClosed = isMuted || (prefs.holdToTalk && !talkKeyHeld);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [fileProgress, setFileProgress] = useState<FileStreamProgress | null>(null);
  const [fileFinishedWaiting, setFileFinishedWaiting] = useState(false);

  // Refs chiều 1 (Tôi -> Khách)
  const clientOutputPlayerRef = useRef<AudioOutputPlayer | null>(null);
  const myMicCaptureRef = useRef<MicCapture | null>(null);
  const fileStreamerRef = useRef<AudioFileStreamer | null>(null);
  const meToClientRef = useRef<LiveTranslateClient | null>(null);

  // Refs chiều 2 (Khách -> Tôi)
  const myOutputPlayerRef = useRef<AudioOutputPlayer | null>(null);
  const clientAudioCaptureRef = useRef<ClientCapture | null>(null);
  const clientToMeRef = useRef<LiveTranslateClient | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dialogueBodyRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef(true);

  const isRunningRef = useRef(false);
  /** Tăng mỗi lần bắt đầu hoặc dừng: bước mở dở của lần trước thấy số đã đổi thì tự hủy. */
  const runIdRef = useRef(0);
  const openingMicRef = useRef(false);
  /** Tăng mỗi lần đổi nguồn tiếng khách: chỉ lần chọn cuối cùng có hiệu lực. */
  const clientRunRef = useRef(0);
  const isMutedRef = useRef(false);
  const speakViRef = useRef(false);
  const isFileTestingRef = useRef(false);
  const startedFromMicRef = useRef(false);
  const idleSilenceTimerRef = useRef<number | null>(null);
  const clientSpeakerIdRef = useRef('default');
  const stopRef = useRef<() => Promise<void>>(async () => undefined);
  const saveTimerRef = useRef<number | null>(null);
  const conversationRef = useRef(conversation);
  const viewingRef = useRef(viewing);
  const wordsRef = useRef(words);
  const contextRef = useRef('');
  const prefsRef = useRef(prefs);
  const apiKeyRef = useRef(apiKey);
  const recordersRef = useRef<Record<SpeakerRole, CallRecorder> | null>(null);
  const playerRef = useRef<RecordingPlayer | null>(null);
  const aiQueueRef = useRef<Promise<void>>(Promise.resolve());
  const aiBusyRef = useRef(false);

  useEffect(() => {
    isRunningRef.current = isRunning;
  }, [isRunning]);

  useEffect(() => {
    isMutedRef.current = micClosed;
    myMicCaptureRef.current?.setMuted(micClosed);
    recordersRef.current?.me.setMuted(micClosed);
    if (micClosed) setMicLevel(0);
  }, [micClosed]);

  useEffect(() => {
    viewingRef.current = viewing;
    wordsRef.current = words;
    contextRef.current = prefs.context.trim();
    prefsRef.current = prefs;
    apiKeyRef.current = apiKey;
  }, [viewing, words, prefs, apiKey]);

  const updatePrefs = (changes: Partial<Prefs>) => {
    const next = { ...prefs, ...changes };
    setPrefs(next);
    savePrefs(next);
  };

  useEffect(() => {
    speakViRef.current = speakVietnameseToMe;
    if (!speakVietnameseToMe) {
      myOutputPlayerRef.current?.stopImmediately();
    }
  }, [speakVietnameseToMe]);

  const stopIdleSilenceHeartbeat = useCallback(() => {
    if (idleSilenceTimerRef.current !== null) {
      window.clearInterval(idleSilenceTimerRef.current);
      idleSilenceTimerRef.current = null;
    }
  }, []);

  const startIdleSilenceHeartbeat = useCallback(() => {
    stopIdleSilenceHeartbeat();
    idleSilenceTimerRef.current = window.setInterval(() => {
      meToClientRef.current?.sendPcm100ms(createSilence100ms(), 0, true);
    }, CHUNK_DURATION_MS);
  }, [stopIdleSilenceHeartbeat]);

  const appendDialogueEvent = useCallback((speaker: SpeakerRole, event: SubtitleUpdateEvent) => {
    const now = Date.now();
    setConversation((prev) => ({ ...prev, turns: applySubtitle(prev.turns, speaker, event, now) }));
  }, []);

  const closeOpenTurns = useCallback(() => {
    setConversation((prev) => ({ ...prev, turns: finalizeAll(prev.turns) }));
  }, []);

  const reportStorageError = useCallback(() => {
    setError('app', {
      kind: 'unknown',
      title: 'Không đọc hoặc ghi được file cuộc gọi.',
      action: 'Kiểm tra ổ đĩa còn trống và thư mục Documents\\Mark 5 cho phép ghi.',
      retryable: false,
    });
  }, [setError]);

  const saveCallFile = useCallback(
    async (call: Conversation) => {
      if (!desktop || (call.turns.length === 0 && !call.recordings)) return;
      try {
        await desktop.saveCall(call.id, call, toText(withFixedWords(call, wordsRef.current.fix)));
      } catch {
        reportStorageError();
      }
    },
    [reportStorageError]
  );

  const saveConversationNow = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    storeConversation(conversationRef.current);
    void saveCallFile(conversationRef.current);
  }, [saveCallFile]);

  /** Sửa đúng cuộc gọi dù trong lúc chờ người dùng đã chuyển sang cuộc khác. */
  const patchCall = useCallback(
    async (id: string, change: (call: Conversation) => Conversation) => {
      if (conversationRef.current.id === id) {
        setConversation((prev) => (prev.id === id ? change(prev) : prev));
        return;
      }
      const open = viewingRef.current;
      if (open?.id === id) {
        const next = change(open);
        viewingRef.current = next;
        setViewing(next);
        await saveCallFile(next);
        return;
      }
      const saved = await desktop?.readCall(id).catch(() => null);
      if (saved) await saveCallFile(change(saved));
    },
    [saveCallFile]
  );

  /** Viết ghi chú hoặc tách người nói. Các việc xếp hàng để không ghi đè nhau. */
  const runAi = useCallback(
    (task: AiTask, target: Conversation, mode: 'manual' | 'live' | 'final' = 'manual') => {
      const job = async (): Promise<boolean> => {
        const key = apiKeyRef.current.trim();
        if (!key) {
          if (mode === 'manual') setError('ai', createMissingKeyError());
          return false;
        }
        aiBusyRef.current = true;
        setAiBusy(task);
        const call = withFixedWords(
          { ...target, turns: finalizeAll(target.turns) },
          wordsRef.current.fix
        );
        try {
          if (task === 'notes') {
            const notes = await writeNotes(key, call, wordsRef.current.names, mode === 'live');
            await patchCall(call.id, (c) => (mode !== 'manual' && c.notes?.edited ? c : { ...c, notes }));
          } else {
            const result = await separatePeople(key, call, (file) => desktop!.readRecording(file));
            await patchCall(call.id, (c) => ({
              ...c,
              people: result.people,
              turns: c.turns.map((turn) => ({ ...turn, person: result.personOf.get(turn.id) ?? turn.person })),
            }));
          }
          setError('ai', null);
          return true;
        } catch (err) {
          // Đang gọi thì không làm phiền; lúc dừng sẽ thử lại và báo nếu vẫn lỗi
          if (mode !== 'live') {
            setError(
              'ai',
              err instanceof CallAiError
                ? err.info
                : {
                    kind: 'unknown',
                    title: 'Chưa xử lý được cuộc gọi này.',
                    action: 'Lời thoại vẫn được lưu đầy đủ. Hãy thử lại sau ít phút.',
                    retryable: false,
                  }
            );
          }
          return false;
        } finally {
          aiBusyRef.current = false;
          setAiBusy(null);
        }
      };
      const result = aiQueueRef.current.then(job);
      aiQueueRef.current = result.then(() => undefined);
      return result;
    },
    [patchCall, setError]
  );

  const record = useCallback(
    async (role: SpeakerRole) => {
      const capture = role === 'me' ? myMicCaptureRef.current : clientAudioCaptureRef.current;
      const stream = capture?.getStream();
      if (!desktop || !stream || !prefsRef.current.recordCalls || !recordersRef.current) return;
      const { id } = conversationRef.current;
      try {
        const recording = await recordersRef.current[role].start(stream, id);
        await patchCall(id, (c) => ({ ...c, recordings: [...(c.recordings ?? []), recording] }));
      } catch {
        reportStorageError();
      }
    },
    [patchCall, reportStorageError]
  );

  const recordBoth = useCallback(() => {
    void record('me');
    void record('client');
  }, [record]);

  const stopRecording = useCallback(async () => {
    const recorders = recordersRef.current;
    if (recorders) await Promise.all([recorders.me.stop(), recorders.client.stop()]);
  }, []);

  // Tự lưu tối đa mỗi giây một lần trong lúc nói
  useEffect(() => {
    conversationRef.current = conversation;
    if (saveTimerRef.current === null) {
      saveTimerRef.current = window.setTimeout(saveConversationNow, 1000);
    }
  }, [conversation, saveConversationNow]);

  useEffect(() => {
    window.addEventListener('beforeunload', saveConversationNow);
    return () => window.removeEventListener('beforeunload', saveConversationNow);
  }, [saveConversationNow]);

  useEffect(() => {
    void desktop?.loadKey().then((key) => setApiKey((current) => current || key));
    void desktop?.getHotkey().then(setHotkey);
    void desktop?.getRunHotkey().then(setRunHotkey);
    void desktop?.isHiddenFromCapture().then(setHiddenFromCapture);
    const query = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // Khởi tạo engine cho cả 2 chiều Tôi -> Khách và Khách -> Tôi
  useEffect(() => {
    const clientPlayer = new AudioOutputPlayer((playing) => {
      setIsGuestListening(playing);
    });
    const myPlayer = new AudioOutputPlayer(() => {
      // Tai nghe tiếng Việt cho tôi không ảnh hưởng trạng thái loa khách
    });

    const myMic = new MicCapture();
    const clientCapture = new ClientCapture();
    const fileStreamer = new AudioFileStreamer();

    const meToClient = new LiveTranslateClient({
      onAudio24k: (pcm24k) => {
        clientPlayer.enqueuePcm24k(pcm24k).catch(() =>
          setError('app', {
            kind: 'unknown',
            title: 'Khách có thể chưa nghe được câu vừa rồi.',
            action: 'Âm thanh của Windows không phản hồi. App đang tự mở lại, bạn hãy nói lại câu đó.',
            retryable: false,
          })
        );
      },
      onMustSilence: () => {
        clientPlayer.stopImmediately();
      },
      onStatusChange: (status) => {
        setSessionStatus(status);
        if (status.phase === 'idle' && isRunningRef.current) {
          isRunningRef.current = false;
          runIdRef.current += 1;
          stopIdleSilenceHeartbeat();
          fileStreamer.stop();
          isFileTestingRef.current = false;
          setFileProgress(null);
          setFileFinishedWaiting(false);
          clientToMe.stop();
          void myMic.stop();
          void clientCapture.stop();
          setMicLevel(0);
          setClientInputLevel(0);
          setIsRunning(false);
          setLatencyMs(null);
          closeOpenTurns();
        }
      },
      onSubtitle: (ev) => appendDialogueEvent('me', ev),
      onLatencyMeasured: (ms) => setLatencyMs(ms),
      onError: (err) => setError('me', err),
    });

    const clientToMe = new LiveTranslateClient({
      onAudio24k: (pcm24k) => {
        if (speakViRef.current) {
          // Chữ dịch vẫn hiện trên màn hình
          myPlayer.enqueuePcm24k(pcm24k).catch(() => undefined);
        }
      },
      onMustSilence: () => {
        myPlayer.stopImmediately();
      },
      onStatusChange: (status) => setClientStatus(status.phase),
      onSubtitle: (ev) => appendDialogueEvent('client', ev),
      onLatencyMeasured: () => {
        // Ưu tiên hiển thị độ trễ chiều nói cho khách
      },
      onError: (err) => {
        setError('client', err);
        if (err && !err.retryable) {
          void clientCapture.stop();
          setClientInputLevel(0);
        }
      },
    });

    const recorders = {
      me: new CallRecorder('me', reportStorageError),
      client: new CallRecorder('client', reportStorageError),
    };
    recorders.me.setMuted(isMutedRef.current);
    recordersRef.current = recorders;
    const player = new RecordingPlayer(() => setPlayingId(''));
    playerRef.current = player;

    clientOutputPlayerRef.current = clientPlayer;
    myOutputPlayerRef.current = myPlayer;
    myMicCaptureRef.current = myMic;
    clientAudioCaptureRef.current = clientCapture;
    fileStreamerRef.current = fileStreamer;
    meToClientRef.current = meToClient;
    clientToMeRef.current = clientToMe;

    return () => {
      stopIdleSilenceHeartbeat();
      player.stop();
      void recorders.me.stop();
      void recorders.client.stop();
      fileStreamer.stop();
      meToClient.stop();
      clientToMe.stop();
      void myMic.stop();
      void clientCapture.stop();
      void clientPlayer.dispose();
      void myPlayer.dispose();
    };
  }, [appendDialogueEvent, closeOpenTurns, reportStorageError, setError, stopIdleSilenceHeartbeat]);

  const refreshDevices = useCallback(
    async (askPermission = false) => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      try {
        let found = await navigator.mediaDevices.enumerateDevices();
        if (askPermission && found.every((d) => !d.label)) {
          // Trình duyệt giấu tên thiết bị cho tới khi được phép dùng micro
          const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
          probe.getTracks().forEach((track) => track.stop());
          found = await navigator.mediaDevices.enumerateDevices();
        }
        const list = (kind: MediaDeviceKind, name: string): AudioDeviceOption[] =>
          found
            .filter((d) => d.kind === kind)
            .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${name} ${i + 1}` }));
        const inputs = list('audioinput', 'Micro');
        const outputs = list('audiooutput', 'Loa');
        const saved = loadSavedDevices();
        setMics(inputs);
        setSpeakers(outputs);

        const lostSpeaker =
          isRunningRef.current && !outputs.some((d) => d.deviceId === clientSpeakerIdRef.current);
        if (lostSpeaker) {
          await stopRef.current();
          setError('app', {
            kind: 'unknown',
            title: 'Thiết bị phát cho khách vừa bị ngắt.',
            action: 'Đã dừng dịch, khách đang nghe im lặng. Chọn lại thiết bị phát rồi bấm "Bắt đầu dịch".',
            retryable: false,
          });
        }
        if (isRunningRef.current) return; // đang gọi thì không tự đổi thiết bị

        setSelectedMicId((id) =>
          pickDevice(realMics(inputs), id, saved.mic ?? inputs.find((d) => d.deviceId === 'default')?.label)
        );
        setClientSpeakerId((id) =>
          // Không chọn mục "Default": nó chạy theo loa mặc định của Windows, có thể đổi giữa cuộc gọi
          pickDevice(outputs, id, saved.speaker, (d) => /^cable input/i.test(d.label))
        );
        setMyHeadphoneId((id) =>
          pickDevice(outputs.filter((d) => !isVirtualDevice(d.label)), id, saved.headphone)
        );
      } catch (err) {
        if (askPermission) setError('app', classifyMicrophoneError(err));
      }
    },
    [setError]
  );

  const refreshAudioApps = useCallback(async () => {
    const apps = await listAudioApps();
    setAudioApps(apps);
    setMicApps(apps.filter((a) => a.usesMic));
  }, []);

  // Vừa mở phòng họp ở chương trình khác rồi quay lại Mark 5 thì xem lại đang gọi ở đâu
  useEffect(() => {
    const refresh = () => void refreshAudioApps();
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refreshAudioApps]);

  useEffect(() => {
    clientSpeakerIdRef.current = clientSpeakerId;
  }, [clientSpeakerId]);

  useEffect(() => {
    void refreshDevices();
    const handler = () => {
      void refreshDevices();
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', handler);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', handler);
    };
  }, [refreshDevices]);

  // Bắt đầu gọi thì cột cài đặt tự ẩn, dừng thì hiện lại
  useEffect(() => setRailChoice(null), [isRunning]);

  useEffect(() => {
    if (!isRunning) return;
    setElapsedSeconds(0);
    const id = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
      setConversation((prev) => {
        const turns = finalizeUnanswered(prev.turns, Date.now());
        return turns === prev.turns ? prev : { ...prev, turns };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRunning]);

  // Dừng cuộc gọi thì đóng bản ghi và tự viết ghi chú đầy đủ
  const wasRunningRef = useRef(false);
  useEffect(() => {
    if (wasRunningRef.current && !isRunning) {
      void stopRecording();
      const call = conversationRef.current;
      const fresh = call.turns.length > (call.notes?.covered ?? 0);
      if (call.turns.length >= MIN_TURNS_FOR_NOTES && fresh && !call.notes?.edited) {
        void runAi('notes', call, 'final');
      }
    }
    wasRunningRef.current = isRunning;
  }, [isRunning, runAi, stopRecording]);

  useEffect(() => {
    if (!isRunning || !prefs.liveNotes) return;
    let nextAt = Date.now() + 45_000;
    const id = window.setInterval(() => {
      const call = conversationRef.current;
      const covered = call.notes?.covered ?? 0;
      const enough = call.turns.length >= MIN_TURNS_FOR_NOTES && call.turns.length > covered + 1;
      if (Date.now() < nextAt || aiBusyRef.current || !enough || call.notes?.edited) return;
      nextAt = Date.now() + LIVE_NOTES_EVERY_MS;
      void runAi('notes', call, 'live').then((ok) => {
        if (!ok) nextAt = Date.now() + LIVE_NOTES_RETRY_MS;
      });
    }, 5000);
    return () => window.clearInterval(id);
  }, [isRunning, prefs.liveNotes, runAi]);

  useEffect(() => {
    if (!isRunningRef.current) return;
    if (prefs.recordCalls) recordBoth();
    else void stopRecording();
  }, [prefs.recordCalls, recordBoth, stopRecording]);

  useEffect(() => {
    setTalkKeyHeld(false);
    desktop?.watchTalkKey(prefs.holdToTalk ? prefs.talkKey : '').catch(() => {
      // Không đọc được phím thì mic sẽ đóng mãi, nên trả về chế độ mic mở bình thường
      setPrefs((prev) => ({ ...prev, holdToTalk: false }));
      setError('app', {
        kind: 'unknown',
        title: 'Máy này không dùng được "Giữ phím để nói".',
        action: 'Mic đã trở lại chế độ mở bình thường. Dùng nút hoặc phím tắt để tắt mic khi cần.',
        retryable: false,
      });
    });
  }, [prefs.holdToTalk, prefs.talkKey, setError]);

  useEffect(() => {
    void desktop?.watchPeekKey(prefs.peekKey).catch(() => undefined); // không có phím gọi nhanh thì vẫn dùng Alt + Tab
  }, [prefs.peekKey]);

  useEffect(() => {
    let tail: number | undefined;
    const off = desktop?.onTalkKey((held) => {
      window.clearTimeout(tail);
      if (held) setTalkKeyHeld(true);
      else tail = window.setTimeout(() => setTalkKeyHeld(false), TALK_KEY_TAIL_MS);
    });
    return () => {
      window.clearTimeout(tail);
      off?.();
    };
  }, []);

  useEffect(() => {
    const el = dialogueBodyRef.current;
    if (!el || !autoScrollRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [turns, showSample, tab]);

  useEffect(() => {
    if (!highlightId || tab !== 'talk') return;
    document.getElementById(`turn-${highlightId}`)?.scrollIntoView({ block: 'center' });
    const id = window.setTimeout(() => setHighlightId(''), 2500);
    return () => window.clearTimeout(id);
  }, [highlightId, tab]);

  const handleScroll = () => {
    const el = dialogueBodyRef.current;
    if (!el) return;
    autoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const cancelKeyCheck = () => {
    keyCheckRef.current?.abort();
    keyCheckRef.current = null;
    setKeyCheck(null);
  };

  const handleCheckKey = async () => {
    cancelKeyCheck();
    const controller = new AbortController();
    keyCheckRef.current = controller;
    setKeyCheck('checking');
    const result = await checkKey(apiKey.trim(), voiceName, controller.signal);
    if (controller.signal.aborted) return;
    keyCheckRef.current = null;
    setKeyCheck(result);
  };

  const handleApiKeyChange = (val: string) => {
    cancelKeyCheck(); // kết quả cũ là của key cũ
    setApiKey(val);
    if (desktop) {
      void desktop.saveKey(val.trim());
      return;
    }
    try {
      window.localStorage.setItem(STORAGE_KEY_API, val);
    } catch {
      // Bỏ qua
    }
  };

  const handleVoiceChange = async (newVoice: VoiceName) => {
    setVoiceName(newVoice);
    try {
      window.localStorage.setItem(STORAGE_KEY_VOICE, newVoice);
    } catch {
      // Bỏ qua
    }
    if (isRunningRef.current) {
      await meToClientRef.current?.switchVoice(newVoice);
    }
  };

  const labelOf = (list: AudioDeviceOption[], id: string) =>
    list.find((d) => d.deviceId === id)?.label ?? '';

  /** Mở đúng thiết bị phát cho khách; không mở được thì báo lỗi chứ không phát tạm ra loa khác. */
  const applyClientSpeaker = useCallback(
    async (deviceId: string): Promise<boolean> => {
      const player = clientOutputPlayerRef.current;
      let result: SinkApplyResult | undefined;
      try {
        await player?.prepare();
        result = await player?.setSinkId(deviceId);
      } catch {
        result = {
          applied: false,
          note: 'Âm thanh của Windows không phản hồi. Bấm "Bắt đầu dịch" lại, hoặc mở lại app.',
        };
      }
      if (result?.applied) return true;
      setError('app', {
        kind: 'unknown',
        title: 'Không phát được tiếng Anh cho khách.',
        action: result?.note ?? 'Hãy chọn lại thiết bị phát.',
        retryable: false,
      });
      return false;
    },
    [setError]
  );

  const handleClientSpeakerChange = async (newSpeakerId: string) => {
    setClientSpeakerId(newSpeakerId);
    saveDevices({ speaker: labelOf(speakers, newSpeakerId) });
    if (await applyClientSpeaker(newSpeakerId)) setError('app', null);
    else if (isRunningRef.current) await stopRef.current();
  };

  const handleMyHeadphoneChange = async (newId: string) => {
    setMyHeadphoneId(newId);
    saveDevices({ headphone: labelOf(speakers, newId) });
    await myOutputPlayerRef.current?.setSinkId(newId);
  };

  const handleMyMicChunk = useCallback((pcm16k: Int16Array, level: number, isSilent: boolean) => {
    if (isFileTestingRef.current) return;
    setMicLevel(isSilent ? 0 : level);
    meToClientRef.current?.sendPcm100ms(pcm16k, level, isSilent);
  }, []);

  const handleClientAudioChunk = useCallback(
    (pcm16k: Int16Array, level: number, isSilent: boolean) => {
      setClientInputLevel(isSilent ? 0 : level);
      clientToMeRef.current?.sendPcm100ms(pcm16k, level, isSilent);
    },
    []
  );

  const requestClientStream = useCallback(
    () => {
      const request = navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          // Không thu lại giọng dịch do chính app phát ra
          restrictOwnAudio: true,
        } as MediaTrackConstraints,
      });
      if (!desktop) return request; // trình duyệt còn đợi người dùng chọn tab
      // Windows không trả lời thì vẫn phải mở được chiều tôi nói
      return new Promise<MediaStream>((resolve, reject) => {
        let late = false;
        const timer = window.setTimeout(() => {
          late = true;
          logConnection('app', 'qua lau khong lay duoc tieng may tinh');
          reject(new Error('CLIENT_STREAM_TIMEOUT'));
        }, CLIENT_STREAM_TIMEOUT_MS);
        request.then((stream) => {
          window.clearTimeout(timer);
          if (late) stream.getTracks().forEach((track) => track.stop());
          else resolve(stream);
        }, (err) => {
          window.clearTimeout(timer);
          reject(err);
        });
      });
    },
    []
  );

  const reportClientSourceError = useCallback(
    (err: unknown) => {
      if (!desktop && err instanceof DOMException && err.name === 'NotAllowedError') {
        setClientInputSource(CLIENT_SOURCE_OFF); // người dùng bấm Hủy hộp chọn tab
        return;
      }
      const noAudio = err instanceof Error && err.message === 'NO_AUDIO_TRACK';
      setError('client', {
        kind: 'unknown',
        title: noAudio && !desktop ? 'Tab bạn chọn chưa bật chia sẻ âm thanh.' : 'Chưa lấy được tiếng của khách.',
        action:
          noAudio && !desktop
            ? 'Chọn lại Nguồn tiếng khách, chọn tab họp và bật "Chia sẻ âm thanh tab".'
            : 'Chiều bạn nói vẫn dịch bình thường. Chọn lại Nguồn tiếng khách để thử lại.',
        retryable: false,
      });
    },
    [setError]
  );

  const startClientListener = useCallback(
    async (sourceId: string, key: string, stream?: MediaStream): Promise<void> => {
      const run = runIdRef.current;
      const clientRun = ++clientRunRef.current;
      const cancelled = () => run !== runIdRef.current || clientRun !== clientRunRef.current;
      clientToMeRef.current?.stop();
      const capture = clientAudioCaptureRef.current;
      await capture?.stop();
      setClientInputLevel(0);
      setClientAppOpen(true);
      if (cancelled() || sourceId === CLIENT_SOURCE_OFF || !capture) {
        stream?.getTracks().forEach((track) => track.stop());
        return;
      }

      const onLost = () => {
        clientToMeRef.current?.stop();
        void capture.stop();
        setClientInputLevel(0);
        setError('client', {
          kind: 'unknown',
          title: 'Đã mất tiếng của khách.',
          action: 'Chiều bạn nói vẫn dịch bình thường. Chọn lại Nguồn tiếng khách để nghe tiếp.',
          retryable: false,
        });
      };

      try {
        if (sourceId === CLIENT_SOURCE_STREAM) {
          const source = stream ?? (await requestClientStream());
          if (cancelled()) {
            source.getTracks().forEach((track) => track.stop());
            return;
          }
          await capture.startWithStream(source, handleClientAudioChunk, { onLost });
        } else if (isAppSource(sourceId)) {
          await capture.startApp(exeOf(sourceId), handleClientAudioChunk, {
            onOpenChange: (open) => {
              logConnection('app', `${exeOf(sourceId)} ${open ? 'dang mo' : 'chua mo'}`);
              setClientAppOpen(open);
            },
            onMicApps: setMicApps,
            onLost,
          });
        } else {
          await capture.start(sourceId, handleClientAudioChunk, { onLost, rawDevice: true });
        }
        if (cancelled()) return; // lần dừng hoặc chọn sau đã tự tắt bộ thu
        void record('client');
        await myOutputPlayerRef.current?.prepare();
        await myOutputPlayerRef.current?.setSinkId(myHeadphoneId);
        if (cancelled()) return;
        const ok = await clientToMeRef.current?.start(
          key,
          voiceName,
          'vi',
          wordsRef.current.names,
          contextRef.current
        );
        if (!ok && !cancelled()) await capture.stop();
      } catch (err) {
        if (cancelled()) return;
        logConnection('app', `khong nghe duoc tieng khach: ${String(err)}`);
        await capture.stop();
        setClientInputLevel(0);
        reportClientSourceError(err);
      }
    },
    [handleClientAudioChunk, myHeadphoneId, record, reportClientSourceError, requestClientStream, setError, voiceName]
  );

  const handleMyMicLost = useCallback(async () => {
    await stopRef.current();
    setError('app', {
      kind: 'mic-not-found',
      title: 'Micro vừa bị ngắt.',
      action: 'Đã dừng dịch, khách đang nghe im lặng. Cắm lại mic rồi bấm "Bắt đầu dịch".',
      retryable: false,
    });
  }, [setError]);

  const handleMyMicChange = async (newMicId: string) => {
    setSelectedMicId(newMicId);
    saveDevices({ mic: labelOf(mics, newMicId) });
    if (isRunningRef.current && startedFromMicRef.current && !isFileTestingRef.current) {
      const run = runIdRef.current;
      try {
        await myMicCaptureRef.current?.start(newMicId, handleMyMicChunk, {
          onLost: () => void handleMyMicLost(),
        });
        myMicCaptureRef.current?.setMuted(isMutedRef.current);
        void record('me');
      } catch (err) {
        if (run !== runIdRef.current) return;
        await handleStop();
        setError('app', classifyMicrophoneError(err));
      }
    }
  };

  const handleClientInputChange = async (newSource: string, appName?: string) => {
    setClientInputSource(newSource);
    // Mã thiết bị đổi theo máy nên không nhớ
    if (newSource === CLIENT_SOURCE_OFF || newSource === CLIENT_SOURCE_STREAM) {
      saveDevices({ clientSource: newSource });
    } else if (isAppSource(newSource)) {
      const name = appName ?? audioApps.find((a) => a.exe === exeOf(newSource))?.name ?? clientAppName;
      saveDevices({ clientSource: newSource, clientAppName: name });
    }
    setError('client', null);
    if (isRunningRef.current) {
      const key = apiKey.trim();
      if (key) {
        await startClientListener(newSource, key);
      }
    }
  };

  const toggleMute = useCallback(() => setIsMuted((prev) => !prev), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        toggleMute();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const offHotkey = desktop?.onToggleMute(toggleMute);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      offHotkey?.();
    };
  }, [toggleMute]);

  const handleStop = useCallback(async () => {
    const run = ++runIdRef.current;
    isRunningRef.current = false; // để kết nối đóng theo nút Dừng không bị xử lý như tự ngắt
    stopIdleSilenceHeartbeat();
    fileStreamerRef.current?.stop();
    isFileTestingRef.current = false;
    startedFromMicRef.current = false;
    setFileProgress(null);
    setFileFinishedWaiting(false);

    clientOutputPlayerRef.current?.stopImmediately();
    myOutputPlayerRef.current?.stopImmediately();
    meToClientRef.current?.stop();
    clientToMeRef.current?.stop();
    setIsRunning(false);
    setLatencyMs(null);
    closeOpenTurns();
    await Promise.all([myMicCaptureRef.current?.stop(), clientAudioCaptureRef.current?.stop()]);
    if (run !== runIdRef.current) return; // đã có lần bấm mới hơn lo phần còn lại

    setMicLevel(0);
    setClientInputLevel(0);
  }, [closeOpenTurns, stopIdleSilenceHeartbeat]);

  useEffect(() => {
    stopRef.current = handleStop;
  }, [handleStop]);

  /** Về lại cuộc hiện tại, mở cuộc mới nếu cuộc trước đã nguội. */
  const enterCurrentCall = useCallback(() => {
    const current = conversationRef.current;
    const context = contextRef.current || undefined;
    if (isStale(current) || current.context !== context) {
      const next = { ...(isStale(current) ? newConversation() : current), context };
      conversationRef.current = next;
      setConversation(next);
    }
    playerRef.current?.stop();
    setViewing(null);
    setTab('talk');
    autoScrollRef.current = true;
  }, []);

  const handleStart = useCallback(async () => {
    if (keyCheckRef.current) cancelKeyCheck(); // nhường đường cho cuộc gọi
    setShowSample(false);
    const key = apiKey.trim();
    if (!key) {
      setError('app', createMissingKeyError());
      setSettingsOpen(true);
      return;
    }
    if (openingMicRef.current) return; // bấm đúp
    openingMicRef.current = true;
    setIsOpening(true);
    const run = ++runIdRef.current;

    setErrors({});
    enterCurrentCall();
    setSettingsOpen(false);
    setLatencyMs(null);
    stopIdleSilenceHeartbeat();
    fileStreamerRef.current?.stop();
    isFileTestingRef.current = false;
    setFileProgress(null);
    setFileFinishedWaiting(false);

    // Xin tiếng của khách trước tiên: trình duyệt chỉ cho phép ngay sau cú bấm chuột
    let clientStream: MediaStream | undefined;
    if (clientInputSource === CLIENT_SOURCE_STREAM) {
      try {
        clientStream = await requestClientStream();
      } catch (err) {
        reportClientSourceError(err);
      }
    }
    const dropClientStream = () => clientStream?.getTracks().forEach((track) => track.stop());

    if (!(await applyClientSpeaker(clientSpeakerId))) {
      dropClientStream();
      openingMicRef.current = false;
      setIsOpening(false);
      return;
    }

    try {
      myMicCaptureRef.current?.setMuted(isMutedRef.current);
      await myMicCaptureRef.current?.start(selectedMicId, handleMyMicChunk, {
        onLost: () => void handleMyMicLost(),
      });
      startedFromMicRef.current = true;
      void record('me');
      void refreshDevices();
    } catch (err) {
      dropClientStream();
      if (run !== runIdRef.current) return;
      clientOutputPlayerRef.current?.stopImmediately();
      setError('app', classifyMicrophoneError(err));
      return;
    } finally {
      openingMicRef.current = false;
      setIsOpening(false);
    }
    if (run !== runIdRef.current) {
      dropClientStream();
      await myMicCaptureRef.current?.stop();
      return;
    }

    logConnection(
      'app',
      `bam Bat dau, nguon tieng khach ${clientInputSource}, giu phim ${prefsRef.current.holdToTalk}, tat mic ${isMutedRef.current}`
    );
    setIsRunning(true);
    const ok = await meToClientRef.current?.start(
      key,
      voiceName,
      'en',
      wordsRef.current.names,
      contextRef.current
    );
    if (run !== runIdRef.current) {
      dropClientStream();
      return;
    }
    if (!ok) {
      dropClientStream();
      await myMicCaptureRef.current?.stop();
      startedFromMicRef.current = false;
      setMicLevel(0);
      setIsRunning(false);
      return;
    }

    // Nếu người dùng đã bật nguồn nghe khách, mở song song chiều Khách (Anh) -> Tôi (Việt)
    const clientWanted =
      clientInputSource === CLIENT_SOURCE_STREAM ? !!clientStream : clientInputSource !== CLIENT_SOURCE_OFF;
    if (clientWanted) {
      await startClientListener(clientInputSource, key, clientStream);
    }
  }, [
    apiKey,
    applyClientSpeaker,
    clientInputSource,
    clientSpeakerId,
    enterCurrentCall,
    handleMyMicChunk,
    handleMyMicLost,
    record,
    refreshDevices,
    reportClientSourceError,
    requestClientStream,
    selectedMicId,
    setError,
    startClientListener,
    stopIdleSilenceHeartbeat,
    voiceName,
  ]);

  const handlePickTestFile = () => {
    setShowSample(false);
    if (!apiKey.trim()) {
      setError('app', createMissingKeyError());
      setSettingsOpen(true);
      return;
    }
    fileInputRef.current?.click();
  };

  const handleTestFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const key = apiKey.trim();
    if (!key) {
      setError('app', createMissingKeyError());
      setSettingsOpen(true);
      return;
    }

    setShowSample(false);
    setErrors({});
    enterCurrentCall();
    setFileFinishedWaiting(false);
    stopIdleSilenceHeartbeat();
    fileStreamerRef.current?.stop();

    if (!(await applyClientSpeaker(clientSpeakerId))) return;

    if (!meToClientRef.current?.isActive()) {
      startedFromMicRef.current = false;
      setIsRunning(true);
      const ok = await meToClientRef.current?.start(
        key,
        voiceName,
        'en',
        wordsRef.current.names,
        contextRef.current
      );
      if (!ok) {
        setIsRunning(false);
        return;
      }
    }

    isFileTestingRef.current = true;

    try {
      await fileStreamerRef.current?.startFile(
        file,
        (pcm16k, level, isSilent) => {
          setMicLevel(isSilent ? 0 : level);
          meToClientRef.current?.sendPcm100ms(pcm16k, level, isSilent);
        },
        (progress) => setFileProgress(progress),
        () => {
          isFileTestingRef.current = false;
          setMicLevel(0);
          setFileProgress(null);
          if (!startedFromMicRef.current && meToClientRef.current?.isActive()) {
            setFileFinishedWaiting(true);
            startIdleSilenceHeartbeat();
          }
        }
      );
    } catch {
      isFileTestingRef.current = false;
      setFileProgress(null);
      setMicLevel(0);
      if (!startedFromMicRef.current) await handleStop();
      setError('app', {
        kind: 'audio-file',
        title: 'Không đọc được file ghi âm đã chọn.',
        action: 'Hãy chọn file âm thanh hợp lệ (WAV, MP3, M4A, OGG hoặc WebM) rồi thử lại.',
        retryable: false,
      });
    }
  };

  const handleStopTestFile = () => {
    fileStreamerRef.current?.stop();
    isFileTestingRef.current = false;
    setFileProgress(null);
    setMicLevel(0);
    if (!startedFromMicRef.current && meToClientRef.current?.isActive()) {
      void handleStop();
    }
  };

  const showingSample = showSample && !viewing && !isRunning && turns.length === 0;
  const displayTurns = showingSample ? SAMPLE_DIALOGUE : shown.turns;
  const talkKeyLabel = TALK_KEYS.find((k) => k.value === prefs.talkKey)?.label ?? '';
  const isCompact = compact || narrow;
  const testingFile = !!fileProgress || fileFinishedWaiting;
  const railHidden =
    !isCompact && (railChoice ? railChoice === 'hidden' : isRunning && !testingFile);

  // Khách chỉ nghe được khi tiếng Anh đi vào mic ảo
  const reachesClient = isVirtualDevice(labelOf(speakers, clientSpeakerId));
  const defaultSpeakerLabel = speakers.find((d) => d.deviceId === 'default')?.label ?? '';
  const loopbackHearsItself =
    !!desktop &&
    (clientInputSource === CLIENT_SOURCE_STREAM || isAppSource(clientInputSource)) &&
    isVirtualDevice(defaultSpeakerLabel);

  const status = ((): { tone: 'idle' | 'live' | 'warn' | 'muted'; text: string } => {
    if (showingSample) return { tone: 'idle', text: 'Hội thoại mẫu' };
    if (!isRunning) return { tone: 'idle', text: 'Chưa bắt đầu' };
    if (sessionStatus.phase === 'connecting') return { tone: 'warn', text: 'Đang kết nối...' };
    if (sessionStatus.phase === 'reconnecting') {
      return { tone: 'warn', text: 'Mất kết nối: khách đang nghe im lặng' };
    }
    const who = reachesClient ? 'Khách' : 'Nghe thử';
    if (isGuestListening) {
      const text = reachesClient ? 'Khách: đang nghe tiếng Anh' : 'Nghe thử: đang phát tiếng Anh';
      return { tone: 'live', text: isMuted ? `${text} (mic đã tắt)` : text };
    }
    if (isMuted && !fileProgress) return { tone: 'muted', text: 'Mic đang tắt' };
    if (micClosed && !fileProgress) return { tone: 'muted', text: `Giữ ${talkKeyLabel} để nói` };
    return { tone: 'idle', text: `${who}: đang im lặng` };
  })();

  const badgeState: BadgeState = isRunning
    ? sessionStatus.phase === 'connected' || sessionStatus.phase === 'rotating'
      ? 'on'
      : 'waiting'
    : isOpening
      ? 'waiting'
      : errors.app || errors.me
        ? 'error'
        : 'off';
  useEffect(() => {
    void desktop?.setBadge(badgeState);
  }, [badgeState]);

  const toggleRun = () => (isRunning ? void handleStop() : void handleStart());
  const toggleRunRef = useRef(toggleRun);
  toggleRunRef.current = toggleRun;
  useEffect(() => {
    const onToggle = () => toggleRunRef.current();
    window.addEventListener('mark5-toggle-run', onToggle);
    return () => window.removeEventListener('mark5-toggle-run', onToggle);
  }, []);
  const runTitle = runHotkey ? `${runHotkey} ở mọi cửa sổ` : undefined;

  const clientStatusText = {
    idle: isRunning ? 'Đang tắt' : 'Anh → Việt',
    connecting: 'Đang kết nối...',
    connected: 'Đang nghe',
    reconnecting: 'Đang nối lại...',
    rotating: 'Đang chuyển phiên...',
  }[clientStatus];

  const toggleCompact = async (on: boolean) => {
    setCompact(on);
    setSettingsOpen(false);
    await desktop?.setCompact(on);
  };

  const handleExport = async (format: ExportFormat) => {
    try {
      await exportCall(shown, format);
    } catch {
      setError('app', {
        kind: 'unknown',
        title: 'Không xuất được file.',
        action: 'File cũ có thể đang mở trong Word. Đóng lại hoặc chọn tên khác rồi thử lại.',
        retryable: false,
      });
    }
  };

  const startNewConversation = () => {
    saveConversationNow();
    const next = newConversation();
    conversationRef.current = next;
    setConversation(next);
    setViewing(null);
    setTab('talk');
    if (isRunningRef.current) recordBoth();
  };

  const openCall = async (id: string) => {
    playerRef.current?.stop();
    if (id === conversationRef.current.id) {
      setViewing(null);
    } else {
      try {
        setViewing((await desktop?.readCall(id)) ?? null);
      } catch {
        reportStorageError();
        return;
      }
    }
    autoScrollRef.current = false;
    setTab('talk');
  };

  const jumpToTurn = (turnId: string) => {
    autoScrollRef.current = false;
    setTab('talk');
    setHighlightId(turnId);
  };

  const togglePlay = async (turn: DialogueTurn) => {
    if (playingId === turn.id) {
      playerRef.current?.stop();
      return;
    }
    const recording = recordingFor(shown, turn);
    if (!recording) return;
    setPlayingId(turn.id);
    try {
      // Phụ đề về sau tiếng nói một chút nên lùi lại để nghe trọn câu
      await playerRef.current?.play(recording.file, (turn.startedAt - recording.startedAt) / 1000 - 2);
    } catch {
      playerRef.current?.stop();
      setError('app', {
        kind: 'audio-file',
        title: 'Không phát được bản ghi âm.',
        action: 'File ghi âm có thể đã bị xóa hoặc chuyển khỏi thư mục Documents\\Mark 5.',
        retryable: false,
      });
    }
  };

  const rewriteNotes = () => {
    const edited = shown.notes?.edited;
    if (edited && !window.confirm('Viết lại sẽ thay các chỗ bạn đã sửa trong ghi chú. Tiếp tục?')) return;
    void runAi('notes', viewing ?? conversationRef.current);
  };

  const connectionText = useMemo(() => {
    if (sessionStatus.notice) return sessionStatus.notice;
    switch (sessionStatus.phase) {
      case 'connecting':
        return 'Đang kết nối...';
      case 'connected':
        return 'Đã kết nối';
      case 'reconnecting':
        return `Đang nối lại (${sessionStatus.reconnectAttempt}/${sessionStatus.maxReconnectAttempts})`;
      case 'rotating':
        return 'Đang chuyển phiên mới...';
      default:
        return 'Sẵn sàng';
    }
  }, [sessionStatus]);

  const myMeterPercent = Math.round(
    (micClosed ? 0 : Math.min(1, Math.max(0, micLevel))) * 100
  );
  const clientMeterPercent = Math.round(
    Math.min(1, Math.max(0, clientInputLevel)) * 100
  );

  const usableMics = realMics(mics);
  const micOptions =
    usableMics.length === 0
      ? [{ value: 'default', label: 'Chưa nhận micro nào' }]
      : micOptionsWithNotes(usableMics);

  const noSpeakers = [{ value: 'default', label: 'Loa mặc định của máy' }];
  const clientSpeakerOptions =
    speakers.length === 0 ? noSpeakers : clientSpeakerOptionsWithNotes(speakers);
  const headphoneOptions = speakers.length === 0 ? noSpeakers : headphoneOptionsWithNotes(speakers);

  const clientAppExe = isAppSource(clientInputSource) ? exeOf(clientInputSource) : '';
  const clientAppName =
    audioApps.find((a) => a.exe === clientAppExe)?.name ??
    loadSavedDevices().clientAppName ??
    clientAppExe.replace(/\.exe$/, '');
  // Chỉ nhắc, không tự đổi nguồn
  const missedCalls = callsElsewhere(clientAppExe, micApps);
  const missedCallNames = missedCalls.map((a) => a.name).join(' hoặc ');
  useEffect(() => {
    if (missedCallNames) logConnection('app', `chon nham? goi o ${missedCallNames}, dang chon ${clientAppExe}`);
  }, [missedCallNames, clientAppExe]);

  const clientSourceHint = !desktop
    ? ''
    : clientInputSource === CLIENT_SOURCE_STREAM
      ? 'Nghe cả video và tab khác đang phát. Chọn đúng chương trình họp để chỉ nghe khách.'
      : isBrowser(clientAppExe)
        ? `Nghe mọi tab trong ${clientAppName}. Nên mở phòng họp ở một trình duyệt riêng.`
        : '';

  const clientColumnText =
    clientStatus === 'connected' && clientAppExe
      ? clientAppOpen
        ? `Đang nghe ${clientAppName}`
        : `Chưa thấy ${clientAppName} đang mở`
      : clientStatusText;

  const holdToTalkSwitch = desktop ? (
    <button
      type="button"
      role="switch"
      aria-checked={prefs.holdToTalk}
      className="check-row talk-switch"
      onClick={() => updatePrefs({ holdToTalk: !prefs.holdToTalk })}
      title={
        prefs.holdToTalk
          ? 'Chỉ dịch lời bạn khi đang giữ phím'
          : 'Đang tắt: mọi lời bạn nói đều được dịch'
      }
    >
      <span className="check-label">Giữ {talkKeyLabel} để nói</span>
      <span className={`switch ${prefs.holdToTalk ? 'on' : ''}`} />
    </button>
  ) : null;

  const isInCall = (exe: string) => micApps.some((a) => a.exe === exe);
  const clientSourceOptions = recommendedFirst([
    { value: CLIENT_SOURCE_OFF, label: 'Tắt (chỉ dịch chiều tôi nói)', ...SOURCE_NOTES.off },
    {
      value: CLIENT_SOURCE_STREAM,
      label: desktop ? 'Mọi tiếng trên máy tính' : 'Lấy tiếng từ tab họp',
      ...(desktop && SOURCE_NOTES.everything),
    },
    ...[...audioApps]
      .sort((a, b) => Number(isInCall(b.exe)) - Number(isInCall(a.exe)))
      .map((a) => ({
        value: appSourceId(a.exe),
        label: `Chỉ ${a.name}`,
        ...appNote(a.exe, a.name, isInCall(a.exe)),
      })),
    ...(clientAppExe && !audioApps.some((a) => a.exe === clientAppExe)
      ? [{ value: clientInputSource, label: `Chỉ ${clientAppName}`, ...appNote(clientAppExe, clientAppName) }]
      : []),
    // Mic của bạn và mic ảo đang nhận giọng dịch không phải là tiếng của khách
    ...mics
      .filter((m) => m.deviceId !== selectedMicId && !(reachesClient && /cable output/i.test(m.label)))
      .map((m) => ({ value: m.deviceId, label: `Thiết bị: ${m.label}`, ...SOURCE_NOTES.device })),
  ]);

  const clientListeningEnabled = clientInputSource !== CLIENT_SOURCE_OFF;

  return (
    <div
      className={`layout ${isCompact ? 'compact' : ''} ${railHidden ? 'rail-hidden' : ''} ${settingsOpen ? 'settings-open' : ''}`}
    >
      {/* CỘT TRÁI: ĐIỀU KHIỂN 2 CHIỀU GỌN PHẲNG */}
      <aside className="sidebar">
        <div className="sidebar-top">
          <header className="brand">
            <h1 className="brand-name">Mark 5</h1>
            <span className="brand-lang">2 chiều Việt ↔ Anh</span>
          </header>

          {/* Nhóm 1: Chiều Tôi nói -> Khách nghe */}
          <div className="section-group">
            <span className="group-title">Tôi nói → Khách nghe</span>

            <div className="field">
              <div className="field-row">
                <label className="label" htmlFor="mic-select">
                  Micro của tôi
                </label>
                <button
                  type="button"
                  className="plain-link"
                  onClick={() => void refreshDevices(true)}
                >
                  Làm mới
                </button>
              </div>

              <StudioSelect
                id="mic-select"
                ariaLabel="Chọn micro của tôi"
                value={selectedMicId}
                options={micOptions}
                onChange={(val) => void handleMyMicChange(val)}
              />

              <div className="meter" aria-label="Độ lớn tiếng micro">
                <div className="meter-track">
                  <div className="meter-bar" style={{ width: `${myMeterPercent}%` }} />
                </div>
                <div className="meter-row">
                  <span className={micClosed ? 'is-muted' : ''}>
                    {fileProgress
                      ? 'Đang phát từ file ghi âm'
                      : isMuted
                        ? 'Đã tắt mic · gửi im lặng'
                        : micClosed
                          ? `Giữ ${talkKeyLabel} để nói`
                        : 'Độ lớn tiếng tôi nói'}
                  </span>
                  <span className="meter-num">{myMeterPercent}%</span>
                </div>
              </div>
            </div>

            <div className="field">
              <label className="label" htmlFor="speaker-select">
                Thiết bị phát cho khách (Anh)
              </label>
              <StudioSelect
                id="speaker-select"
                ariaLabel="Chọn thiết bị phát cho khách"
                value={clientSpeakerId}
                options={clientSpeakerOptions}
                onChange={(val) => void handleClientSpeakerChange(val)}
              />
              {!reachesClient ? (
                <span className="hint warn">
                  Đây không phải mic ảo nên chỉ bạn nghe được. Gọi khách thì chọn CABLE Input, và chọn
                  CABLE Output làm micro trong Zoom/Meet/Teams.
                </span>
              ) : null}
            </div>

            <div className="field">
              <label className="label" htmlFor="voice-select">
                Giọng tiếng Anh
              </label>
              <StudioSelect
                id="voice-select"
                ariaLabel="Chọn giọng tiếng Anh"
                value={voiceName}
                options={[
                  ...VOICE_OPTIONS.map((v) => ({ value: v, label: v })),
                  { value: OWN_VOICE, label: 'Bắt chước giọng của tôi' },
                ]}
                onChange={(val) => void handleVoiceChange(val as VoiceName)}
              />
              {voiceName === OWN_VOICE ? (
                <span className="hint">Giọng có thể thay đổi sau khi bạn ngừng nói lâu.</span>
              ) : null}
            </div>
          </div>

          {/* Nhóm 2: Chiều Khách nói -> Tôi đọc / nghe */}
          <div className="section-group">
            <span className="group-title">Khách nói → Tôi hiểu</span>

            <div className="field">
              <div className="field-row">
                <label className="label" htmlFor="client-source-select">
                  Nguồn tiếng khách
                </label>
                {desktop ? (
                  <button type="button" className="plain-link" onClick={() => setPickingSource(true)}>
                    Xem app đang phát
                  </button>
                ) : null}
              </div>
              <StudioSelect
                id="client-source-select"
                ariaLabel="Chọn nguồn âm thanh của khách"
                value={clientInputSource}
                options={clientSourceOptions}
                onChange={(val) => void handleClientInputChange(val)}
                onOpen={() => void refreshAudioApps()}
              />
              {clientAppExe && isRunning && !clientAppOpen ? (
                <span className="hint warn">
                  Chưa thấy {clientAppName} đang mở. Khi bạn mở lên, Mark 5 sẽ tự nghe.
                </span>
              ) : clientSourceHint ? (
                <span className="hint">{clientSourceHint}</span>
              ) : null}

              {loopbackHearsItself ? (
                <span className="hint warn">
                  Loa mặc định của Windows đang là mic ảo. Đổi loa mặc định về tai nghe để nghe được khách.
                </span>
              ) : null}

              {clientListeningEnabled ? (
                <div className="meter" aria-label="Độ lớn tiếng khách">
                  <div className="meter-track">
                    <div
                      className="meter-bar neutral"
                      style={{ width: `${clientMeterPercent}%` }}
                    />
                  </div>
                  <div className="meter-row">
                    <span>Độ lớn tiếng khách</span>
                    <span className="meter-num">{clientMeterPercent}%</span>
                  </div>
                </div>
              ) : null}
            </div>

            {clientListeningEnabled ? (
              <>
                <div
                  className="check-row"
                  role="switch"
                  aria-checked={speakVietnameseToMe}
                  tabIndex={0}
                  onClick={() => setSpeakVietnameseToMe((v) => !v)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSpeakVietnameseToMe((v) => !v);
                    }
                  }}
                >
                  <span className="check-label">Đọc tiếng Việt ra tai nghe</span>
                  <span className={`switch ${speakVietnameseToMe ? 'on' : ''}`} />
                </div>

                {speakVietnameseToMe ? (
                  <div className="field">
                    <label className="label" htmlFor="my-headphone-select">
                      Tai nghe của tôi
                    </label>
                    <StudioSelect
                      id="my-headphone-select"
                      ariaLabel="Chọn tai nghe của tôi"
                      value={myHeadphoneId}
                      options={headphoneOptions}
                      onChange={(val) => void handleMyHeadphoneChange(val)}
                    />
                    {isVirtualDevice(labelOf(speakers, myHeadphoneId)) ? (
                      <span className="hint warn">
                        Đây là đường tiếng sang khách nên khách sẽ nghe cả giọng tiếng Việt. Hãy chọn loa
                        hoặc tai nghe của bạn.
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>

          <div className="section-group">
            <span className="group-title">Cuộc gọi</span>
            <div className="field">
              <label className="label" htmlFor="context-input">
                Bối cảnh cuộc gọi
              </label>
              <textarea
                id="context-input"
                className="words-input"
                rows={3}
                maxLength={1000}
                placeholder={'Tôi làm website, khách là Sarah.\n"Máy" là máy tính.'}
                value={prefs.context}
                onChange={(e) => updatePrefs({ context: e.target.value })}
                spellCheck={false}
              />
              <span className="hint">
                {isRunning
                  ? 'Đang gọi: nội dung vừa sửa áp dụng từ lần bắt đầu sau.'
                  : 'Công việc, người gọi, từ dễ hiểu nhầm. Nhớ sửa lại khi gọi khách khác.'}
              </span>
            </div>
            {desktop ? (
              <>
                <SwitchRow
                  label="Ẩn khi chia sẻ màn hình"
                  hint="Khách không thấy Mark 5, và ảnh chụp màn hình cũng không có."
                  checked={hiddenFromCapture}
                  onChange={(on) => {
                    setHiddenFromCapture(on);
                    void desktop?.setHiddenFromCapture(on);
                  }}
                />
                <SwitchRow
                  label="Ghi âm cuộc gọi"
                  hint={
                    prefs.recordCalls
                      ? 'Hãy báo khách trước khi ghi âm. File chỉ lưu trên máy này.'
                      : 'Cần bật để nghe lại và tách người nói.'
                  }
                  checked={prefs.recordCalls}
                  onChange={(recordCalls) => updatePrefs({ recordCalls })}
                />
              </>
            ) : null}
            <SwitchRow
              label="Tự ghi chú trong lúc gọi"
              checked={prefs.liveNotes}
              onChange={(liveNotes) => updatePrefs({ liveNotes })}
            />
            {desktop ? (
              <div className="field">
                <span className="label">Phím giữ để nói</span>
                <StudioSelect
                  ariaLabel="Chọn phím để nói"
                  value={prefs.talkKey}
                  options={TALK_KEYS.filter((k) => k.value !== prefs.peekKey)}
                  onChange={(talkKey) => updatePrefs({ talkKey })}
                />
              </div>
            ) : null}
            {desktop ? (
              <div className="field">
                <span className="label">Phím giữ để hiện Mark 5</span>
                <StudioSelect
                  ariaLabel="Chọn phím để hiện Mark 5"
                  value={prefs.peekKey}
                  options={PEEK_KEYS.filter((k) => k.value !== prefs.talkKey)}
                  onChange={(peekKey) => updatePrefs({ peekKey })}
                />
                <span className="hint">
                  Giữ để xem nhanh ở 1/4 bên trái, thả ra là ẩn. Alt + Tab để mở hẳn.
                </span>
              </div>
            ) : null}
            <div className="field">
              <label className="label" htmlFor="words-input">
                Tên riêng và từ hay nghe nhầm
              </label>
              <textarea
                id="words-input"
                className="words-input"
                rows={3}
                placeholder={'Nguyễn Hà\nMác phai = Mark 5'}
                value={prefs.words}
                onChange={(e) => updatePrefs({ words: e.target.value })}
                spellCheck={false}
              />
              <span className="hint">
                Mỗi dòng một tên, hoặc "nghe nhầm = viết đúng". Giọng dịch áp dụng từ lần bắt đầu sau.
              </span>
            </div>
          </div>

          {/* Khóa API */}
          <div className="section-group">
            <div className="field">
              <div className="field-row">
                <label className="label" htmlFor="api-key-input">
                  Gemini API Key
                </label>
                {ENV_API_KEY && apiKey === ENV_API_KEY ? (
                  <span className="hint">.env</span>
                ) : null}
              </div>
              <div className="key-box">
                <input
                  id="api-key-input"
                  type={showApiKey ? 'text' : 'password'}
                  className="key-input"
                  placeholder="Nhập khóa API..."
                  value={apiKey}
                  onChange={(e) => handleApiKeyChange(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="key-eye"
                  onClick={() => setShowApiKey((v) => !v)}
                  aria-label={showApiKey ? 'Ẩn khóa API' : 'Hiện khóa API'}
                >
                  {showApiKey ? <EyeSlash size={15} /> : <Eye size={15} />}
                </button>
              </div>
              <button
                type="button"
                className="btn-small"
                onClick={() => void handleCheckKey()}
                disabled={!apiKey.trim() || isRunning || keyCheck === 'checking'}
                title={isRunning ? 'Dừng dịch rồi mới kiểm tra được' : undefined}
              >
                {keyCheck === 'checking' ? 'Đang kiểm tra...' : 'Kiểm tra key'}
              </button>
              <span
                className={`hint key-result ${keyCheck && keyCheck !== 'checking' ? (keyCheck.ok ? 'ok' : 'bad') : ''}`}
                role="status"
              >
                {keyCheck && keyCheck !== 'checking' ? keyCheck.message : ''}
              </span>
            </div>
            {update.state ? (
              <VersionRow state={update.state} isRunning={isRunning} onCheck={update.check} />
            ) : null}
          </div>
        </div>

        {/* Cụm nút thao tác ở đáy cột trái */}
        <div className="actions">
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            hidden
            onChange={(e) => void handleTestFileSelected(e)}
          />

          {fileProgress ? (
            <div className="file-status">
              <span className="file-status-text" title={fileProgress.fileName}>
                {fileProgress.trailingSilence
                  ? `Đang dịch nốt: ${fileProgress.fileName}`
                  : `${fileProgress.fileName} (${Math.floor(fileProgress.currentSec)}s/${Math.ceil(fileProgress.totalSec)}s)`}
              </span>
              <button type="button" className="plain-link" onClick={handleStopTestFile}>
                Dừng thử
              </button>
            </div>
          ) : fileFinishedWaiting ? (
            <div className="file-status">
              <span className="file-status-text">Đã phát xong file ghi âm</span>
            </div>
          ) : null}

          <button
            type="button"
            className={`btn-start ${isRunning ? 'running' : ''}`}
            onClick={toggleRun}
            title={runTitle}
          >
            {isRunning ? (
              <>
                <Stop size={15} weight="fill" />
                <span>Dừng</span>
                {runHotkey ? <kbd className="key-hint run-key">{runHotkey}</kbd> : null}
              </>
            ) : (
              <>
                <Play size={14} weight="fill" />
                <span>Bắt đầu dịch</span>
                {runHotkey ? <kbd className="key-hint run-key">{runHotkey}</kbd> : null}
              </>
            )}
          </button>

          <button
            type="button"
            className={`btn-mute ${isMuted ? 'muted' : ''}`}
            onClick={toggleMute}
            aria-pressed={isMuted}
            title={hotkey ? `${hotkey} ở mọi cửa sổ, hoặc M khi đang mở Mark 5` : 'Phím tắt M'}
          >
            <span className="btn-mute-left">
              {isMuted ? <MicrophoneSlash size={15} /> : <Microphone size={15} />}
              <span>{isMuted ? 'Bật mic' : 'Tắt mic'}</span>
            </span>
            <kbd className="key-hint">{hotkey || 'M'}</kbd>
          </button>

          {holdToTalkSwitch}

          <button type="button" className="btn-file" onClick={handlePickTestFile}>
            <FileAudio size={15} />
            <span>Thử bằng file ghi âm</span>
          </button>
        </div>
      </aside>

      {/* CỘT PHẢI: TRẠNG THÁI + HỘI THOẠI 2 CỘT TÁCH RÕ TÔI NÓI / KHÁCH NÓI */}
      <main className="main">
        <header className="topbar" aria-live="polite">
          <div className="status-left">
            <span className={`status-dot ${status.tone}`} aria-hidden="true" />
            <h2 className={`status-text ${status.tone}`}>{status.text}</h2>
          </div>

          <div className="topbar-right">
            <span className={`conn-text ${sessionStatus.phase === 'connected' ? 'connected' : ''}`}>
              {connectionText}
            </span>
            {isCompact ? (
              <button
                type="button"
                className="topbar-action"
                onClick={() => setSettingsOpen((v) => !v)}
              >
                {settingsOpen ? 'Đóng cài đặt' : 'Cài đặt'}
              </button>
            ) : (
              <button
                type="button"
                className="topbar-action"
                onClick={() => setRailChoice(railHidden ? 'shown' : 'hidden')}
              >
                {railHidden ? 'Cài đặt' : 'Ẩn cài đặt'}
              </button>
            )}
            {desktop ? (
              <button
                type="button"
                className="topbar-action"
                onClick={() => void toggleCompact(!compact)}
              >
                {compact ? 'Mở rộng' : 'Thu gọn'}
              </button>
            ) : null}
          </div>
        </header>

        <nav className="tabs" aria-label="Phần nội dung">
          {TABS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className={`tab ${tab === value ? 'active' : ''}`}
              aria-current={tab === value ? 'page' : undefined}
              onClick={() => setTab(value)}
            >
              {label}
              {value === 'notes' && aiBusy ? <span className="tab-busy" aria-label="đang xử lý" /> : null}
            </button>
          ))}
          <div className="tabs-actions">
            {tab !== 'history' && shown.turns.length > 0 ? (
              <ExportMenu onExport={(format) => void handleExport(format)} />
            ) : null}
            {turns.length > 0 && !viewing ? (
              <button type="button" className="topbar-action" onClick={startNewConversation}>
                Cuộc mới
              </button>
            ) : null}
            {turns.length === 0 && !viewing && !isRunning && tab === 'talk' ? (
              <button type="button" className="topbar-action" onClick={() => setShowSample((v) => !v)}>
                {showSample ? 'Ẩn mẫu' : 'Xem mẫu'}
              </button>
            ) : null}
          </div>
        </nav>

        {viewing && tab !== 'history' ? (
          <div className="viewing-strip">
            <span>
              Đang xem cuộc gọi cũ, {new Date(viewing.startedAt).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })}
            </span>
            <button type="button" className="plain-link" onClick={() => void openCall(conversation.id)}>
              Về cuộc hiện tại
            </button>
          </div>
        ) : null}

        {update.state && !isRunning ? (
          <UpdateNotice
            state={update.state}
            justUpdated={update.justUpdated}
            onInstall={update.install}
            onHideNews={update.hideNews}
          />
        ) : null}

        {missedCalls.length > 0 ? (
          <div className="error-strip warn" role="status">
            <div className="error-title">Có thể bạn chọn nhầm nguồn tiếng khách.</div>
            <div className="error-desc">
              Cuộc gọi đang mở ở {missedCallNames}, nhưng Mark 5 chỉ nghe {clientAppName}. Đổi "Nguồn tiếng
              khách" thành {missedCalls.map((a) => `"Chỉ ${a.name}"`).join(' hoặc ')}.
            </div>
            <button type="button" className="plain-link" onClick={() => setPickingSource(true)}>
              Chọn lại
            </button>
          </div>
        ) : null}

        {(['app', 'me', 'client', 'ai'] as const).map((scope) => {
          const info = scope === 'ai' && tab === 'history' ? null : errors[scope];
          return info ? (
            <div key={scope} className="error-strip" role="alert">
              <div className="error-title">
                {scope === 'client' ? `Chiều khách nói: ${info.title}` : info.title}
              </div>
              <div className="error-desc">{info.action}</div>
            </div>
          ) : null;
        })}

        {tab === 'talk' ? (
          <>
        {/* Tiêu đề 2 cột hội thoại theo NGƯỜI NÓI */}
        <div className="dialogue-head" aria-hidden="true">
          <div className="dialogue-col-title me">
            <span>Tôi nói</span>
            <span className="dialogue-col-sub">Việt → Anh</span>
          </div>
          <div className="dialogue-col-title">
            <span>Khách nói</span>
            <span className={`dialogue-col-sub ${clientStatus === 'connected' ? 'live' : ''}`}>
              {clientColumnText}
            </span>
          </div>
        </div>

        <div ref={dialogueBodyRef} className="dialogue-body" onScroll={handleScroll}>
          {displayTurns.length === 0 ? (
            <div className="dialogue-empty">
              <p className="empty-headline">Chưa có hội thoại nào</p>
              <p className="empty-sub">
                Câu bạn nói tiếng Việt sẽ hiện ở cột bên trái (kèm tiếng Anh khách nghe). Câu khách
                phản hồi tiếng Anh sẽ hiện ở cột bên phải (kèm bản dịch tiếng Việt cho bạn).
              </p>
            </div>
          ) : (
            <DialogueView
              turns={displayTurns}
              people={shown.people}
              highlightId={highlightId}
              playingId={playingId}
              canPlay={(turn) => !!desktop && !!recordingFor(shown, turn)}
              onPlay={(turn) => void togglePlay(turn)}
            />
          )}
        </div>
          </>
        ) : tab === 'notes' ? (
          <NotesPanel
            call={shown}
            busy={aiBusy}
            hasNewTurns={shown.turns.length > (shown.notes?.covered ?? 0)}
            onWrite={rewriteNotes}
            onSeparate={() => void runAi('people', viewing ?? conversationRef.current)}
            onChange={(notes) => void patchCall(shown.id, (c) => ({ ...c, notes }))}
            onRenamePerson={(index, name) =>
              void patchCall(shown.id, (c) => ({
                ...c,
                people: c.people?.map((old, i) => (i === index ? name : old)),
              }))
            }
            onJump={jumpToTurn}
          />
        ) : (
          <HistoryPanel
            currentId={conversation.id}
            onOpen={(id) => void openCall(id)}
            onError={reportStorageError}
          />
        )}

        <footer className="footer">
          <div className="footer-left">
            <span className="metric">
              <span>Thời gian</span>
              <span className="metric-val">{formatDuration(elapsedSeconds)}</span>
            </span>
            <span className="metric">
              <span>Độ trễ</span>
              <span className={`metric-val ${latencyMs !== null ? 'live' : ''}`}>
                {latencyMs !== null ? `${(latencyMs / 1000).toFixed(1).replace('.', ',')} giây` : '—'}
              </span>
            </span>
          </div>
          <span className="footer-note">Chỉ phát tiếng Anh cho khách · Khóa tiếng Việt gốc</span>
        </footer>

        {isCompact || railHidden ? (
          <div className="control-bar">
            {holdToTalkSwitch}
            <button
              type="button"
              className={`btn-mute ${isMuted ? 'muted' : ''}`}
              onClick={toggleMute}
              aria-pressed={isMuted}
            >
              <span className="btn-mute-left">
                {isMuted ? <MicrophoneSlash size={15} /> : <Microphone size={15} />}
                <span>{isMuted ? 'Bật mic' : 'Tắt mic'}</span>
              </span>
            </button>
            <button
              type="button"
              className={`btn-start ${isRunning ? 'running' : ''}`}
              onClick={toggleRun}
            title={runTitle}
            >
              {isRunning ? <Stop size={15} weight="fill" /> : <Play size={14} weight="fill" />}
              <span>{isRunning ? 'Dừng' : 'Bắt đầu dịch'}</span>
            </button>
          </div>
        ) : null}
      </main>

      {pickingSource ? (
        <SourcePicker
          chosenExe={clientAppExe}
          onClose={() => setPickingSource(false)}
          onPick={(exe, name) => {
            setPickingSource(false);
            void handleClientInputChange(appSourceId(exe), name);
            void refreshAudioApps();
          }}
        />
      ) : null}
    </div>
  );
}
