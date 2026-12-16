import {
  CalendarRange,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CodeXml,
  FileText,
  House,
  LifeBuoy,
  ListChecks,
  LogOut,
  MonitorDown,
  Moon,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  TrendingUp,
  UserRound,
  Users,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { authClient } from '../auth-client.ts';
import { useInstanceAdmin } from '../instance.ts';
import { useInstance } from '../instance.ts';
import { DESKTOP_DOWNLOAD_URL, isDesktopApp, switchDesktopServer } from '../lib/desktop.ts';
import { useDesktopNotificationWatcher } from '../lib/desktop-notifications.ts';
import { initials, OrganisationContext } from '../organisation.ts';
import { NoOrganisation } from '../pages/NoOrganisation.tsx';
import { applyAccent, setTheme, useTheme } from '../theme.ts';
import { Logo } from '../ui.tsx';
import { MeetingBarSlot } from './MeetingBar.tsx';
import {
  meetingOfPath,
  meetingSections,
  sectionOfPath,
  type MeetingType,
} from './meeting-types.ts';
import { MeetingTile } from './MeetingTile.tsx';
import { SkipLink } from './SkipLink.tsx';

// The meetings, each with the key of its name in the `shell` messages. The
// organisation's own pages (Team, Settings) are in the organisation menu
// instead, so that the bar holds only what is used every day.
const sections: { type: MeetingType; label: string }[] = [
  { type: 'planning', label: 'planning' },
  { type: 'refinement', label: 'refinement' },
  { type: 'sprint-review', label: 'sprintReviews' },
  { type: 'retrospective', label: 'retrospectives' },
  { type: 'health-check', label: 'healthChecks' },
  { type: 'standup', label: 'standups' },
  { type: 'capacity', label: 'capacity' },
];

const labelOf = (type: MeetingType) => sections.find((section) => section.type === type)!.label;

/** A place in the header: quiet until hovered, raised while it is the current one. */
const place =
  'flex h-8 shrink-0 items-center gap-2 rounded-md text-sm font-medium whitespace-nowrap text-fg-secondary transition-colors duration-100 hover:bg-raised hover:text-fg aria-[current=page]:bg-raised aria-[current=page]:text-fg pointer-coarse:h-10';

/**
 * The edge of the sideways-scrolling row where there are more places beyond:
 * the row fades into the page under a chevron, which scrolls it on when
 * pressed. The links themselves are all reachable by keyboard, so the chevron
 * is left out of the tab order and of what a screen reader reads.
 */
function MoreThisWay({ side, onPress }: { side: 'start' | 'end'; onPress: () => void }) {
  const Chevron = side === 'end' ? ChevronRight : ChevronLeft;
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute inset-y-0 flex items-center ${
        side === 'end'
          ? 'right-0 bg-linear-to-l pr-2 pl-8'
          : 'left-0 bg-linear-to-r pr-8 pl-2'
      } from-background from-50% to-transparent`}
    >
      <button
        type="button"
        tabIndex={-1}
        onClick={onPress}
        className="pointer-events-auto grid size-8 place-items-center rounded-md text-fg-secondary transition-colors duration-100 hover:bg-raised hover:text-fg pointer-coarse:size-10"
      >
        <Chevron className="size-4" />
      </button>
    </div>
  );
}

/**
 * The meetings, as a row of links, each with its icon tile in its own colour,
 * after Home. In the header bar where all of it fits; otherwise in a row of
 * its own that scrolls sideways (`scrolls`).
 */
function Navigation({ className, scrolls = false }: { className: string; scrolls?: boolean }) {
  const { t } = useTranslation('shell');
  const { pathname } = useLocation();
  // A meeting's own page, and the other pages of a section, still belong to it.
  const current = sectionOfPath(pathname);
  const ref = useRef<HTMLElement>(null);
  // Whether the row has places out of view before and after what it shows.
  const [more, setMore] = useState({ start: false, end: false });

  // Where the row scrolls sideways, each edge with more beyond it says so (see
  // MoreThisWay), and the current place is brought into view.
  useEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    // A few pixels left over at an edge are not worth a cue over a label.
    const update = () => {
      const end = nav.scrollWidth - nav.clientWidth;
      const start = nav.scrollLeft > 4;
      const after = nav.scrollLeft < end - 4;
      setMore((was) => (was.start === start && was.end === after ? was : { start, end: after }));
    };
    const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (active) {
      const box = nav.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < box.left || tab.right > box.right) {
        const padding = parseFloat(getComputedStyle(nav).paddingLeft);
        nav.scrollLeft += tab.left - box.left - padding;
      }
    }
    update();
    nav.addEventListener('scroll', update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(nav);
    return () => {
      nav.removeEventListener('scroll', update);
      resize.disconnect();
    };
  }, [current, pathname]);

  // Most of a row on, so the next places come into view with a little of the last ones.
  const scrollOn = (direction: 1 | -1) => {
    const nav = ref.current;
    if (!nav) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    nav.scrollBy({ left: direction * nav.clientWidth * 0.7, behavior: still ? 'auto' : 'smooth' });
  };

  const links = (
    <nav ref={ref} className={className} aria-label={t('mainNavigation')}>
      <Link
        to="/"
        aria-current={pathname === '/' ? 'page' : undefined}
        className={`${place} snap-start pr-2.5 pl-1.5`}
      >
        {/* Home is for every kind of meeting, so its tile is neutral. */}
        <span
          aria-hidden
          className="grid size-5 shrink-0 place-items-center rounded-sm bg-hairline text-fg"
        >
          <House className="size-3" strokeWidth={2.25} />
        </span>
        {t('nav.home')}
      </Link>
      <Link
        to="/sprints"
        aria-current={pathname === '/sprints' || pathname.startsWith('/sprints/') ? 'page' : undefined}
        className={`${place} snap-start pr-2.5 pl-1.5`}
      >
        {/* Sprints group every kind of meeting, so its tile is neutral like Home. */}
        <span
          aria-hidden
          className="grid size-5 shrink-0 place-items-center rounded-sm bg-hairline text-fg"
        >
          <CalendarRange className="size-3" strokeWidth={2.25} />
        </span>
        {t('nav.sprints')}
      </Link>
      {sections.map(({ type, label }) => (
        <Link
          key={type}
          to={meetingSections[type]}
          aria-current={current === type ? 'page' : undefined}
          className={`${place} snap-start pr-2.5 pl-1.5`}
        >
          <MeetingTile type={type} />
          {t(`nav.${label}`)}
        </Link>
      ))}
    </nav>
  );

  if (!scrolls) return links;
  return (
    <div className="relative mx-auto max-w-6xl">
      {links}
      {more.start && <MoreThisWay side="start" onPress={() => scrollOn(-1)} />}
      {more.end && <MoreThisWay side="end" onPress={() => scrollOn(1)} />}
    </div>
  );
}

/**
 * The organisation's name, which opens its own pages: the people and teams in
 * it, and its settings. It is marked as the current place while one of them is
 * open, as a link in the navigation would be.
 */
function OrganisationMenu({ name }: { name: string }) {
  const { t } = useTranslation('shell');
  const { pathname } = useLocation();
  const inside = ['/team', '/insights', '/settings'].some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-current={inside ? 'page' : undefined}
          className="-ml-1.5 min-w-0 shrink justify-start gap-2 px-1.5 font-semibold text-fg aria-[current=page]:bg-raised"
        >
          <Logo />
          {/* Beside a meeting's own bar, which names the organisation, the
              tile is enough, and on a phone it leaves the room to the meeting. */}
          <span className="min-w-0 truncate 2xl:max-w-48 group-has-data-[slot=meeting-bar]/header:sr-only">
            {name}
          </span>
          <ChevronDown
            className="shrink-0 text-fg-muted group-has-data-[slot=meeting-bar]/header:max-sm:hidden"
            aria-hidden
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>
          <p className="truncate font-medium">{name}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/team">
            <Users />
            {t('nav.team')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/sprints">
            <CalendarRange />
            {t('nav.sprints')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/insights">
            <TrendingUp />
            {t('nav.insights')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/actions">
            <ListChecks />
            {t('nav.actions')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/settings">
            <Settings />
            {t('nav.settings')}
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu({ name, email }: { name: string; email: string }) {
  const { t } = useTranslation('shell');
  const other = useTheme() === 'dark' ? 'light' : 'dark';
  const instanceAdmin = useInstanceAdmin();
  // The service's terms, privacy policy and support address, when it has them.
  const instance = useInstance();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* Only the initials show, to leave the bar to the navigation; the
            name is in the menu. The button is named by what it shows, the
            initials, followed by who it is for, so that speech control finds
            it by the letters on it and a screen reader still says whose it is. */}
        <Button variant="ghost" className="-mr-1 shrink-0 px-1" title={name}>
          <span className="grid size-6 place-items-center rounded-full bg-hairline text-xs font-semibold text-fg">
            {initials(name)}
          </span>
          <span className="sr-only">{t('userMenu.button', { name })}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <p className="truncate font-medium text-fg">{name}</p>
          <p className="truncate text-xs font-normal text-fg-muted">{email}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/account">
            <UserRound />
            {t('userMenu.account')}
          </Link>
        </DropdownMenuItem>
        {instanceAdmin && (
          <DropdownMenuItem asChild>
            <Link to="/instance">
              <Server />
              {t('userMenu.instanceSettings')}
            </Link>
          </DropdownMenuItem>
        )}
        {instanceAdmin && (
          <DropdownMenuItem asChild>
            <Link to="/instance/operator">
              <ChartNoAxesColumn />
              {t('userMenu.operatorDashboard')}
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => setTheme(other)}>
          {other === 'light' ? <Sun /> : <Moon />}
          {other === 'light' ? t('userMenu.switchToLight') : t('userMenu.switchToDark')}
        </DropdownMenuItem>
        {isDesktopApp() ? (
          <DropdownMenuItem onSelect={() => void switchDesktopServer()}>
            <Server />
            {t('userMenu.switchServer')}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem asChild>
            <a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer">
              <MonitorDown />
              {t('userMenu.downloadDesktopApp')}
            </a>
          </DropdownMenuItem>
        )}
        {(instance?.termsUrl || instance?.supportEmail) && <DropdownMenuSeparator />}
        {instance?.termsUrl && (
          <DropdownMenuItem asChild>
            <a href={instance.termsUrl} target="_blank" rel="noreferrer">
              <FileText />
              {t('userMenu.terms')}
            </a>
          </DropdownMenuItem>
        )}
        {instance?.privacyUrl && (
          <DropdownMenuItem asChild>
            <a href={instance.privacyUrl} target="_blank" rel="noreferrer">
              <ShieldCheck />
              {t('userMenu.privacy')}
            </a>
          </DropdownMenuItem>
        )}
        {instance?.supportEmail && (
          <DropdownMenuItem asChild>
            <a href={`mailto:${instance.supportEmail}`}>
              <LifeBuoy />
              {t('userMenu.support')}
            </a>
          </DropdownMenuItem>
        )}
        {instance?.sourceUrl && (
          <DropdownMenuItem asChild>
            <a href={instance.sourceUrl} target="_blank" rel="noreferrer">
              <CodeXml />
              {t('userMenu.sourceCode')}
            </a>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => authClient.signOut()}>
          <LogOut />
          {t('signOut', { ns: 'common' })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The way back from a meeting to its section, in the slim header until the
 * meeting's page puts its own bar there.
 */
function SectionCrumb({ type }: { type: MeetingType }) {
  const { t } = useTranslation('shell');
  return (
    <div className="flex min-w-0 items-center gap-1.5 group-has-data-[slot=meeting-bar]/header:hidden">
      <span aria-hidden className="text-sm text-fg-muted">
        /
      </span>
      <Link to={meetingSections[type]} className={`${place} min-w-0 shrink pr-2.5 pl-1.5`}>
        <MeetingTile type={type} />
        <span className="truncate">{t(`nav.${labelOf(type)}`)}</span>
      </Link>
    </div>
  );
}

/**
 * The frame around every page inside the app: the header with the
 * organisation, navigation and account menu. It loads the organisation once
 * and shares it with the pages through OrganisationContext.
 *
 * On a meeting's own page it is in meeting mode: the navigation goes, the
 * header is slim and edged in the meeting's colour, and the page's MeetingBar
 * takes its middle. A page there can also go full width: anything in it with
 * `data-layout="wide"` lifts the width limit, header included.
 */
export function AppShell() {
  const { data: session } = authClient.useSession();
  const meeting = meetingOfPath(useLocation().pathname);
  // Where a meeting page's MeetingBar is drawn.
  const [meetingBarSlot, setMeetingBarSlot] = useState<HTMLElement | null>(null);
  const { data: organisation, isPending, refetch } = authClient.useActiveOrganization();
  const organisationId = organisation?.id;
  const accentColor = organisation?.accentColor;

  useDesktopNotificationWatcher();

  useEffect(() => {
    if (organisationId) applyAccent(accentColor);
  }, [organisationId, accentColor]);

  if (!session || isPending) return null;
  // The session can still name an organisation the user has since been removed from.
  if (!organisation) return <NoOrganisation />;

  const role =
    organisation.members.find((member) => member.userId === session.user.id)?.role ?? 'member';

  return (
    <OrganisationContext
      value={{
        user: session.user,
        organisation,
        role,
        canManage: role === 'owner' || role === 'admin',
        refresh: refetch,
      }}
    >
      <div className="group/shell min-h-svh">
        <SkipLink />
        {meeting ? (
          <header
            data-meeting={meeting}
            className="group/header sticky top-0 z-10 border-b border-hairline bg-ground"
          >
            <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-meeting" />
            <div className="mx-auto flex h-12 max-w-6xl items-center gap-3 px-4 group-has-data-[layout=wide]/shell:max-w-none">
              <OrganisationMenu name={organisation.name} />
              <SectionCrumb type={meeting} />
              <div
                ref={setMeetingBarSlot}
                className="flex min-w-0 flex-1 items-center self-stretch"
              />
              <UserMenu name={session.user.name} email={session.user.email} />
            </div>
          </header>
        ) : (
          <>
            <header className="group/header sticky top-0 z-10 border-b border-hairline bg-ground">
              <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 2xl:max-w-[92rem]">
                <OrganisationMenu name={organisation.name} />
                {/* In the bar only where all of it fits beside the two menus,
                    in German as well as English; it is never squeezed. */}
                <Navigation className="hidden shrink-0 items-center gap-0.5 2xl:flex" />
                <div className="ml-auto shrink-0">
                  <UserMenu name={session.user.name} email={session.user.email} />
                </div>
              </div>
            </header>
            {/* On narrower screens the navigation gets its own row. It scrolls
                sideways when it has to, with a chevron at the edge where there
                is more, and away with the page, leaving only the bar above
                pinned, so it does not take room from the task. */}
            <div className="border-b border-hairline 2xl:hidden">
              <Navigation
                scrolls
                className="no-scrollbar flex snap-x snap-proximity scroll-px-4 gap-1 overflow-x-auto px-4 py-2"
              />
            </div>
          </>
        )}
        {/* Pages set their own vertical rhythm (see PageHeader and Sections). */}
        <main
          id="main"
          tabIndex={-1}
          className={
            meeting
              ? 'mx-auto max-w-6xl px-4 pt-6 pb-20 outline-none group-has-data-[layout=wide]/shell:max-w-none'
              : 'mx-auto max-w-6xl px-4 pt-8 pb-20 outline-none sm:pt-10'
          }
        >
          <MeetingBarSlot value={meetingBarSlot}>
            <Outlet />
          </MeetingBarSlot>
        </main>
      </div>
    </OrganisationContext>
  );
}
