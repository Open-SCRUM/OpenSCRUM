import {
  ACCENT_PRESETS,
  cardsProblem,
  DEFAULT_ACCENT,
  DEFAULT_RETRO_TEMPLATE,
  RETRO_TEMPLATES,
} from '@openscrum/shared';
import { Check } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api, errorMessage } from '../api.ts';
import { authClient } from '../auth-client.ts';
import { useOrganisation } from '../organisation.ts';
import { previewAccent } from '../theme.ts';
import { ConfirmDialog, ErrorMessage, PageHeader, Section } from '../ui.tsx';
import { OrganisationApiTokens } from './ApiTokens.tsx';
import { OrganisationAuditLog } from './AuditLog.tsx';
import { CardsPicker } from './CardsPicker.tsx';
import { ReferenceStoriesManager } from './planning/ReferenceStories.tsx';
import { PublishingConnections } from './PublishingConnections.tsx';
import { RetentionSetting } from './Retention.tsx';
import { SignInConnections } from './SignInConnections.tsx';
import { Trackers } from './Trackers.tsx';
import { UsageAndPlan } from './UsageAndPlan.tsx';
import { Webhooks } from './Webhooks.tsx';

/** Lets an owner or admin choose the organisation's accent colour. */
function AccentColour() {
  const { t } = useTranslation('settings');
  const { organisation, refresh } = useOrganisation();
  const saved = (organisation.accentColor ?? DEFAULT_ACCENT).toLowerCase();
  const [chosen, setChosen] = useState(saved);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  // Show the colour being considered across the whole app, and put the saved
  // one back if this page is left without saving.
  useEffect(() => {
    previewAccent(chosen);
    return () => {
      previewAccent(saved);
    };
  }, [chosen, saved]);

  const save = async () => {
    setSaving(true);
    const { error: failure } = await authClient.organization.update({
      data: { accentColor: chosen },
    });
    setError(failure?.message);
    if (!failure) await refresh();
    setSaving(false);
  };

  return (
    <div className="space-y-6">
      {/* The two ways of choosing belong together; the buttons that commit the
          choice stand apart from them. */}
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('accent.suggested')}>
          {ACCENT_PRESETS.map((preset) => (
            <button
              key={preset.value}
              type="button"
              className="grid size-9 place-items-center rounded-full border-2 border-transparent outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-foreground pointer-coarse:size-10"
              style={{ backgroundColor: preset.value }}
              aria-label={t(`accent.presets.${preset.name.toLowerCase()}`)}
              aria-pressed={chosen === preset.value}
              title={t(`accent.presets.${preset.name.toLowerCase()}`)}
              onClick={() => setChosen(preset.value)}
            >
              {chosen === preset.value && <Check className="size-4 text-white" />}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Label htmlFor="accent-custom">{t('accent.custom')}</Label>
          <input
            id="accent-custom"
            type="color"
            className="h-9 w-14 cursor-pointer rounded-md border bg-transparent p-1"
            value={chosen}
            onChange={(event) => setChosen(event.target.value.toLowerCase())}
          />
          <code className="text-sm text-muted-foreground">{chosen}</code>
        </div>
      </div>

      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex gap-2">
        <Button disabled={chosen === saved || saving} onClick={save}>
          {t('accent.save')}
        </Button>
        <Button variant="ghost" disabled={chosen === saved} onClick={() => setChosen(saved)}>
          {t('undo')}
        </Button>
      </div>
    </div>
  );
}

/** Lets an owner or admin choose the cards the organisation's new sessions start with. */
function DefaultCards() {
  const { t } = useTranslation('settings');
  // undefined while loading.
  const [saved, setSaved] = useState<string[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<{ cards: string[] }>('GET', '/api/planning/default-cards').then(
      (result) => {
        setSaved(result.cards);
        setChosen(result.cards);
      },
      (failure: Error) => setError(failure.message),
    );
  }, []);

  if (!saved) return <ErrorMessage>{error}</ErrorMessage>;

  const save = async () => {
    setSaving(true);
    const failure = await errorMessage(
      api('PUT', '/api/planning/default-cards', { cards: chosen }),
    );
    setError(failure);
    if (!failure) setSaved(chosen);
    setSaving(false);
  };

  return (
    <div className="max-w-md space-y-6">
      <CardsPicker cards={saved} onChange={setChosen} />
      <ErrorMessage>{error}</ErrorMessage>
      <Button
        disabled={saving || chosen.join() === saved.join() || Boolean(cardsProblem(chosen))}
        onClick={save}
      >
        {t('cards.save')}
      </Button>
    </div>
  );
}

/** Lets an owner or admin choose the board new retrospectives start with. */
function DefaultRetroTemplate() {
  const { t } = useTranslation('settings');
  const [template, setTemplate] = useState(DEFAULT_RETRO_TEMPLATE as string);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<{ template: string }>('GET', '/api/retrospectives/default-template').then(
      (result) => {
        setTemplate(result.template);
        setLoaded(true);
      },
      (failure: Error) => setError(failure.message),
    );
  }, []);

  if (!loaded) return <ErrorMessage>{error}</ErrorMessage>;

  const change = async (value: string) => {
    const failure = await errorMessage(
      api('PUT', '/api/retrospectives/default-template', { template: value }),
    );
    setError(failure);
    if (!failure) setTemplate(value);
  };

  return (
    <div className="max-w-md space-y-4">
      <NativeSelect
        aria-label={t('retroBoard.label')}
        className="w-full"
        value={template}
        onChange={(event) => change(event.target.value)}
      >
        {RETRO_TEMPLATES.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {t(`retroTemplates.${entry.id}`)}
          </option>
        ))}
      </NativeSelect>
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/** Lets an owner or admin allow guest links in the organisation, or turn them all off. */
function GuestLinks() {
  const { t } = useTranslation('settings');
  // undefined while loading.
  const [allowed, setAllowed] = useState<boolean>();
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    api<{ allowed: boolean }>('GET', '/api/planning/guest-links-allowed').then(
      (result) => setAllowed(result.allowed),
      (failure: Error) => setError(failure.message),
    );
  }, []);

  if (allowed === undefined) return <ErrorMessage>{error}</ErrorMessage>;

  const change = async (value: boolean) => {
    const failure = await errorMessage(
      api('PUT', '/api/planning/guest-links-allowed', { allowed: value }),
    );
    setError(failure);
    if (!failure) setAllowed(value);
  };

  return (
    <div className="max-w-md space-y-4">
      <label className="flex cursor-pointer items-start gap-2 text-sm">
        {/* Turning them on is safe. Turning them off removes every guest, so
            unticking asks first, and the box is only unticked once that is confirmed. */}
        <ConfirmDialog
          tone="destructive"
          open={confirming}
          onOpenChange={(open) => setConfirming(open && allowed)}
          title={t('guestLinks.offTitle')}
          description={t('guestLinks.offConfirm')}
          confirmLabel={t('guestLinks.offLabel')}
          onConfirm={() => change(false)}
        >
          <Checkbox
            className="mt-0.5"
            checked={allowed}
            onCheckedChange={(checked) => {
              if (checked === true) change(true);
            }}
          />
        </ConfirmDialog>
        <span>
          {t('guestLinks.label')}
          <span className="block text-muted-foreground">
            {allowed ? t('guestLinks.onHint') : t('guestLinks.offHint')}
          </span>
        </span>
      </label>
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/** A section of the page as the navigation lists it: its anchor and its heading. */
type Place = { id: string; label: string };

/** The height of the app's header, which stays pinned above the page. */
const HEADER = 57;

/**
 * The sections the page shows, read from the page itself: several of them
 * load their own data, and some are left out for an organisation that has no
 * use for them, so only what is drawn knows which are there. Each is the
 * heading of a `[data-settings-section]` wrapper, under its id.
 */
function usePlaces(content: RefObject<HTMLDivElement | null>) {
  const [places, setPlaces] = useState<Place[]>([]);
  useEffect(() => {
    const root = content.current;
    if (!root) return;
    const read = () => {
      const found = [...root.querySelectorAll<HTMLElement>(':scope > [data-settings-section]')]
        .map((wrapper) => ({ id: wrapper.id, label: wrapper.querySelector('h2')?.textContent ?? '' }))
        .filter((place) => place.label !== '');
      setPlaces((was) => (JSON.stringify(was) === JSON.stringify(found) ? was : found));
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [content]);
  return places;
}

/**
 * The section being read: the last one whose heading has passed under the
 * header (and the jump menu), or the last of all at the foot of the page,
 * where a short one can never reach the top. A section just jumped to stays
 * current while the page moves to it. Returns it, and what to call on a jump.
 */
function useCurrentPlace(places: Place[]) {
  const [current, setCurrent] = useState<string>();
  // The section last jumped to, and when.
  const jumped = useRef<{ id: string; at: number } | null>(null);
  useEffect(() => {
    if (places.length === 0) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      // Under the header, and under the jump menu where there is one.
      const wide = window.matchMedia('(min-width: 1280px)').matches;
      const line = HEADER + (wide ? 100 : 140);
      const recent = jumped.current && Date.now() - jumped.current.at < 1_000 ? jumped.current.id : undefined;
      const atFoot =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      let reading = places[0]!.id;
      for (const place of places) {
        const heading = document.getElementById(place.id)?.querySelector('h2');
        if (heading && heading.getBoundingClientRect().top <= line) reading = place.id;
      }
      if (atFoot && !recent) reading = places.at(-1)!.id;
      setCurrent(recent ?? reading);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [places]);
  const jump = useCallback((id: string) => {
    jumped.current = { id, at: Date.now() };
    setCurrent(id);
  }, []);
  return [current, jump] as const;
}

/**
 * The way around a long page of settings: a list of its sections down the left
 * on a wide screen, and a jump menu pinned under the header on a narrower one,
 * each marking the section being read.
 */
function PlacesNavigation({
  places,
  current,
  onJump,
}: {
  places: Place[];
  current: string | undefined;
  onJump: (id: string) => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <>
      <nav aria-label={t('places.label')} className="sticky top-20 hidden self-start xl:block">
        <ul className="space-y-0.5">
          {places.map((place) => (
            <li key={place.id}>
              <a
                href={`#${place.id}`}
                aria-current={current === place.id ? 'true' : undefined}
                onClick={() => onJump(place.id)}
                className="block truncate rounded-md px-2 py-1.5 text-sm text-fg-secondary transition-colors duration-100 hover:bg-raised hover:text-fg aria-[current=true]:bg-raised aria-[current=true]:font-medium aria-[current=true]:text-fg"
              >
                {place.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="sticky top-[57px] z-5 -mx-4 -mt-4 mb-6 border-b border-hairline bg-background px-4 py-2 xl:hidden">
        <NativeSelect
          aria-label={t('places.jump')}
          className="w-full sm:w-72"
          value={current ?? places[0]?.id}
          onChange={(event) => {
            const id = event.target.value;
            onJump(id);
            document.getElementById(id)?.scrollIntoView();
            history.replaceState(history.state, '', `#${id}`);
          }}
        >
          {places.map((place) => (
            <option key={place.id} value={place.id}>
              {place.label}
            </option>
          ))}
        </NativeSelect>
      </div>
    </>
  );
}

export function Settings() {
  const { t } = useTranslation('settings');
  const { organisation, canManage } = useOrganisation();
  const content = useRef<HTMLDivElement>(null);
  const places = usePlaces(content);
  const [current, jump] = useCurrentPlace(places);

  // A link to one section, such as /settings#webhooks, lands on it once it
  // has loaded. Sections above it may still be loading, and push it down as
  // they arrive, so the page follows it until they settle, or until the person
  // starts moving around themselves.
  const arrived = useRef(false);
  const stopFollowing = useRef<() => void>(undefined);
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    const target = id ? document.getElementById(id) : null;
    if (arrived.current || !content.current || !target || !places.some((place) => place.id === id)) return;
    arrived.current = true;
    jump(id);
    target.scrollIntoView();
    const follow = new ResizeObserver(() => target.scrollIntoView());
    follow.observe(content.current);
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    const stop = () => {
      follow.disconnect();
      clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, stop);
    };
    const timer = setTimeout(stop, 2_000);
    for (const event of events) window.addEventListener(event, stop, { passive: true });
    stopFollowing.current = stop;
  }, [places, jump]);
  useEffect(() => () => stopFollowing.current?.(), []);

  // What belongs to the whole organisation, most of it only shown to those
  // who can change it. Each section's id is its anchor.
  const sections: [id: string, section: ReactNode][] = [
    ['plan', <UsageAndPlan />],
    ...(canManage
      ? ([
          [
            'accent-colour',
            <Section title={t('accent.title')} description={t('accent.description')}>
              <AccentColour />
            </Section>,
          ],
          [
            'cards',
            <Section title={t('cards.title')} description={t('cards.description')}>
              <DefaultCards />
            </Section>,
          ],
          ['reference-stories', <ReferenceStoriesManager teamId={null} />],
          [
            'retrospective-board',
            <Section title={t('retroBoard.title')} description={t('retroBoard.description')}>
              <DefaultRetroTemplate />
            </Section>,
          ],
          [
            'guest-links',
            <Section title={t('guestLinks.title')} description={t('guestLinks.description')}>
              <GuestLinks />
            </Section>,
          ],
          ['sign-in', <SignInConnections />],
          ['data-retention', <RetentionSetting />],
          ['api-tokens', <OrganisationApiTokens />],
          ['webhooks', <Webhooks />],
          ['audit-log', <OrganisationAuditLog />],
        ] as [string, ReactNode][])
      : []),
    ['trackers', <Trackers canManage={canManage} />],
    ['publishing', <PublishingConnections canManage={canManage} />],
  ];

  return (
    <>
      <PageHeader
        title={t('page.title')}
        description={
          <>
            {canManage
              ? t('page.descriptionManage', { name: organisation.name })
              : t('page.descriptionConnections', { name: organisation.name })}{' '}
            <Trans
              t={t}
              i18nKey="page.personal"
              components={{ a: <Link className="text-brand-text underline underline-offset-4" to="/account" /> }}
            />
          </>
        }
      />

      {/* The navigation only earns its place once there is more than one section. */}
      <div className="xl:grid xl:grid-cols-[11rem_minmax(0,1fr)] xl:gap-x-10">
        {places.length > 1 ? (
          <PlacesNavigation places={places} current={current} onJump={jump} />
        ) : (
          <div className="hidden xl:block" />
        )}
        {/* Spaced and divided as Sections are. A section with nothing to show
            leaves its wrapper empty, and so hidden. */}
        <div ref={content} className="min-w-0">
          {sections.map(([id, section]) => (
            <div
              key={id}
              id={id}
              data-settings-section
              // Each heading lands clear of the header (and the jump menu) when jumped to:
              // 7rem (8rem for the first), 3rem (5rem) on a wide screen, of which the
              // page's scroll-padding-top already gives 4.5rem (see index.css).
              className="scroll-mt-10 border-t border-hairline py-10 empty:hidden first:scroll-mt-14 first:border-t-0 first:pt-0 last:pb-0 xl:-scroll-mt-6 xl:first:scroll-mt-2"
            >
              {section}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
