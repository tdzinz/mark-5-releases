import { CaretUpDown, Check } from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  /** Chú thích ngay dưới tên: dùng để làm gì, nên hay đừng chọn. */
  note?: string;
  tone?: 'good' | 'bad';
}

interface StudioSelectProps {
  id?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  /** Gọi khi mở danh sách, để làm mới các lựa chọn. */
  onOpen?: () => void;
  ariaLabel?: string;
}

export function StudioSelect({
  id,
  value,
  options,
  onChange,
  onOpen,
  ariaLabel,
}: StudioSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const selected = options.find((opt) => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`select-root ${open ? 'open' : ''}`}>
      <button
        id={id}
        type="button"
        className="select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-label={ariaLabel}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        <span className="select-value">{selected?.label ?? ''}</span>
        <CaretUpDown size={13} weight="regular" className="select-caret" aria-hidden="true" />
      </button>

      {open ? (
        <ul id={listboxId} role="listbox" className="select-menu" aria-label={ariaLabel}>
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <li key={opt.value} role="option" aria-selected={isSelected}>
                <button
                  type="button"
                  className={`select-option ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                >
                  <span className="select-option-text">
                    <span className="select-option-label" title={opt.label}>
                      {opt.label}
                    </span>
                    {opt.note ? (
                      <span className={`select-option-note ${opt.tone ?? ''}`}>{opt.note}</span>
                    ) : null}
                  </span>
                  {isSelected ? <Check size={13} weight="bold" className="select-check" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
