'use client';

import Link from 'next/link';
import { forwardRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-solid';
type Size = 'medium' | 'small';

function classes(variant: Variant, size: Size, iconOnly: boolean, extra?: string) {
  return [
    'btn',
    variant === 'secondary' ? '' : variant,
    size === 'small' ? 'small' : '',
    iconOnly ? 'icon' : '',
    extra ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  /** Shows a spinner, disables the button and announces the busy state. */
  busy?: boolean;
  /** Accessible label for icon-only buttons. */
  label?: string;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'medium',
    icon,
    busy,
    label,
    children,
    className,
    disabled,
    type = 'button',
    ...rest
  },
  ref,
) {
  const iconOnly = !children && Boolean(icon);
  return (
    <button
      ref={ref}
      type={type}
      className={classes(variant, size, iconOnly, className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      aria-label={iconOnly ? label : undefined}
      title={iconOnly ? label : rest.title}
      {...rest}
    >
      {busy ? <span className="spinner" aria-hidden /> : icon}
      {children}
    </button>
  );
});

interface LinkButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  external?: boolean;
}

export function LinkButton({
  href,
  variant = 'secondary',
  size = 'medium',
  icon,
  children,
  className,
  external,
  ...rest
}: LinkButtonProps) {
  const cls = classes(variant, size, !children && Boolean(icon), className);
  if (external) {
    return (
      <a href={href} className={cls} target="_blank" rel="noopener noreferrer" {...rest}>
        {icon}
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={cls} {...rest}>
      {icon}
      {children}
    </Link>
  );
}
