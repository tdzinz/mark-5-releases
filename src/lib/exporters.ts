import type { Conversation, DialogueTurn } from './conversation';
import { sourceOf, speakerName } from './conversation';
import { desktop } from './desktop';
import type { WordList } from './prefs';

export type ExportFormat = 'docx' | 'md' | 'srt' | 'txt';

export const EXPORT_FORMATS: { value: ExportFormat; label: string }[] = [
  { value: 'docx', label: 'Word (.docx)' },
  { value: 'md', label: 'Markdown (.md)' },
  { value: 'srt', label: 'Phụ đề (.srt)' },
  { value: 'txt', label: 'Văn bản (.txt)' },
];

const WHO = { me: 'Tôi', client: 'Khách', unknown: 'Chưa rõ ai' };
const dateOf = (call: Conversation) => new Date(call.startedAt).toLocaleString('vi-VN');
const timeOf = (turn: DialogueTurn) => new Date(turn.startedAt).toLocaleTimeString('vi-VN');

/** Câu đã sửa của từng câu gốc, để câu không đổi thì giữ nguyên và không phải vẽ lại. */
const fixedTurns = new WeakMap<DialogueTurn, { fix: WordList['fix']; turn: DialogueTurn }>();

function fixTurn(turn: DialogueTurn, fix: WordList['fix']): DialogueTurn {
  const known = fixedTurns.get(turn);
  if (known?.fix === fix) return known.turn;
  const fixed = {
    ...turn,
    sourceText: fix(turn.sourceText),
    sourceInterim: fix(turn.sourceInterim),
    translatedText: fix(turn.translatedText),
  };
  fixedTurns.set(turn, { fix, turn: fixed });
  return fixed;
}

/** Sửa các từ hay bị nghe nhầm trước khi hiện, lưu hoặc xuất. */
export function withFixedWords(call: Conversation, fix: WordList['fix']): Conversation {
  return { ...call, turns: call.turns.map((turn) => fixTurn(turn, fix)) };
}

interface NoteSection {
  heading: string;
  text?: string;
  items?: string[];
}

/** Ghi chú thành từng mục có tiêu đề, dùng chung cho mọi định dạng. */
function noteSections({ notes }: Conversation): NoteSection[] {
  if (!notes) return [];
  const sections: NoteSection[] = [
    { heading: 'Tóm tắt', text: notes.summary },
    ...notes.topics.map((topic) => ({ heading: topic.title, items: topic.points })),
    { heading: 'Đã chốt', items: notes.decisions.map((d) => d.text) },
    {
      heading: 'Việc cần làm',
      items: notes.todos.map(
        (t) => `${t.done ? '(xong) ' : ''}${WHO[t.who]}: ${t.text}${t.due ? ` (hạn: ${t.due})` : ''}`
      ),
    },
    { heading: 'Tên và thuật ngữ', items: notes.terms.map((t) => `${t.name}: ${t.note}`) },
  ];
  return sections.filter((section) => section.text || section.items?.length);
}

export function toText(call: Conversation): string {
  const lines = [`Mark 5 - Cuộc gọi ${dateOf(call)}`, ''];
  if (call.notes) lines.push(call.notes.title, '');
  for (const { heading, text, items } of noteSections(call)) {
    lines.push(heading.toUpperCase());
    if (text) lines.push(text);
    lines.push(...(items ?? []).map((item) => `- ${item}`), '');
  }
  for (const turn of call.turns) {
    lines.push(
      `[${timeOf(turn)}] ${speakerName(turn, call.people)}: ${sourceOf(turn)}`,
      `    ${turn.speaker === 'me' ? 'Tiếng Anh' : 'Tiếng Việt'}: ${turn.translatedText.trim()}`,
      ''
    );
  }
  return lines.join('\r\n');
}

export function toMarkdown(call: Conversation): string {
  const lines = [`# ${call.notes?.title || 'Cuộc gọi'}`, '', `Thời gian: ${dateOf(call)}`, ''];
  for (const { heading, text, items } of noteSections(call)) {
    lines.push(`## ${heading}`, '');
    if (text) lines.push(text, '');
    if (items) lines.push(...items.map((item) => `- ${item}`), '');
  }
  lines.push('## Lời thoại', '');
  for (const turn of call.turns) {
    lines.push(
      `**${speakerName(turn, call.people)}** (${timeOf(turn)}): ${sourceOf(turn)}  `,
      `*${turn.translatedText.trim()}*`,
      ''
    );
  }
  return lines.join('\n');
}

const srtTime = (ms: number) => new Date(Math.max(0, ms)).toISOString().slice(11, 23).replace('.', ',');

export function toSrt(call: Conversation): string {
  const turns = call.turns
    .filter((turn) => sourceOf(turn) || turn.translatedText)
    .sort((a, b) => a.startedAt - b.startedAt);
  const zero = call.recordings?.[0]?.startedAt ?? turns[0]?.startedAt ?? 0;
  return turns
    .map((turn, i) => {
      const next = turns[i + 1]?.startedAt ?? Infinity;
      // Hai người nói chen nhau thì câu trước nhường chỗ, nhưng vẫn hiện ít nhất nửa giây
      const end = Math.max(
        turn.startedAt + 500,
        Math.min(next, Math.max(turn.updatedAt, turn.startedAt + 2000))
      );
      return [
        i + 1,
        `${srtTime(turn.startedAt - zero)} --> ${srtTime(end - zero)}`,
        `${speakerName(turn, call.people)}: ${sourceOf(turn)}`,
        turn.translatedText.trim(),
      ].join('\r\n');
    })
    .join('\r\n\r\n');
}

async function toDocx(call: Conversation): Promise<Blob> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import('docx');
  const children = [
    new Paragraph({ text: call.notes?.title || 'Cuộc gọi', heading: HeadingLevel.TITLE }),
    new Paragraph({ text: `Thời gian: ${dateOf(call)}`, spacing: { after: 200 } }),
  ];
  const heading = (text: string) =>
    new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { before: 240, after: 80 } });
  for (const section of noteSections(call)) {
    children.push(heading(section.heading));
    if (section.text) children.push(new Paragraph(section.text));
    for (const item of section.items ?? []) {
      children.push(new Paragraph({ text: item, bullet: { level: 0 } }));
    }
  }
  children.push(heading('Lời thoại'));
  for (const turn of call.turns) {
    children.push(
      new Paragraph({
        keepNext: true,
        children: [
          new TextRun({ text: `${speakerName(turn, call.people)} `, bold: true }),
          new TextRun({ text: `(${timeOf(turn)}): `, color: '777777' }),
          new TextRun(sourceOf(turn)),
        ],
      }),
      new Paragraph({
        spacing: { after: 140 },
        children: [new TextRun({ text: turn.translatedText.trim(), italics: true })],
      })
    );
  }
  return Packer.toBlob(
    new Document({
      creator: 'Mark 5',
      styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
      sections: [{ children }],
    })
  );
}

/** Trả về false nếu người dùng bấm Hủy ở hộp chọn nơi lưu. */
export async function exportCall(call: Conversation, format: ExportFormat): Promise<boolean> {
  const blob =
    format === 'docx'
      ? await toDocx(call)
      : new Blob([
          // Notepad và trình phát video cũ cần dấu BOM để đọc đúng tiếng Việt
          format === 'md' ? '' : '\uFEFF',
          { md: toMarkdown, srt: toSrt, txt: toText }[format](call),
        ]);
  const name = `${call.notes?.title || 'Cuộc gọi'} ${call.id.slice(0, 10)}.${format}`;
  if (desktop) return desktop.saveExport(name, new Uint8Array(await blob.arrayBuffer()));

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
  return true;
}
