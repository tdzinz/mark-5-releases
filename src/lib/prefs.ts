export const TALK_KEYS = [
  { value: 'right-ctrl', label: 'Ctrl phải' },
  { value: 'right-alt', label: 'Alt phải' },
  { value: 'f8', label: 'F8' },
];

export const PEEK_KEYS = [
  { value: 'backquote', label: 'Phím ~ dưới Esc' },
  { value: 'f9', label: 'F9' },
  { value: 'f8', label: 'F8' },
  { value: '', label: 'Tắt' },
];

export interface Prefs {
  recordCalls: boolean;
  liveNotes: boolean;
  holdToTalk: boolean;
  talkKey: string;
  /** Giữ phím này để xem nhanh Mark 5 ở 1/4 bên trái màn hình. */
  peekKey: string;
  /** Mỗi dòng một tên riêng, hoặc "nghe nhầm = viết đúng". */
  words: string;
  /** Công việc, người gọi, từ dễ hiểu nhầm; gửi cho Gemini để dịch đúng ý. */
  context: string;
}

const STORAGE_KEY = 'mark5_prefs';
const DEFAULTS: Prefs = {
  recordCalls: false,
  liveNotes: true,
  holdToTalk: false,
  talkKey: 'right-ctrl',
  peekKey: 'backquote',
  words: '',
  context: '',
};

export function loadPrefs(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') };
  } catch {
    return DEFAULTS;
  }
}

export function savePrefs(prefs: Prefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Không lưu được thì lần sau dùng mặc định
  }
}

export interface WordList {
  names: string[];
  fix: (text: string) => string;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseWords(raw: string): WordList {
  const names = new Set<string>();
  const rules: { pattern: RegExp; right: string }[] = [];
  for (const line of raw.split('\n')) {
    const [left, right] = line.split('=').map((part) => part.trim());
    if (!left) continue;
    if (!right) {
      names.add(left);
      continue;
    }
    names.add(right);
    rules.push({
      // Chỉ thay nguyên từ: "an = Anne" không được đụng vào "bàn"
      pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(left)}(?![\\p{L}\\p{N}])`, 'giu'),
      right,
    });
  }
  return {
    names: [...names],
    fix: (text) => rules.reduce((out, { pattern, right }) => out.replace(pattern, () => right), text),
  };
}
