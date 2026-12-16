import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@openscrum/shared';
import i18next from 'i18next';
import { ChevronDown, CircleAlert } from 'lucide-react';
import { useEffect, useId, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

// OpenSCRUM's own building blocks, made from the shadcn/ui components in
// components/ui. Pages use these so that forms, errors and confirmations look
// and behave the same everywhere.

/**
 * The raw OpenSCRUM geometric mark ("Open Cadence"): two interlocking open
 * arches forming an architectural O/S split by a 45° reveal seam. Uses
 * `currentColor` so it adapts to dark, light and any organisation accent.
 */
export function LogoMark({ className = 'size-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 32 32"
      fill="none"
      className={cn('shrink-0', className)}
    >
      <path
        fill="currentColor"
        d="M27 4a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1H9.5a1.3 1.3 0 0 0-1.3 1.3v3.1a1.3 1.3 0 0 0 1.3 1.3h6.4l-4.2 4.2H9.5A5.5 5.5 0 0 1 4 12.6V9.5A5.5 5.5 0 0 1 9.5 4H27Z"
      />
      <path
        fill="currentColor"
        d="M5 28a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1h17.5a1.3 1.3 0 0 0 1.3-1.3v-3.1a1.3 1.3 0 0 0-1.3-1.3h-6.4l4.2-4.2h2.2a5.5 5.5 0 0 1 5.5 5.5v3.1a5.5 5.5 0 0 1-5.5 5.5H5Z"
      />
    </svg>
  );
}

const logoSizes = {
  sm: { tile: 'size-6 rounded-md', mark: 'size-4' },
  md: { tile: 'size-8 rounded-md', mark: 'size-5' },
  lg: { tile: 'size-10 rounded-lg', mark: 'size-6' },
} as const;

/** The OpenSCRUM mark tile: the Open Cadence glyph in the organisation's accent colour. */
export function Logo({
  size = 'sm',
  className,
}: {
  size?: keyof typeof logoSizes;
  className?: string;
} = {}) {
  const dims = logoSizes[size];
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center bg-primary text-primary-foreground',
        dims.tile,
        className,
      )}
    >
      <LogoMark className={dims.mark} />
    </span>
  );
}

/** The OpenSCRUM horizontal lockup: mark tile beside the wordmark. */
export function Wordmark({
  size = 'sm',
  className,
}: {
  size?: keyof typeof logoSizes;
  className?: string;
} = {}) {
  return (
    <div
      className={cn(
        'flex items-center gap-2 font-semibold tracking-tight text-fg',
        size === 'lg' ? 'text-xl' : size === 'md' ? 'text-lg' : 'text-base',
        className,
      )}
    >
      <Logo size={size} />
      {/* i18n-ignore: the product's name */}
      OpenSCRUM
    </div>
  );
}

/** A page for someone who is not in the app yet: signing in, joining, and so on. */
export function AuthPage({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 px-4 py-12">
      <Wordmark />
      <Card className="w-full max-w-sm [--card-spacing:--spacing(6)]">
        <CardHeader>
          <PageTitle title={title} />
          <CardTitle className="text-xl">
            <h1>{title}</h1>
          </CardTitle>
          {description && (
            <CardDescription className="text-fg-secondary">{description}</CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-4">{children}</CardContent>
      </Card>
    </main>
  );
}

/**
 * Names the browser tab after the page, then the product, such as
 * "Settings · OpenSCRUM" (WCAG 2.4.2), so that a screen reader says where a
 * link led and tabs can be told apart. It goes beside each page's `<h1>`,
 * with the same words. Each page sets its own, so none is put back on leaving.
 */
export function PageTitle({ title }: { title: string }) {
  useEffect(() => {
    // i18n-ignore: the product's name
    document.title = title ? `${title} · OpenSCRUM` : 'OpenSCRUM';
  }, [title]);
  return null;
}

/** A heading and optional description at the top of a page inside the app. */
export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    // Top-aligned, so the title stays where it is on every page, whatever sits beside it.
    <div className="mb-10 flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
      <div className="space-y-1">
        <PageTitle title={title} />
        <h1 className="text-2xl font-semibold">{title}</h1>
        {description && <p className="max-w-prose text-fg-secondary">{description}</p>}
      </div>
      {children}
    </div>
  );
}

/**
 * Spacing between the parts of a page: tight inside a section, generous
 * between sections. Wrap a page's sections in this.
 */
export function Sections({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-hairline">{children}</div>;
}

/**
 * One part of a page: what it is on the left, the thing itself on the right.
 * On narrower screens the label sits above its content.
 */
export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-x-12 gap-y-4 py-10 first:pt-0 last:pb-0 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{title}</h2>
        {description && <p className="text-sm text-fg-muted">{description}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}


/** A labelled text input, with an optional hint underneath that is read out with the field. */
export function Field({
  label,
  hint,
  ...props
}: { label: string; hint?: ReactNode } & ComponentProps<'input'>) {
  const id = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-fg-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * A password field for choosing a new password, with how short it may be as
 * its hint. The lengths are the server's (`PASSWORD_MIN_LENGTH`), which
 * checks them as well.
 */
export function NewPasswordField({ label }: { label: string }) {
  const { t } = useTranslation();
  return (
    <Field
      label={label}
      name="password"
      type="password"
      autoComplete="new-password"
      minLength={PASSWORD_MIN_LENGTH}
      maxLength={PASSWORD_MAX_LENGTH}
      hint={t('passwordHint', { count: PASSWORD_MIN_LENGTH })}
      required
    />
  );
}

/** The messages for the reasons the server refuses a new password, by Better Auth's code for each. */
const NEW_PASSWORD_ERRORS: Record<string, () => string> = {
  PASSWORD_TOO_SHORT: () => i18next.t('passwordTooShort', { ns: 'common', count: PASSWORD_MIN_LENGTH }),
  PASSWORD_TOO_LONG: () => i18next.t('passwordTooLong', { ns: 'common', count: PASSWORD_MAX_LENGTH }),
  PASSWORD_COMPROMISED: () => i18next.t('passwordBreached', { ns: 'common' }),
};

/**
 * What to tell someone whose new password the server would not take, in the
 * language being shown: that it is too short or too long, or has been in a
 * data breach. Anything else, the server says in its own words.
 */
export const newPasswordError = (error: { code?: string; message?: string }) =>
  (error.code && NEW_PASSWORD_ERRORS[error.code]?.()) || error.message;

export function ErrorMessage({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/**
 * A form that runs `action` with its values. If the action returns a message
 * it is shown as an error; otherwise the form is cleared.
 */
export function Form({
  action,
  submitLabel,
  children,
  className = 'space-y-4',
}: {
  action: (values: Record<string, string>) => Promise<string | undefined | void>;
  submitLabel: string;
  children?: ReactNode;
  className?: string;
}) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  return (
    <form
      className={className}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
        setPending(true);
        const failure = (await action(values)) ?? undefined;
        setError(failure);
        setPending(false);
        if (!failure) form.reset();
      }}
    >
      {children}
      <ErrorMessage>{error}</ErrorMessage>
      <Button type="submit" loading={pending}>
        {submitLabel}
      </Button>
    </form>
  );
}

/**
 * A one-field form on a single row: a labelled input with its button beside
 * it. For quick additions that should not take the space of a full form. If
 * `action` returns a message it is shown as an error; otherwise the field is
 * cleared. `children` go under the row, for options that have a default.
 *
 * With `collapseOptions`, the options are folded away behind an "Options"
 * button, so that the form stays one row beside a page's title. They open by
 * themselves while the form cannot be sent (`disabled`) or a field in them
 * needs filling in, so nothing that stops the form is ever hidden.
 */
export function InlineForm({
  label,
  placeholder,
  submitLabel,
  action,
  className,
  disabled,
  collapseOptions,
  children,
}: {
  label: string;
  placeholder?: string;
  submitLabel: string;
  action: (value: string) => Promise<string | undefined | void>;
  className?: string;
  /** Stops the form being sent, for example while an option is not valid. */
  disabled?: boolean;
  collapseOptions?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const showOptions = !collapseOptions || optionsOpen || Boolean(disabled);

  return (
    <form
      className={cn('space-y-2', className)}
      // A required field among folded options could not be shown by the browser.
      onInvalidCapture={() => setOptionsOpen(true)}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const value = String(new FormData(form).get('value') ?? '');
        setPending(true);
        const failure = (await action(value)) ?? undefined;
        setError(failure);
        setPending(false);
        if (!failure) form.reset();
      }}
    >
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} name="value" className="min-w-0 flex-1" placeholder={placeholder} required />
        <Button type="submit" loading={pending} disabled={disabled}>
          {submitLabel}
        </Button>
      </div>
      {collapseOptions && children && (
        <button
          type="button"
          className="-ml-1 flex items-center gap-1 rounded-sm px-1 py-0.5 text-sm text-fg-muted transition-colors duration-100 hover:text-fg disabled:pointer-events-none disabled:[&>svg]:hidden pointer-coarse:min-h-10"
          aria-expanded={showOptions}
          aria-controls={`${id}-options`}
          // Cannot be folded while it holds what stops the form being sent.
          disabled={Boolean(disabled)}
          onClick={() => setOptionsOpen(!optionsOpen)}
        >
          {t('options')}
          <ChevronDown
            aria-hidden
            className={cn('size-4 transition-transform', showOptions && 'rotate-180')}
          />
        </button>
      )}
      {/* Kept in the page while folded, so what was chosen is not lost. */}
      <div id={`${id}-options`} hidden={!showOptions} className="space-y-2 empty:hidden">
        {children}
      </div>
      <ErrorMessage>{error}</ErrorMessage>
    </form>
  );
}

type Confirmation = {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  /** `destructive` makes the confirm button solid red: for deleting or removing something. */
  tone?: 'default' | 'destructive';
};

/**
 * Asks "are you sure?" before doing something that cannot be undone. `children`
 * is the control that opens it, and gets the focus back when it closes. `open`
 * and `onOpenChange` let the page decide whether that control opens it.
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  onConfirm,
  tone = 'default',
  open,
  onOpenChange,
  children,
}: Confirmation & {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactElement;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant={tone === 'destructive' ? 'danger' : 'default'}
            onClick={onConfirm}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A button that asks "are you sure?" before doing something that cannot be undone. */
export function ConfirmButton({
  title,
  description,
  confirmLabel,
  onConfirm,
  tone,
  children,
  ...button
}: Confirmation & ComponentProps<typeof Button>) {
  return (
    <ConfirmDialog
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      onConfirm={onConfirm}
      tone={tone}
    >
      <Button variant="ghost" size="sm" {...button}>
        {children}
      </Button>
    </ConfirmDialog>
  );
}

export { Button };

/** A thin line with a word in the middle, between two ways of doing the same thing. */
export function Divider({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-xs text-fg-muted">
      <span className="h-px flex-1 bg-hairline" />
      {children}
      <span className="h-px flex-1 bg-hairline" />
    </div>
  );
}
