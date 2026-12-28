'use client';

import { parseMoney, minorToDecimalString } from '@clientflow/shared';
import { CircleAlert } from 'lucide-react';
import {
  cloneElement,
  forwardRef,
  isValidElement,
  useEffect,
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';

interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  className?: string;
  /** The control; receives id, aria-describedby and aria-invalid. */
  children: ReactElement<Record<string, unknown>>;
}

export function Field({ label, hint, error, optional, className, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const control = isValidElement(children)
    ? cloneElement(children, {
        id: (children.props.id as string | undefined) ?? id,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
      })
    : children;
  return (
    <div className={['field', className].filter(Boolean).join(' ')}>
      <label htmlFor={(children.props.id as string | undefined) ?? id}>
        {label}
        {optional ? <span className="optional"> (optional)</span> : null}
      </label>
      {control}
      {hint && !error ? (
        <span className="hint" id={hintId}>
          {hint}
        </span>
      ) : null}
      {error ? (
        <span className="error" id={errorId} role="alert">
          <CircleAlert size={13} aria-hidden style={{ marginTop: 2, flex: 'none' }} />
          {error}
        </span>
      ) : null}
    </div>
  );
}

export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { small?: boolean }
>(function Input({ className, small, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={['input', small ? 'small' : '', className].filter(Boolean).join(' ')}
      {...rest}
    />
  );
});

export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & { small?: boolean }
>(function Select({ className, small, children, ...rest }, ref) {
  return (
    <select
      ref={ref}
      className={['select', small ? 'small' : '', className].filter(Boolean).join(' ')}
      {...rest}
    >
      {children}
    </select>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={['textarea', className].filter(Boolean).join(' ')} {...rest} />;
  },
);

export function Checkbox({
  label,
  hint,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="check">
      <input type="checkbox" {...rest} />
      <span>
        {label}
        {hint ? (
          <span
            className="hint"
            style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--ink-3)' }}
          >
            {hint}
          </span>
        ) : null}
      </span>
    </label>
  );
}

/**
 * Money entry in major units ("2,400.00") that reports minor units, parsed
 * without floating point. Invalid text is kept so the user can fix it.
 */
export function MoneyInput({
  value,
  onChange,
  currency,
  small,
  id,
  invalid,
  ...rest
}: {
  value: number | null;
  onChange: (minor: number | null) => void;
  currency: string;
  small?: boolean;
  id?: string;
  invalid?: boolean;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(value === null ? '' : minorToDecimalString(value, currency));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(value === null ? '' : minorToDecimalString(value, currency));
  }, [value, currency, focused]);
  const parsed = text.trim() === '' ? null : parseMoney(text, currency);
  const bad = invalid || (text.trim() !== '' && parsed === null);
  return (
    <input
      id={id}
      inputMode="decimal"
      autoComplete="off"
      className={['input', 'num', small ? 'small' : ''].filter(Boolean).join(' ')}
      value={text}
      aria-invalid={bad || undefined}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        if (parsed !== null) setText(minorToDecimalString(parsed, currency));
      }}
      onChange={(e) => {
        setText(e.target.value);
        const next = e.target.value.trim() === '' ? null : parseMoney(e.target.value, currency);
        if (next !== null || e.target.value.trim() === '') onChange(next);
      }}
      {...rest}
    />
  );
}

export function FormError({ error }: { error: { message: string; requestId?: string } | null | undefined }) {
  if (!error) return null;
  return (
    <div className="form-error" role="alert">
      <CircleAlert aria-hidden />
      <div>
        {error.message}
        {error.requestId ? <div className="request-id">Reference {error.requestId}</div> : null}
      </div>
    </div>
  );
}
