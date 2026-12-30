import type { CallNotes, Conversation } from '../lib/conversation';
import { Editable } from './Editable';

export type AiTask = 'notes' | 'people';

interface NotesPanelProps {
  call: Conversation;
  busy: AiTask | null;
  hasNewTurns: boolean;
  onWrite: () => void;
  onSeparate: () => void;
  onChange: (notes: CallNotes) => void;
  onRenamePerson: (index: number, name: string) => void;
  onJump: (turnId: string) => void;
}

const WHO = { me: 'Tôi', client: 'Khách', unknown: 'Chưa rõ' };
const replaceAt = <T,>(items: T[], index: number, item: T) => items.map((old, i) => (i === index ? item : old));

export function NotesPanel({
  call,
  busy,
  hasNewTurns,
  onWrite,
  onSeparate,
  onChange,
  onRenamePerson,
  onJump,
}: NotesPanelProps) {
  const { notes, people } = call;
  const hasClientAudio = !!call.recordings?.some((r) => r.role === 'client');
  const edit = (changes: Partial<CallNotes>) => {
    if (notes) onChange({ ...notes, ...changes, edited: true });
  };
  const source = (turnId?: string) =>
    turnId ? (
      <button type="button" className="plain-link" onClick={() => onJump(turnId)}>
        Xem câu gốc
      </button>
    ) : null;

  const actions = (
    <div className="notes-actions">
      <button type="button" className="btn-small" onClick={onWrite} disabled={busy !== null || call.turns.length === 0}>
        {busy === 'notes' ? 'Đang viết...' : notes ? 'Viết lại ghi chú' : 'Viết ghi chú'}
      </button>
      {hasClientAudio ? (
        <button type="button" className="btn-small" onClick={onSeparate} disabled={busy !== null}>
          {busy === 'people' ? 'Đang nghe bản ghi...' : 'Tách người nói'}
        </button>
      ) : null}
      {notes && hasNewTurns ? <span className="hint">Có câu mới chưa đưa vào ghi chú</span> : null}
    </div>
  );

  const peopleSection = people?.length ? (
    <section>
      <h3>Phía khách</h3>
      <ul className="notes-people">
        {people.map((name, i) => (
          <li key={i}>
            <Editable
              value={name || `Khách ${i + 1}`}
              label={`Tên khách ${i + 1}`}
              onChange={(value) => onRenamePerson(i, value)}
            />
          </li>
        ))}
      </ul>
    </section>
  ) : null;

  if (!notes) {
    return (
      <div className="notes">
        <div className="notes-empty">
          <p className="empty-headline">Chưa có ghi chú</p>
          <p className="empty-sub">
            {call.turns.length === 0
              ? 'Khi có hội thoại, Mark 5 sẽ tóm tắt, ghi điều đã chốt và việc cần làm ở đây.'
              : 'Bấm để tóm tắt cuộc gọi, ghi điều đã chốt và việc cần làm.'}
          </p>
        </div>
        {actions}
        {peopleSection}
      </div>
    );
  }

  return (
    <div className="notes">
      <h2>
        <Editable value={notes.title} label="Tiêu đề" onChange={(title) => edit({ title })} />
      </h2>
      <p>
        <Editable value={notes.summary} label="Tóm tắt" onChange={(summary) => edit({ summary })} />
      </p>
      {actions}

      {notes.todos.length > 0 ? (
        <section>
          <h3>Việc cần làm</h3>
          <ul className="notes-list">
            {notes.todos.map((todo, i) => (
              <li key={i} className={todo.done ? 'done' : ''}>
                <input
                  type="checkbox"
                  checked={!!todo.done}
                  aria-label={`Đã xong: ${todo.text}`}
                  onChange={() => edit({ todos: replaceAt(notes.todos, i, { ...todo, done: !todo.done }) })}
                />
                <div>
                  <Editable
                    value={todo.text}
                    label="Việc cần làm"
                    onChange={(text) => edit({ todos: replaceAt(notes.todos, i, { ...todo, text }) })}
                  />
                  <span className="notes-meta">
                    {WHO[todo.who]}
                    {todo.due ? `, hạn ${todo.due}` : ''} {source(todo.turnId)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {notes.decisions.length > 0 ? (
        <section>
          <h3>Đã chốt</h3>
          <ul className="notes-list">
            {notes.decisions.map((decision, i) => (
              <li key={i}>
                <div>
                  <Editable
                    value={decision.text}
                    label="Điều đã chốt"
                    onChange={(text) =>
                      edit({ decisions: replaceAt(notes.decisions, i, { ...decision, text }) })
                    }
                  />
                  <span className="notes-meta">{source(decision.turnId)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {notes.topics.map((topic, i) => (
        <section key={i}>
          <h3>{topic.title}</h3>
          <ul className="notes-points">
            {topic.points.map((point, j) => (
              <li key={j}>
                <Editable
                  value={point}
                  label="Ý chính"
                  onChange={(value) =>
                    edit({
                      topics: replaceAt(notes.topics, i, {
                        ...topic,
                        points: replaceAt(topic.points, j, value),
                      }),
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </section>
      ))}

      {peopleSection}

      {notes.terms.length > 0 ? (
        <section>
          <h3>Tên và thuật ngữ</h3>
          <dl className="notes-terms">
            {notes.terms.map((term, i) => (
              <div key={i}>
                <dt>{term.name}</dt>
                <dd>{term.note}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </div>
  );
}
