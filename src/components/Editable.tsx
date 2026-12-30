interface EditableProps {
  value: string;
  label: string;
  className?: string;
  onChange: (value: string) => void;
}

/** Bấm vào chữ để sửa; Enter hoặc bấm ra ngoài để lưu, Esc để bỏ. */
export function Editable({ value, label, className = '', onChange }: EditableProps) {
  return (
    <span
      key={value}
      className={`editable ${className}`}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      role="textbox"
      tabIndex={0}
      aria-label={label}
      spellCheck={false}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.currentTarget.textContent = value;
        if (event.key === 'Escape' || event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={(event) => {
        const next = event.currentTarget.textContent?.trim() ?? '';
        if (next && next !== value) onChange(next);
        else event.currentTarget.textContent = value;
      }}
    >
      {value}
    </span>
  );
}
