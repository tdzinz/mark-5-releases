import { useEffect, useState } from 'react';
import { type CallSummary, desktop } from '../lib/desktop';

interface HistoryPanelProps {
  currentId: string;
  onOpen: (id: string) => void;
  onError: () => void;
}

function duration(call: CallSummary): string {
  const minutes = Math.round((call.endedAt - call.startedAt) / 60000);
  return minutes < 1 ? 'dưới 1 phút' : `${minutes} phút`;
}

export function HistoryPanel({ currentId, onOpen, onError }: HistoryPanelProps) {
  const [query, setQuery] = useState('');
  const [calls, setCalls] = useState<CallSummary[] | null>(null);

  useEffect(() => {
    let stale = false;
    const timer = window.setTimeout(
      () => {
        desktop
          ?.listCalls(query)
          .then((found) => {
            if (!stale) setCalls(found);
          })
          .catch(onError);
      },
      query ? 200 : 0
    );
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, onError]);

  const trash = async (call: CallSummary) => {
    if (!window.confirm(`Chuyển cuộc gọi "${call.title}" vào Thùng rác?`)) return;
    try {
      await desktop?.trashCall(call.id);
      setCalls((list) => list?.filter((c) => c.id !== call.id) ?? null);
    } catch {
      onError();
    }
  };

  return (
    <div className="history">
      <div className="history-top">
        <input
          type="search"
          className="key-input"
          placeholder="Tìm trong mọi cuộc gọi..."
          aria-label="Tìm trong mọi cuộc gọi"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" className="btn-small" onClick={() => void desktop?.openCallFolder()}>
          Mở thư mục
        </button>
      </div>
      {calls?.length === 0 ? (
        <p className="empty-sub history-none">
          {query ? `Không có cuộc gọi nào nhắc tới "${query}".` : 'Chưa có cuộc gọi nào được lưu.'}
        </p>
      ) : null}
      <ul className="history-list">
        {calls?.map((call) => (
          <li key={call.id}>
            <button type="button" className="history-open" onClick={() => onOpen(call.id)}>
              <span className="history-title">{call.title}</span>
              <span className="history-meta">
                {new Date(call.startedAt).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })}
                {`, ${duration(call)}, ${call.turnCount} câu`}
                {call.hasNotes ? ', có ghi chú' : ''}
                {call.hasRecording ? ', có ghi âm' : ''}
              </span>
              {call.match ? <span className="history-match">{call.match}</span> : null}
            </button>
            {call.id === currentId ? (
              <span className="hint">Cuộc hiện tại</span>
            ) : (
              <button type="button" className="plain-link" onClick={() => void trash(call)}>
                Xóa
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
