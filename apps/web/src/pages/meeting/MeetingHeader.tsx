import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Check,
  Copy,
  Ellipsis,
  LoaderCircle,
  Lock,
  LockOpen,
  Minimize2,
  Pencil,
  Presentation,
  Share2,
  Trash2,
  UserCheck,
  type LucideIcon,
} from 'lucide-react';
import { useContext, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { MeetingBar, type Crumb } from '@/components/MeetingBar';
import type { MeetingType } from '@/components/meeting-types';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, errorMessage } from '../../api.ts';
import { OrganisationContext } from '../../organisation.ts';
import { ErrorMessage, PageTitle } from '../../ui.tsx';
import { MeetingFacilitator, useHost, type HostedMeeting } from './MeetingFacilitator.tsx';
import { setPresenting, useLeavePresentingOnEscape, usePresenting } from './presenting.ts';
import { LG, MD, SM, useMediaQuery } from './useMediaQuery.ts';

/** The name of each kind of meeting's section, in the `shell` messages. */
const sectionNames: Record<MeetingType, string> = {
  planning: 'nav.planning',
  refinement: 'nav.refinement',
  'sprint-review': 'nav.sprintReviews',
  retrospective: 'nav.retrospectives',
  'health-check': 'nav.healthChecks',
  standup: 'nav.standups',
  capacity: 'nav.capacity',
};

/**
 * A link to copy: the link itself, selected when it is focused, and a Copy
 * button. Where the browser will not copy (a plain HTTP address that is not
 * localhost), the link is selected instead, to be copied by hand.
 */
export function CopyField({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation('meeting');
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<'yes' | 'by-hand'>();

  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <Input
          ref={field}
          readOnly
          value={value}
          aria-label={label}
          className="min-w-0 flex-1"
          onFocus={(event) => event.target.select()}
        />
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied('yes');
              setTimeout(() => setCopied(undefined), 2000);
            } catch {
              field.current?.select();
              setCopied('by-hand');
            }
          }}
        >
          {copied === 'yes' ? <Check /> : <Copy />}
          {copied === 'yes' ? t('summary.copied') : t('share.copy')}
        </Button>
      </div>
      {copied === 'by-hand' && (
        <p role="status" className="text-fg-muted">
          {t('share.copyByHand')}
        </p>
      )}
    </div>
  );
}

/**
 * How to bring people into a meeting: the link that opens it for anyone in
 * the organisation, and below it whatever else this kind of meeting has, such
 * as planning poker's guest link.
 */
function ShareDialog({
  open,
  onOpenChange,
  path,
  isPrivate = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  path: string;
  isPrivate?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation('meeting');
  const organisation = useContext(OrganisationContext)?.organisation.name;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('share.title')}</DialogTitle>
          <DialogDescription>
            {isPrivate
              ? t('share.teamMembers')
              : organisation
                ? t('share.members', { organisation })
                : t('share.membersAnonymous')}
          </DialogDescription>
        </DialogHeader>
        <CopyField value={`${location.origin}${path}`} label={t('share.memberLink')} />
        {children}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>{t('host.done')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Renames a meeting. */
function RenameDialog({
  open,
  onOpenChange,
  name,
  label,
  basePath,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  /** "Session", "Meeting" and so on. */
  label: string;
  basePath: string;
}) {
  const { t } = useTranslation('meeting');
  const id = useId();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        setError(undefined);
      }}
    >
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const value = String(new FormData(event.currentTarget).get('name') ?? '');
            setPending(true);
            const failure = await errorMessage(api('POST', `${basePath}/name`, { name: value }));
            setPending(false);
            setError(failure);
            if (!failure) onOpenChange(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('title.rename')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={id}>{t('title.nameLabel', { noun: label })}</Label>
            <Input id={id} name="name" defaultValue={name} maxLength={100} required autoFocus />
          </div>
          <ErrorMessage>{error}</ErrorMessage>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('cancel', { ns: 'common' })}
            </Button>
            <Button type="submit" loading={pending}>
              {t('title.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The meetings that have a presenter view. */
const presentable = new Set<MeetingType>(['planning', 'refinement', 'retrospective', 'health-check', 'standup']);

/** Something to do with a meeting: a button in the meeting bar where there is room, else in its menu. */
type BarAction = {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  /** For a switch, such as showing the summary. */
  pressed?: boolean;
  /** Whether it is a button in the bar or an item in the menu. */
  inBar: boolean;
  /** Draws it as a quiet button rather than an outlined one. */
  quiet?: boolean;
  /** A hint shown on hover, such as a key that does the same. */
  title?: string;
};

/**
 * The top of a live meeting's page, the same for every kind of meeting: the
 * meeting bar with where the meeting is, its name and its timer, and what
 * can be done with it. Who hosts it, its summary and Share are buttons where
 * the bar has room for them, and otherwise in its "…" menu, with renaming,
 * archiving and deleting, which are always there. A phone gets one compact
 * row: the meeting's name, the timer and the menu.
 *
 * Planning, refinement, retrospectives, health checks and stand-ups also
 * have Present, beside Share, which turns this device's presenter view on and
 * off (see usePresenting). Escape leaves it too.
 *
 * Renaming, archiving and deleting work for any meeting with the same routes
 * under `basePath`: POST `name`, `archive` and `restore`, and DELETE on the
 * path itself. The new state arrives over the meeting's WebSocket.
 */
export function MeetingHeader({
  type,
  meeting,
  basePath,
  noun,
  deleteDescription,
  list,
  status,
  host,
  summary,
  share,
  menuItems,
  actions,
  hideMenu = false,
  children,
}: {
  type: MeetingType;
  meeting: {
    name: string;
    /** An archived meeting is read-only, so it cannot be renamed. */
    archived: boolean;
    /** Whether the viewer may delete it. */
    canDelete: boolean;
    /** Whether only members of its team can see and join it. */
    isPrivate?: boolean;
    /** Whether the viewer may turn team-only privacy on or off. */
    canChangePrivacy?: boolean;
  };
  /** The meeting's API path, such as `/api/refinements/<id>`. */
  basePath: string;
  /** What to call the meeting in labels: "meeting" or "session". */
  noun: string;
  /** What deleting takes with it, for the confirmation. */
  deleteDescription: string;
  /**
   * The list of this kind of meeting: where the bar leads back to, by its
   * name in a menu ("All sessions"), and where to go once it is deleted.
   */
  list: { path: string; label: string };
  /** The timer, or another reading of what the meeting is doing now. */
  status?: ReactNode;
  /** Who hosts the meeting. Left out where nothing can change, such as an archived meeting. */
  host?: { meeting: HostedMeeting; userId: string };
  /**
   * The meeting's summary, which takes the place of the meeting while it is
   * shown. `label` is what the switch says now: the summary's name, or the
   * way back to the meeting while it is shown.
   */
  summary?: { shown: boolean; onToggle: () => void; label: string; icon: LucideIcon };
  /** The meeting's own page, to share; and anything more for Share, such as a guest link. */
  share?: { path: string; extra?: ReactNode };
  /** Extra menu items for this kind of meeting, between Rename and Archive. */
  menuItems?: ReactNode;
  /** More buttons for the bar, before the menu. */
  actions?: ReactNode;
  /** Leaves out the menu, for someone who can only look, such as a guest. */
  hideMenu?: boolean;
  /** Dialogs the extra menu items open. They are rendered outside the menu. */
  children?: ReactNode;
}) {
  const { t } = useTranslation('meeting');
  const navigate = useNavigate();
  const organisation = useContext(OrganisationContext)?.organisation.name;
  const sm = useMediaQuery(SM);
  const md = useMediaQuery(MD);
  const lg = useMediaQuery(LG);
  const [hosting, setHosting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string>();
  const presents = presentable.has(type);
  const presenting = usePresenting() && presents;
  useLeavePresentingOnEscape(presenting);
  const label = noun.charAt(0).toUpperCase() + noun.slice(1);
  const hostView = useHost(
    host?.meeting ?? { facilitated: false, facilitatorId: null, canTakeOver: false, participants: [] },
    host?.userId ?? '',
  );

  /** Sends a change to the server. The new state arrives over the WebSocket. */
  const change = async (path: string, body?: object) =>
    setError(await errorMessage(api('POST', `${basePath}/${path}`, body)));

  const remove = async () => {
    const failure = await errorMessage(api('DELETE', basePath));
    if (failure) setError(failure);
    else
      navigate(list.path, {
        replace: true,
        state: { notice: t('title.deleted', { name: meeting.name }) },
      });
  };

  // Outside the app (a guest's page) there is nowhere above the meeting to go.
  const crumbs: Crumb[] = organisation
    ? [{ label: organisation }, { label: t(sectionNames[type], { ns: 'shell' }), to: list.path }]
    : [];

  // In the order they sit in the bar.
  const barActions: BarAction[] = [
    ...(host && hostView.shown
      ? [{ label: hostView.label, icon: UserCheck, onSelect: () => setHosting(true), inBar: lg, quiet: true }]
      : []),
    ...(summary
      ? [
          {
            label: summary.label,
            icon: summary.shown ? ArrowLeft : summary.icon,
            onSelect: summary.onToggle,
            pressed: summary.shown,
            inBar: lg,
            quiet: true,
          },
        ]
      : []),
    ...(share ? [{ label: t('share.button'), icon: Share2, onSelect: () => setSharing(true), inBar: sm }] : []),
    // A shared screen is a laptop's, so on a phone it waits in the menu.
    ...(presents
      ? [
          {
            label: presenting ? t('present.stop') : t('present.button'),
            icon: presenting ? Minimize2 : Presentation,
            onSelect: () => setPresenting(!presenting),
            inBar: md,
            title: presenting ? t('present.stopHint') : undefined,
          },
        ]
      : []),
  ];
  const inMenu = barActions.filter((action) => !action.inBar);

  return (
    <>
      <MeetingBar
        type={type}
        crumbs={crumbs}
        title={
          <>
            <PageTitle title={meeting.name} />
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-sm font-semibold">{meeting.name}</h1>
              {meeting.isPrivate && (
                <Badge variant="secondary" className="shrink-0 gap-1">
                  <Lock aria-hidden className="size-3" />
                  {t('privacy.badge')}
                </Badge>
              )}
            </div>
          </>
        }
        status={status}
        actions={
          <>
            {barActions
              .filter((action) => action.inBar)
              .map((action) => (
                <Button
                  key={action.label}
                  variant={action.quiet ? 'ghost' : 'outline'}
                  className="max-w-52"
                  aria-pressed={action.pressed}
                  title={action.title}
                  onClick={action.onSelect}
                >
                  <action.icon />
                  <span className="truncate">{action.label}</span>
                </Button>
              ))}
            {actions}
            {!hideMenu && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('title.optionsLabel', { noun: label })}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-max max-w-72">
                  {/* Without the crumbs, the way back to the list is here. */}
                  {!md && (
                    <DropdownMenuItem asChild>
                      <Link to={list.path}>
                        <ArrowLeft />
                        {list.label}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {inMenu.map((action) => (
                    <DropdownMenuItem key={action.label} onSelect={action.onSelect}>
                      <action.icon />
                      <span className="truncate">{action.label}</span>
                    </DropdownMenuItem>
                  ))}
                  {(!md || inMenu.length > 0) && <DropdownMenuSeparator />}
                  {!meeting.archived && (
                    <DropdownMenuItem onSelect={() => setRenaming(true)}>
                      <Pencil />
                      {t('title.renameItem')}
                    </DropdownMenuItem>
                  )}
                  {!meeting.archived && meeting.canChangePrivacy && (
                    <DropdownMenuItem onSelect={() => change('privacy', { isPrivate: !meeting.isPrivate })}>
                      {meeting.isPrivate ? <LockOpen /> : <Lock />}
                      {meeting.isPrivate ? t('privacy.makePublic') : t('privacy.makePrivate')}
                    </DropdownMenuItem>
                  )}
                  {menuItems}
                  {meeting.archived ? (
                    <DropdownMenuItem onSelect={() => change('restore')}>
                      <ArchiveRestore />
                      {t('title.restore')}
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem onSelect={() => change('archive')}>
                      <Archive />
                      {t('title.archive')}
                    </DropdownMenuItem>
                  )}
                  {meeting.canDelete && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => setConfirmingDelete(true)}>
                        <Trash2 />
                        {t('title.delete')}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />

      <ErrorMessage>{error}</ErrorMessage>

      {host && (
        <MeetingFacilitator
          meeting={host.meeting}
          basePath={basePath}
          userId={host.userId}
          open={hosting}
          onOpenChange={setHosting}
        />
      )}
      {share && (
        <ShareDialog open={sharing} onOpenChange={setSharing} path={share.path} isPrivate={meeting.isPrivate}>
          {share.extra}
        </ShareDialog>
      )}
      {/* Mounted only while open, so it starts from the meeting's name each time. */}
      {renaming && (
        <RenameDialog
          open={renaming}
          onOpenChange={setRenaming}
          name={meeting.name}
          label={label}
          basePath={basePath}
        />
      )}
      {children}

      <AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('title.deleteTitle', { name: meeting.name })}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteDescription} {t('title.deleteWarning')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel', { ns: 'common' })}</AlertDialogCancel>
            <AlertDialogAction variant="danger" onClick={remove}>
              {t('title.deleteConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** A meeting's page while it opens: said, not left blank. */
export function MeetingLoading() {
  const { t } = useTranslation('meeting');
  return (
    <p role="status" className="flex items-center justify-center gap-2 py-24 text-fg-muted">
      <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />
      {t('loading')}
    </p>
  );
}

/** Above a meeting's summary, the way back to the meeting, which the summary takes the place of. */
export function BackToMeeting({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="-ml-2 mb-4" onClick={onClick}>
      <ArrowLeft />
      {label}
    </Button>
  );
}
