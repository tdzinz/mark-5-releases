interface SwitchRowProps {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function SwitchRow({ label, hint, checked, onChange }: SwitchRowProps) {
  return (
    <div className="switch-field">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        className="check-row"
        onClick={() => onChange(!checked)}
      >
        <span className="check-label">{label}</span>
        <span className={`switch ${checked ? 'on' : ''}`} />
      </button>
      {hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}
