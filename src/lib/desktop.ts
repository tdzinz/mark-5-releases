import type { Conversation } from './conversation';

export interface CallSummary {
  id: string;
  startedAt: number;
  endedAt: number;
  title: string;
  turnCount: number;
  hasNotes: boolean;
  hasRecording: boolean;
  /** Dòng khớp với từ đang tìm. */
  match: string;
}

export interface AudioApp {
  exe: string;
  name: string;
  /** Đang mở mic, thường là đang trong cuộc gọi. */
  usesMic: boolean;
}

/** Một chương trình kèm độ lớn tiếng đang phát, 0..1. */
export interface MeteredApp extends AudioApp {
  level: number;
}

export interface AppWindows {
  exe: string;
  titles: string[];
  /** Hình thu nhỏ và biểu tượng dạng data URL; rỗng nếu không lấy được. */
  picture: string;
  icon: string;
}

export type AppAudioEvent =
  | { type: 'sound'; bytes: Uint8Array }
  /** Số tiến trình của chương trình đang được nghe; 0 là chương trình chưa mở. */
  | { type: 'open'; count: number }
  /** Mọi chương trình đang mở mic, kể cả chương trình không được nghe. */
  | { type: 'mic'; apps: AudioApp[] }
  | { type: 'end' };

export interface UpdateState {
  /** off: bản chạy thử, không tự cập nhật; refused: chữ ký không khớp nên không nhận. */
  phase: 'off' | 'idle' | 'checking' | 'downloading' | 'ready' | 'latest' | 'refused' | 'error';
  current: string;
  /** Bản mới đang tải hoặc đã tải xong. */
  version: string;
  notes: string;
}

export type BadgeState = 'off' | 'waiting' | 'on' | 'error';

/** Cầu nối tới lớp Electron. Chạy bằng trình duyệt thì `desktop` là undefined. */
export interface Mark5Desktop {
  loadKey(): Promise<string>;
  saveKey(key: string): Promise<void>;
  saveCall(id: string, call: Conversation, text: string): Promise<void>;
  listCalls(query: string): Promise<CallSummary[]>;
  readCall(id: string): Promise<Conversation>;
  /** Chuyển mọi file của cuộc gọi vào Thùng rác của Windows. */
  trashCall(id: string): Promise<void>;
  openCallFolder(): Promise<void>;
  appendRecording(name: string, bytes: Uint8Array): Promise<void>;
  readRecording(name: string): Promise<Uint8Array<ArrayBuffer>>;
  /** Hỏi nơi lưu rồi ghi file; trả về false nếu người dùng bấm Hủy. */
  saveExport(name: string, bytes: Uint8Array): Promise<boolean>;
  isHiddenFromCapture(): Promise<boolean>;
  setHiddenFromCapture(hidden: boolean): Promise<void>;
  /** Theo dõi một phím ở mọi cửa sổ; rỗng để ngừng. */
  watchTalkKey(name: string): Promise<void>;
  onTalkKey(callback: (held: boolean) => void): () => void;
  /** Giữ phím này để hiện Mark 5 ở 1/4 bên trái, thả ra thì ẩn; rỗng để tắt. */
  watchPeekKey(name: string): Promise<void>;
  listAppWindows(): Promise<AppWindows[]>;
  /** Đo tiếng của mọi chương trình, chỉ bật khi bảng chọn đang mở. */
  watchAppMeter(on: boolean): Promise<void>;
  onAppMeter(callback: (apps: MeteredApp[]) => void): () => void;
  /** Các chương trình đang mở có thể chọn để nghe riêng. */
  listAudioApps(): Promise<AudioApp[]>;
  /** Trả về mã của lần nghe, dùng để dừng và để nhận đúng gói tiếng. */
  startAppAudio(exe: string): Promise<number>;
  stopAppAudio(id: number): Promise<void>;
  onAppAudio(callback: (id: number, event: AppAudioEvent) => void): () => void;
  getUpdate(): Promise<UpdateState>;
  /** Kiểm tra ngay; đang dịch thì đợi tới khi dừng. */
  checkUpdate(): Promise<UpdateState>;
  /** Đóng app, cài bản đã tải rồi mở lại; false nếu đang dịch hoặc chưa tải xong. */
  installUpdate(): Promise<boolean>;
  onUpdate(callback: (state: UpdateState) => void): () => void;
  setCompact(on: boolean): Promise<void>;
  /** Thêm một dòng vào nhật ký kết nối. */
  writeLog(line: string): Promise<void>;
  /** Phím tắt mic dùng được ở mọi cửa sổ; rỗng nếu không đăng ký được. */
  getHotkey(): Promise<string>;
  /** Phím tắt Bắt đầu / Dừng ở mọi cửa sổ; bấm thì cửa sổ nhận sự kiện 'mark5-toggle-run'. */
  getRunHotkey(): Promise<string>;
  /** Chấm trạng thái ở góc màn hình. */
  setBadge(state: BadgeState): Promise<void>;
  onToggleMute(callback: () => void): () => void;
}

declare global {
  interface Window {
    mark5?: Mark5Desktop;
  }
}

export const desktop = window.mark5;
