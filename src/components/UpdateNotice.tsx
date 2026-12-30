import { useState } from 'react';
import currentNotes from '../../release-notes.md?raw';
import type { UpdateState } from '../lib/desktop';

const lines = (notes: string) =>
  notes
    .split('\n')
    .map((line) => line.replace(/^\s*-\s*/, '').trim())
    .filter(Boolean);

function Notes({ text }: { text: string }) {
  const items = lines(text);
  return items.length > 0 ? (
    <ul className="update-notes">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  ) : null;
}

interface UpdateNoticeProps {
  state: UpdateState;
  justUpdated: boolean;
  onInstall: () => void;
  onHideNews: () => void;
}

/** Báo có bản mới đã tải xong, hoặc kể những gì vừa đổi sau khi cập nhật. */
export function UpdateNotice({ state, justUpdated, onInstall, onHideNews }: UpdateNoticeProps) {
  const [later, setLater] = useState('');
  const [installing, setInstalling] = useState(false);

  if (state.phase === 'ready' && later !== state.version) {
    return (
      <div className="error-strip update" role="status">
        <div className="error-title">Có bản mới {state.version}</div>
        <Notes text={state.notes} />
        <div className="error-desc">Mark 5 sẽ đóng rồi tự mở lại. Nếu để sau, app tự cập nhật khi bạn tắt nó.</div>
        <div className="update-actions">
          <button
            type="button"
            className="btn-small"
            disabled={installing}
            onClick={() => {
              setInstalling(true);
              onInstall();
            }}
          >
            {installing ? 'Đang cập nhật...' : 'Cập nhật ngay'}
          </button>
          <button type="button" className="plain-link" onClick={() => setLater(state.version)}>
            Để sau
          </button>
        </div>
      </div>
    );
  }

  return justUpdated ? (
    <div className="error-strip update" role="status">
      <div className="error-title">Đã cập nhật lên bản {state.current}</div>
      <Notes text={currentNotes} />
      <button type="button" className="plain-link" onClick={onHideNews}>
        Đã xem
      </button>
    </div>
  ) : null;
}

const PHASE_TEXT: Record<UpdateState['phase'], string> = {
  off: 'Bản chạy thử, không tự cập nhật.',
  idle: 'Tự cập nhật khi có bản mới.',
  checking: 'Đang kiểm tra...',
  downloading: 'Đang tải bản mới...',
  ready: 'Đã tải xong bản mới, tắt app là tự cập nhật.',
  latest: 'Bạn đang dùng bản mới nhất.',
  refused: 'Bản trên mạng không đúng chữ ký của chủ app nên Mark 5 không nhận.',
  error: 'Chưa kiểm tra được. Xem lại mạng rồi thử lại.',
};

/** Dòng phiên bản ở cuối phần cài đặt. */
export function VersionRow({
  state,
  isRunning,
  onCheck,
}: {
  state: UpdateState;
  isRunning: boolean;
  onCheck: () => void;
}) {
  const waiting = state.phase === 'checking' || state.phase === 'downloading';
  return (
    <div className="field version-row">
      <div className="field-row">
        <span className="label">Mark 5 {state.current}</span>
        {state.phase !== 'off' && state.phase !== 'ready' ? (
          <button
            type="button"
            className="plain-link"
            onClick={onCheck}
            disabled={waiting || isRunning}
            title={isRunning ? 'Dừng dịch rồi mới kiểm tra được' : undefined}
          >
            Kiểm tra cập nhật
          </button>
        ) : null}
      </div>
      <span className={`hint ${state.phase === 'refused' ? 'warn' : ''}`} role="status">
        {PHASE_TEXT[state.phase]}
      </span>
    </div>
  );
}
