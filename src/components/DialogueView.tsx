import { Pause, Play } from '@phosphor-icons/react';
import { memo, useCallback, useLayoutEffect, useRef } from 'react';
import { type DialogueTurn, sourceOf, speakerName } from '../lib/conversation';

interface DialogueViewProps {
  turns: DialogueTurn[];
  people?: string[];
  highlightId: string;
  playingId: string;
  canPlay: (turn: DialogueTurn) => boolean;
  onPlay: (turn: DialogueTurn) => void;
}

interface TurnRowProps {
  turn: DialogueTurn;
  name: string;
  highlighted: boolean;
  playing: boolean;
  playable: boolean;
  onPlay: (turn: DialogueTurn) => void;
}

/** Cuộc gọi dài có hàng nghìn câu: chỉ vẽ lại câu vừa thay đổi. */
const TurnRow = memo(function TurnRow({
  turn,
  name,
  highlighted,
  playing,
  playable,
  onPlay,
}: TurnRowProps) {
  const isMe = turn.speaker === 'me';
  const translated = turn.translatedText.trim();
  const empty = <div className={`dialogue-cell empty-cell ${isMe ? '' : 'me-cell'}`} aria-hidden="true" />;
  return (
    <div id={`turn-${turn.id}`} className={`dialogue-row ${highlighted ? 'highlight' : ''}`}>
      {isMe ? null : empty}
      <div
        className={`dialogue-cell ${isMe ? 'me-cell' : ''} ${
          turn.finalized ? '' : isMe ? 'active-me' : 'active-client'
        }`}
      >
        <span className={`cell-who ${turn.person ? 'named' : ''}`}>{name}</span>
        <p className="line-source">
          {sourceOf(turn) || (isMe ? 'Đang nghe tiếng Việt...' : 'Đang nghe khách nói...')}
        </p>
        <p className="line-translated">
          {translated || (
            <span className="line-pending">
              {turn.finalized
                ? `Không có bản dịch: câu đã là ${isMe ? 'tiếng Anh' : 'tiếng Việt'}, hoặc bị ngắt giữa chừng.`
                : `Đang dịch sang ${isMe ? 'tiếng Anh' : 'tiếng Việt'}...`}
            </span>
          )}
        </p>
        {playable ? (
          <button
            type="button"
            className={`cell-play ${playing ? 'playing' : ''}`}
            onClick={() => onPlay(turn)}
            aria-label={playing ? 'Dừng nghe lại' : 'Nghe lại từ câu này'}
            title={playing ? 'Dừng' : 'Nghe lại từ câu này'}
          >
            {playing ? <Pause size={13} weight="fill" /> : <Play size={13} weight="fill" />}
          </button>
        ) : null}
      </div>
      {isMe ? empty : null}
    </div>
  );
});

export function DialogueView({
  turns,
  people,
  highlightId,
  playingId,
  canPlay,
  onPlay,
}: DialogueViewProps) {
  // Giữ một hàm bấm cố định để các câu cũ không phải vẽ lại
  const onPlayRef = useRef(onPlay);
  useLayoutEffect(() => {
    onPlayRef.current = onPlay;
  });
  const play = useCallback((turn: DialogueTurn) => onPlayRef.current(turn), []);
  return turns.map((turn) => (
    <TurnRow
      key={turn.id}
      turn={turn}
      name={speakerName(turn, people)}
      highlighted={highlightId === turn.id}
      playing={playingId === turn.id}
      playable={canPlay(turn)}
      onPlay={play}
    />
  ));
}
