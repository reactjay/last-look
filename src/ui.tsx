import { useEffect, useState, type ReactNode } from 'react';
import { stroopsToXlm } from '../shared/encoding.ts';

// ── Routing ────────────────────────────────────────────────────────────────
export function useHashRoute(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [parts, setParts] = useState(read);
  useEffect(() => {
    const f = () => {
      setParts(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return parts;
}
export const go = (path: string) => {
  window.location.hash = path;
};

// ── Icons (1.5px stroke, 16px) ─────────────────────────────────────────────
const paths = {
  lock: 'M5 7V5a3 3 0 0 1 6 0v2M4 7h8v7H4z',
  eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  globe: 'M8 14.5A6.5 6.5 0 1 0 8 1.5a6.5 6.5 0 0 0 0 13zM1.5 8h13M8 1.5c1.8 1.9 2.5 4 2.5 6.5S9.8 12.6 8 14.5C6.2 12.6 5.5 10.5 5.5 8S6.2 3.4 8 1.5z',
  check: 'M3.5 8.5l3 3 6-7',
  x: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3v10M3 8h10',
  copy: 'M5.5 5.5V3h7.5v7.5h-2.5M3 5.5h7.5V13H3z',
  link: 'M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1',
  key: 'M10 6.5a3 3 0 1 1-2.1 5.1L3 16.5M8 9l-5.5 5.5M4.5 13l1.5 1.5',
  shield: 'M8 1.5l5.5 2v4c0 3.5-2.5 6-5.5 7-3-1-5.5-3.5-5.5-7v-4z',
  send: 'M14 2L7 9M14 2l-4.5 12-2.5-5-5-2.5z',
  download: 'M8 2v8.5M4.5 7L8 10.5 11.5 7M2.5 13.5h11',
  upload: 'M8 11V2.5M4.5 6L8 2.5 11.5 6M2.5 13.5h11',
  arrowRight: 'M3 8h10M9 4l4 4-4 4',
  arrowLeft: 'M13 8H3M7 4L3 8l4 4',
  wallet: 'M2.5 4.5h11v8h-11zM2.5 6.5h11M10.5 9.5h1',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 9h6l.5-9',
  file: 'M4 1.5h5.5l3 3V14.5H4zM9.5 1.5v3h3',
  fingerprint: 'M5 13c1-1.5 1.5-3.2 1.5-5a1.5 1.5 0 0 1 3 0c0 2.4-.6 4.6-1.8 6.5M3.3 11c.5-1 .7-2 .7-3a4 4 0 0 1 8 0c0 1.3-.1 2.6-.4 3.8M2.3 6A6 6 0 0 1 13.9 6',
} as const;
export type IconName = keyof typeof paths;
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}

// ── Values ─────────────────────────────────────────────────────────────────
export const Xlm = ({ v }: { v: string | bigint }) => (
  <span className="num">
    {stroopsToXlm(v)} <span className="unit">XLM</span>
  </span>
);

export function Hash({ v, href, n = 6 }: { v?: string; href?: string; n?: number }) {
  if (!v) return <span className="muted">—</span>;
  const short = v.length > n * 2 + 1 ? `${v.slice(0, n)}…${v.slice(-n)}` : v;
  return href ? (
    <a className="mono" href={href} target="_blank" rel="noreferrer" title={v}>
      {short}
    </a>
  ) : (
    <span className="mono muted" title={v}>
      {short}
    </span>
  );
}

export function Sealed() {
  return (
    <span className="sealed">
      <Icon name="lock" size={12} /> hidden
    </span>
  );
}

// ── Controls ───────────────────────────────────────────────────────────────
type Variant = 'primary' | 'secondary' | 'ghost';
export function Button({
  variant = 'secondary',
  size,
  icon,
  children,
  block,
  ...rest
}: { variant?: Variant; size?: 'sm' | 'lg'; icon?: IconName; block?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={`btn btn-${variant} ${size ? `btn-${size}` : ''} ${block ? 'btn-block' : ''}`} {...rest}>
      {icon && <Icon name={icon} size={size === 'sm' ? 14 : 16} />}
      {children}
    </button>
  );
}

export function Copy({ text, label = 'Copy', size = 'sm', variant = 'secondary' }: { text: string; label?: string; size?: 'sm'; variant?: Variant }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant={variant}
      size={size}
      icon={done ? 'check' : 'copy'}
      onClick={async (e) => {
        e.stopPropagation();
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? 'Copied' : label}
    </Button>
  );
}

export function Badge({ tone = 'gray', icon, children }: { tone?: 'green' | 'amber' | 'red' | 'brand' | 'gray'; icon?: IconName; children: ReactNode }) {
  return (
    <span className={`badge badge-${tone}`}>
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: 'executing' | 'complete' | 'failed' }) {
  return status === 'complete' ? <Badge tone="green">Sent</Badge> : status === 'failed' ? <Badge tone="red">Failed</Badge> : <Badge tone="brand">Processing</Badge>;
}

export function Modal({ title, sub, children, footer, onClose }: { title: string; sub?: ReactNode; children: ReactNode; footer: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal>
        <div className="modal-head">
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot">{footer}</div>
      </div>
    </div>
  );
}

export function Stepper({ steps, at }: { steps: string[]; at: number }) {
  return (
    <div className="stepper">
      {steps.map((s, i) => (
        <div key={s} className="row" style={{ gap: 8 }}>
          {i > 0 && <span className="step-line" />}
          <span className={`step ${i === at ? 'on' : i < at ? 'done' : ''}`}>
            <span className="n">{i < at ? <Icon name="check" size={12} /> : i + 1}</span>
            {s}
          </span>
        </div>
      ))}
    </div>
  );
}

// ── Hooks / utils ──────────────────────────────────────────────────────────
export function useAsync() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

export function download(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function Err({ e }: { e?: string | null }) {
  return e ? <p className="err">{e}</p> : null;
}

export function Logo() {
  return (
    <a href="#/" className="logo">
      <span className="logo-mark">
        <Icon name="eye" size={15} />
      </span>
      Last Look
    </a>
  );
}
