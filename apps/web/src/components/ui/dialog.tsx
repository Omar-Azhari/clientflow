'use client';

import { X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from './button';
import { Field, FormError, Textarea } from './field';

/**
 * Modal and drawer built on the native <dialog> element: showModal() gives
 * focus containment, an inert background and Escape-to-close for free.
 * Focus returns to the element that opened it.
 */
function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      returnFocus.current = document.activeElement as HTMLElement | null;
      el.showModal();
    } else if (!open && el.open) {
      el.close();
      returnFocus.current?.focus?.();
    }
  }, [open]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    el.addEventListener('cancel', onCancel);
    return () => el.removeEventListener('cancel', onCancel);
  }, [onClose]);
  const onBackdrop = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === ref.current) onClose();
  };
  return { ref, onBackdrop };
}

interface DialogShellProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** Render as a form so Enter submits and the footer buttons can be type=submit. */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  labelledBy?: string;
}

function Shell({
  kind,
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  wide,
  onSubmit,
}: DialogShellProps & { kind: 'modal' | 'drawer' }) {
  const { ref, onBackdrop } = useDialog(open, onClose);
  const titleId = useRef(`dlg-${Math.random().toString(36).slice(2, 8)}`).current;
  const inner = (
    <>
      <header className="dialog-head">
        <div>
          <h2 id={titleId}>{title}</h2>
          {subtitle ? <div className="sub">{subtitle}</div> : null}
        </div>
        <Button variant="ghost" size="small" icon={<X />} label="Close" onClick={onClose} />
      </header>
      <div className="dialog-body">{children}</div>
      {footer ? <footer className="dialog-foot">{footer}</footer> : null}
    </>
  );
  return (
    <dialog
      ref={ref}
      className={`${kind}${wide ? ' wide' : ''}`}
      aria-labelledby={titleId}
      onMouseDown={onBackdrop}
    >
      {open ? (
        onSubmit ? (
          <form
            className="dialog-inner"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              onSubmit(e);
            }}
          >
            {inner}
          </form>
        ) : (
          <div className="dialog-inner">{inner}</div>
        )
      ) : null}
    </dialog>
  );
}

export function Modal(props: DialogShellProps) {
  return <Shell kind="modal" {...props} />;
}

export function Drawer(props: DialogShellProps) {
  return <Shell kind="drawer" {...props} />;
}

interface ConfirmProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void | Promise<void>;
  title: string;
  /** What happens, in plain words, including anything that cannot be undone. */
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  error?: { message: string; requestId?: string } | null;
  /** Ask for a reason (recorded in the audit log). */
  reason?: { label: string; required?: boolean; placeholder?: string; minLength?: number };
}

/** Confirmation for destructive or irreversible actions. */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel,
  danger,
  busy,
  error,
  reason,
}: ConfirmProps) {
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setText('');
      setTouched(false);
    }
  }, [open]);
  const min = reason?.minLength ?? (reason?.required ? 1 : 0);
  const invalid = Boolean(reason?.required) && text.trim().length < min;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      onSubmit={() => {
        setTouched(true);
        if (invalid) return;
        void onConfirm(text.trim());
      }}
      footer={
        <>
          <Button onClick={onClose}>Keep as is</Button>
          <Button type="submit" variant={danger ? 'danger-solid' : 'primary'} busy={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="ink-2">{body}</div>
        {reason ? (
          <Field
            label={reason.label}
            optional={!reason.required}
            error={
              touched && invalid ? `Enter a reason${min > 1 ? ` (at least ${min} characters)` : ''}.` : null
            }
          >
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={reason.placeholder}
              rows={3}
              autoFocus
              maxLength={500}
            />
          </Field>
        ) : null}
        <FormError error={error} />
      </div>
    </Modal>
  );
}
