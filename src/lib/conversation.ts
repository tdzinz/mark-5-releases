import type { SubtitleUpdateEvent } from './liveTranslateClient';

export type SpeakerRole = 'me' | 'client';

export interface DialogueTurn {
  id: string;
  speaker: SpeakerRole;
  sourceText: string;
  sourceInterim: string;
  translatedText: string;
  finalized: boolean;
  startedAt: number;
  updatedAt: number;
  /** Đã thấy máy chủ tự gửi khoảng trắng thì ghép nguyên văn, tránh tách đôi một từ. */
  sourceSpaced?: boolean;
  translatedSpaced?: boolean;
  /** Người thứ mấy phía khách, tính từ 1. Chỉ có sau khi tách người nói. */
  person?: number;
}

export interface CallNotes {
  title: string;
  summary: string;
  topics: { title: string; points: string[] }[];
  decisions: { text: string; turnId?: string }[];
  todos: { text: string; who: 'me' | 'client' | 'unknown'; due: string; turnId?: string; done?: boolean }[];
  terms: { name: string; note: string }[];
  /** Số câu đã đọc khi viết ghi chú. */
  covered: number;
  /** Người dùng đã sửa tay: không tự viết đè nữa. */
  edited?: boolean;
}

export interface Recording {
  role: SpeakerRole;
  file: string;
  startedAt: number;
}

export interface Conversation {
  id: string;
  startedAt: number;
  turns: DialogueTurn[];
  notes?: CallNotes;
  /** Tên từng người phía khách; ô trống thì hiện "Khách 1", "Khách 2". */
  people?: string[];
  recordings?: Recording[];
  /** Bối cảnh người dùng ghi cho cuộc này, để viết lại ghi chú sau vẫn đúng. */
  context?: string;
}

export function speakerName(turn: Pick<DialogueTurn, 'speaker' | 'person'>, people?: string[]): string {
  if (turn.speaker === 'me') return 'Tôi';
  if (!turn.person) return 'Khách';
  return people?.[turn.person - 1]?.trim() || `Khách ${turn.person}`;
}

export const sourceOf = (turn: DialogueTurn) =>
  [turn.sourceText, turn.sourceInterim].filter(Boolean).join(' ').trim();

/** Người nói nghỉ lâu hơn mức này thì câu tiếp theo sang dòng mới. */
const NEW_TURN_GAP_MS = 2500;

/** Máy dịch im lâu hơn mức này thì câu đó sẽ không có bản dịch nữa. */
const UNANSWERED_MS = 8000;

/** Bản dịch đến trễ trong khoảng này vẫn được ghép về đúng câu. */
const LATE_ANSWER_MS = 30_000;

const endsSentence = (text: string) => /[.!?…]["'”’)]*\s*$/.test(text);

export function joinTranscript(
  existing: string,
  incoming: string,
  spaced: boolean
): { text: string; spaced: boolean } {
  const nowSpaced = spaced || /^\s|\s$/.test(incoming);
  if (!existing) return { text: incoming.trimStart(), spaced: nowSpaced };
  const needsSpace =
    !nowSpaced && !!incoming && !/\s$/.test(existing) && !/^[.,!?;:)\]…]/.test(incoming);
  return { text: `${existing}${needsSpace ? ' ' : ''}${incoming}`, spaced: nowSpaced };
}

function finalize(turn: DialogueTurn): DialogueTurn {
  return {
    ...turn,
    sourceText: turn.sourceText || turn.sourceInterim,
    sourceInterim: '',
    finalized: true,
  };
}

export function finalizeAll(turns: DialogueTurn[]): DialogueTurn[] {
  return turns.some((t) => !t.finalized)
    ? turns.map((t) => (t.finalized ? t : finalize(t)))
    : turns;
}

/** Khép các câu chờ dịch quá lâu, để lời nói sau đó sang dòng mới thay vì dính vào câu cũ. */
export function finalizeUnanswered(turns: DialogueTurn[], now: number): DialogueTurn[] {
  const waitedTooLong = (t: DialogueTurn) =>
    !t.finalized && !t.translatedText.trim() && now - t.updatedAt > UNANSWERED_MS;
  return turns.some(waitedTooLong) ? turns.map((t) => (waitedTooLong(t) ? finalize(t) : t)) : turns;
}

/** Ghép một mẩu phụ đề vào hội thoại. Hàm thuần, không sửa mảng cũ. */
export function applySubtitle(
  turns: DialogueTurn[],
  speaker: SpeakerRole,
  event: SubtitleUpdateEvent,
  now: number
): DialogueTurn[] {
  const next = [...turns];
  let index = next.findLastIndex((t) => t.speaker === speaker && !t.finalized);

  if (event.type === 'turn-complete') {
    if (index === -1) return turns;
    next[index] = finalize(next[index]);
    return next;
  }
  if (!event.text) return turns;

  if (index === -1 && event.type === 'output') {
    const last = next.findLastIndex((t) => t.speaker === speaker);
    const waiting = last !== -1 && !next[last].translatedText.trim();
    if (waiting && now - next[last].updatedAt < LATE_ANSWER_MS) {
      next[last] = { ...next[last], finalized: false };
      index = last;
    }
  }

  if (index !== -1 && event.type !== 'output') {
    const open = next[index];
    const translated = open.translatedText.trim();
    const caughtUp = endsSentence(open.sourceText) && endsSentence(translated);
    if (translated && (caughtUp || now - open.updatedAt > NEW_TURN_GAP_MS)) {
      next[index] = finalize(open);
      index = -1;
    }
  }

  if (index === -1) {
    next.push({
      id: `${speaker}-${now}-${next.length}`,
      speaker,
      sourceText: '',
      sourceInterim: '',
      translatedText: '',
      finalized: false,
      startedAt: now,
      updatedAt: now,
    });
    index = next.length - 1;
  }

  const turn = { ...next[index], updatedAt: now };
  if (event.type === 'interim-input') {
    turn.sourceInterim = event.text;
  } else if (event.type === 'input') {
    const joined = joinTranscript(turn.sourceText, event.text, !!turn.sourceSpaced);
    turn.sourceText = joined.text;
    turn.sourceSpaced = joined.spaced;
    turn.sourceInterim = '';
  } else {
    const joined = joinTranscript(turn.translatedText, event.text, !!turn.translatedSpaced);
    turn.translatedText = joined.text;
    turn.translatedSpaced = joined.spaced;
  }
  next[index] = turn;
  return next;
}

export function newConversation(): Conversation {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const id = [
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`,
  ].join('_');
  return { id, startedAt: now.getTime(), turns: [] };
}

/** Cuộc trống hoặc đã nghỉ quá 30 phút thì lần bấm Bắt đầu sau sẽ mở cuộc mới. */
export function isStale({ turns }: Conversation): boolean {
  const last = turns.at(-1);
  return !last || Date.now() - last.updatedAt > 30 * 60 * 1000;
}

const STORAGE_KEY = 'mark5_conversation';

export function loadConversation(): Conversation {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Conversation | null;
    if (saved?.id && Array.isArray(saved.turns)) return { ...saved, turns: finalizeAll(saved.turns) };
  } catch {
    // Dữ liệu cũ hỏng thì bắt đầu cuộc mới
  }
  return newConversation();
}

export function storeConversation(conversation: Conversation): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(conversation));
  } catch {
    // Hết chỗ lưu của trình duyệt: bản trên màn hình vẫn còn
  }
}
