import { AppWindow, X } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { type AppWindows, desktop, type MeteredApp } from '../lib/desktop';
import { isCallApp } from '../lib/deviceNotes';

interface SourcePickerProps {
  /** Tên file của chương trình đang chọn; rỗng nếu đang nghe nguồn khác. */
  chosenExe: string;
  onPick: (exe: string, name: string) => void;
  onClose: () => void;
}

const SOUND_LEVEL = 0.002;
const SOUND_HOLD_MS = 1500; // nghỉ giữa hai câu thì vẫn coi là đang phát

/** Tiếng nói thường ở mức nhỏ, nên kéo giãn đoạn đầu cho dễ thấy. */
const barWidth = (level: number) => `${Math.round(Math.min(1, Math.sqrt(level) * 1.4) * 100)}%`;

/** Chọn chương trình họp bằng hình và thanh tiếng, chỉ lấy tiếng chứ không chia sẻ màn hình. */
export function SourcePicker({ chosenExe, onPick, onClose }: SourcePickerProps) {
  const [windows, setWindows] = useState<AppWindows[] | null>(null);
  const [apps, setApps] = useState<MeteredApp[] | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  const heardAt = useRef(new Map<string, number>());
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
    void desktop?.listAppWindows().then(setWindows, () => setWindows([]));
    const off = desktop?.onAppMeter((next) => {
      const now = Date.now();
      for (const app of next) if (app.level > SOUND_LEVEL) heardAt.current.set(app.exe, now);
      setApps(next);
    });
    void desktop?.watchAppMeter(true).catch(() => setApps([]));
    return () => {
      off?.();
      void desktop?.watchAppMeter(false);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isHeard = (exe: string) => Date.now() - (heardAt.current.get(exe) ?? 0) < SOUND_HOLD_MS;
  const windowsOf = (exe: string) => windows?.find((w) => w.exe === exe);
  const inCall = (app: MeteredApp) => app.usesMic && isCallApp(app.exe);
  const ready = apps !== null && windows !== null;
  const visible = ready
    ? apps.filter((a) => a.exe === chosenExe || a.usesMic || heardAt.current.has(a.exe) || windowsOf(a.exe))
    : [];

  // Xếp một lần khi mở, chương trình mới thì thêm vào cuối: ô không nhảy chỗ lúc sắp bấm
  const missing = visible.filter((a) => !order.includes(a.exe));
  useEffect(() => {
    if (missing.length === 0) return;
    const rank = (a: MeteredApp) => (inCall(a) ? 0 : isHeard(a.exe) ? 1 : isCallApp(a.exe) ? 2 : 3);
    setOrder((prev) => [...prev, ...[...missing].sort((a, b) => rank(a) - rank(b)).map((a) => a.exe)]);
  });
  const cards = order.flatMap((exe) => visible.find((a) => a.exe === exe) ?? []);

  return (
    <div className="picker-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} className="picker" role="dialog" aria-modal="true" aria-labelledby="picker-title" tabIndex={-1}>
        <div className="picker-head">
          <h2 id="picker-title">Khách đang nói ở đâu?</h2>
          <button type="button" className="picker-close" onClick={onClose} aria-label="Đóng">
            <X size={16} />
          </button>
        </div>
        <p className="hint">Chọn ô có thanh tiếng nhảy khi khách nói. Mark 5 chỉ nghe tiếng, không chia sẻ màn hình.</p>

        {!ready || (visible.length > 0 && cards.length === 0) ? (
          <p className="picker-empty">Đang tìm chương trình...</p>
        ) : cards.length === 0 ? (
          <p className="picker-empty">Chưa thấy chương trình nào. Mở phòng họp trước, ô của nó sẽ hiện ở đây.</p>
        ) : (
          <div className="picker-grid">
            {cards.map((app) => {
              const found = windowsOf(app.exe);
              const more = (found?.titles.length ?? 0) - 1;
              const heard = isHeard(app.exe);
              return (
                <button
                  key={app.exe}
                  type="button"
                  className={`picker-card ${app.exe === chosenExe ? 'chosen' : ''}`}
                  aria-pressed={app.exe === chosenExe}
                  onClick={() => onPick(app.exe, app.name)}
                >
                  <span className="picker-picture">
                    {found?.picture ? <img src={found.picture} alt="" /> : <AppWindow size={30} weight="light" />}
                  </span>
                  <span className="picker-name">
                    {found?.icon ? <img src={found.icon} alt="" /> : null}
                    <span>{app.name}</span>
                  </span>
                  <span className="picker-title" title={found?.titles.join('\n')}>
                    {found ? found.titles[0] : 'Đang thu nhỏ hoặc chạy ngầm'}
                    {more > 0 ? ` (và ${more} cửa sổ khác)` : ''}
                  </span>
                  <span className="meter-track">
                    <span className="meter-bar picker-bar" style={{ width: barWidth(app.level) }} />
                  </span>
                  <span className={`picker-state ${inCall(app) || heard ? 'live' : ''}`}>
                    {inCall(app)
                      ? `Đang có cuộc gọi${heard ? ', đang phát tiếng' : ''}`
                      : heard
                        ? 'Đang phát tiếng'
                        : 'Đang im lặng'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
