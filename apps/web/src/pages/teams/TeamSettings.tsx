import {
  cardsProblem,
  MAX_RETRO_VOTES,
  RETRO_TEMPLATES,
  trackerNames,
  TRACKERS,
  type ActionDestination,
  type ActionIssueType,
  type TeamSettings as Settings,
  type TrackerConnection,
  type TrackerProject,
  type TrackerProvider,
} from '@openscrum/shared';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api, errorMessage } from '../../api.ts';
import { ErrorMessage, PageHeader, Section, Sections, Button } from '../../ui.tsx';
import { CardsPicker } from '../CardsPicker.tsx';
import { ReferenceStoriesManager } from '../planning/ReferenceStories.tsx';
import { ChatBot } from './ChatBot.tsx';
import { ChatChannel } from './ChatChannel.tsx';
import { useTeams } from './useTeams.ts';

const ORGANISATION = '';

/** Chooses between the organisation's default and a value of the team's own. */
function Choice({
  label,
  own,
  onChange,
  organisation,
  children,
}: {
  label: string;
  /** Whether the team has its own value. */
  own: boolean;
  onChange: (own: boolean) => void;
  /** What the organisation's default is, in words. */
  organisation: string;
  /** The team's own value, shown when it has one. */
  children: ReactNode;
}) {
  const { t } = useTranslation('team');
  return (
    <div className="max-w-md space-y-4">
      <NativeSelect
        aria-label={label}
        className="w-full"
        value={own ? 'own' : 'organisation'}
        onChange={(event) => onChange(event.target.value === 'own')}
      >
        <option value="organisation">{t('settings.useDefaultWith', { organisation })}</option>
        <option value="own">{t('settings.chooseForTeam')}</option>
      </NativeSelect>
      {own && children}
    </div>
  );
}

/** The order the trackers' defaults are shown in: Linear and Jira first, as before the others could be chosen. */
const TRACKER_ORDER: TrackerProvider[] = ['linear', 'jira', 'github', 'azure', 'gitlab'];

/** What a team's place in each tracker is, as the words for it are chosen. */
const PLACE_NOUNS: Record<TrackerProvider, string> = {
  jira: 'project',
  linear: 'team',
  github: 'repository',
  azure: 'azure',
  gitlab: 'project',
};

/** Where a team imports from and sends action items to in one tracker. */
function TrackerDefault({
  provider,
  value,
  gone,
  onChange,
}: {
  provider: TrackerProvider;
  value: ActionDestination | null;
  gone: boolean;
  onChange: (destination: ActionDestination | null) => void;
}) {
  const { t } = useTranslation('team');
  const name = trackerNames[provider];
  const noun = PLACE_NOUNS[provider];
  const [projects, setProjects] = useState<TrackerProject[]>();
  const [issueTypes, setIssueTypes] = useState<ActionIssueType[]>([]);
  // Set when the issue types could not be loaded, so it is not mistaken for there being none.
  const [issueTypesFailed, setIssueTypesFailed] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<TrackerProject[]>('GET', `/api/trackers/${provider}/projects`).then(setProjects, (failure: Error) =>
      setError(failure.message),
    );
  }, [provider]);

  // Jira creates issues of a type, which depends on the project. A connection
  // that cannot create issues has none to offer; the team then only imports.
  const projectId = value?.projectId;
  const loadIssueTypes = useCallback(() => {
    if (provider !== 'jira' || !projectId) return;
    api<ActionIssueType[]>(
      'GET',
      `/api/retrospectives/send/jira/projects/${encodeURIComponent(projectId)}/issue-types`,
    ).then(
      (found) => {
        setIssueTypesFailed(false);
        setIssueTypes(found);
      },
      () => {
        setIssueTypes([]);
        setIssueTypesFailed(true);
      },
    );
  }, [provider, projectId]);
  useEffect(() => {
    setIssueTypesFailed(false);
    loadIssueTypes();
  }, [loadIssueTypes]);

  const choose = (id: string) => {
    const project = projects?.find((entry) => entry.id === id);
    onChange(project ? { projectId: project.id, projectName: project.name } : null);
    setIssueTypes([]);
    setIssueTypesFailed(false);
  };

  return (
    <div className="max-w-md space-y-2">
      <label className="text-sm font-medium" htmlFor={`team-${provider}`}>
        {t('settings.trackerPlace', { name, context: noun })}
      </label>
      {gone && (
        <p className="text-sm text-muted-foreground">
          {t('settings.trackerGone', { name, context: noun })}
        </p>
      )}
      <NativeSelect
        id={`team-${provider}`}
        className="w-full"
        disabled={!projects}
        value={value?.projectId ?? ORGANISATION}
        onChange={(event) => choose(event.target.value)}
      >
        <option value={ORGANISATION}>{t('settings.useDefault')}</option>
        {projects?.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.name}
          </option>
        ))}
      </NativeSelect>
      {provider === 'jira' && value && issueTypes.length > 0 && (
        <>
          <label className="text-sm font-medium" htmlFor="team-jira-type">
            {t('settings.issueType')}
          </label>
          <NativeSelect
            id="team-jira-type"
            className="w-full"
            value={value.issueTypeId ?? ORGANISATION}
            onChange={(event) => {
              const type = issueTypes.find((entry) => entry.id === event.target.value);
              onChange({
                projectId: value.projectId,
                projectName: value.projectName,
                ...(type && { issueTypeId: type.id, issueTypeName: type.name }),
              });
            }}
          >
            <option value={ORGANISATION}>{t('settings.issueTypeNotChosen')}</option>
            {issueTypes.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </NativeSelect>
        </>
      )}
      {issueTypesFailed && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {t('settings.issueTypesFailed')}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setIssueTypesFailed(false);
                loadIssueTypes();
              }}
            >
              {t('home.tryAgain', { ns: 'planning' })}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/** The form itself, once the team's settings have loaded. */
function SettingsForm({
  teamId,
  loaded,
  connected,
}: {
  teamId: string;
  loaded: Settings;
  connected: TrackerProvider[];
}) {
  const { t } = useTranslation('team');
  const { organisation: fallback } = loaded;
  const [cards, setCards] = useState(loaded.cards);
  const [template, setTemplate] = useState(loaded.retroTemplate);
  const [votes, setVotes] = useState(loaded.retroVotes);
  const [privateRetrospectives, setPrivateRetrospectives] = useState(loaded.privateRetrospectives);
  const [privateHealthChecks, setPrivateHealthChecks] = useState(loaded.privateHealthChecks);
  // A tracker default that is gone starts on the organisation's.
  const [defaults, setDefaults] = useState(
    () =>
      Object.fromEntries(TRACKERS.map((provider) => [provider, loaded.gone[provider] ? null : loaded[provider]])) as Record<
        TrackerProvider,
        ActionDestination | null
      >,
  );
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const changed = <Value,>(next: Value) => {
    setSaved(false);
    return next;
  };

  const save = async () => {
    setSaving(true);
    const failure = await errorMessage(
      api('PUT', `/api/teams/${teamId}/settings`, {
        cards,
        retroTemplate: template,
        retroVotes: votes,
        privateRetrospectives,
        privateHealthChecks,
        ...defaults,
      }),
    );
    setSaving(false);
    setError(failure);
    setSaved(!failure);
  };

  const templateName = (id: string) =>
    RETRO_TEMPLATES.some((entry) => entry.id === id)
      ? t(`retroTemplates.${id}`, { ns: 'settings' })
      : id;

  return (
    <>
      <Sections>
        <Section
          title={t('settings.cards.title')}
          description={t('settings.cards.description')}
        >
          <Choice
            label={t('settings.cards.title')}
            own={cards !== null}
            onChange={(own) => setCards(changed(own ? [...fallback.cards] : null))}
            organisation={fallback.cards.join(', ')}
          >
            <CardsPicker cards={cards ?? fallback.cards} onChange={(next) => setCards(changed(next))} />
          </Choice>
        </Section>

        <Section
          title={t('settings.board.title')}
          description={t('settings.board.description')}
        >
          <Choice
            label={t('settings.board.title')}
            own={template !== null}
            onChange={(own) => setTemplate(changed(own ? fallback.retroTemplate : null))}
            organisation={templateName(fallback.retroTemplate)}
          >
            <NativeSelect
              aria-label={t('settings.board.label')}
              className="w-full"
              value={template ?? fallback.retroTemplate}
              onChange={(event) => setTemplate(changed(event.target.value as typeof template))}
            >
              {RETRO_TEMPLATES.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {t(`retroTemplates.${entry.id}`, { ns: 'settings' })}
                </option>
              ))}
            </NativeSelect>
          </Choice>
        </Section>

        <Section
          title={t('settings.votes.title')}
          description={t('settings.votes.description')}
        >
          <Choice
            label={t('settings.votes.title')}
            own={votes !== null}
            onChange={(own) => setVotes(changed(own ? fallback.retroVotes : null))}
            organisation={String(fallback.retroVotes)}
          >
            <Input
              type="number"
              inputMode="numeric"
              aria-label={t('settings.votes.label')}
              min={1}
              max={MAX_RETRO_VOTES}
              className="w-24"
              value={votes ?? fallback.retroVotes}
              onChange={(event) => setVotes(changed(Number(event.target.value) || fallback.retroVotes))}
            />
          </Choice>
        </Section>

        <Section
          title={t('settings.privacy.title')}
          description={t('settings.privacy.description')}
        >
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Checkbox
                id="team-private-retros"
                checked={privateRetrospectives}
                onCheckedChange={(checked) => setPrivateRetrospectives(changed(checked === true))}
              />
              <Label htmlFor="team-private-retros" className="text-sm font-normal">
                {t('settings.privacy.retrospectives')}
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="team-private-health-checks"
                checked={privateHealthChecks}
                onCheckedChange={(checked) => setPrivateHealthChecks(changed(checked === true))}
              />
              <Label htmlFor="team-private-health-checks" className="text-sm font-normal">
                {t('settings.privacy.healthChecks')}
              </Label>
            </div>
          </div>
        </Section>

        {connected.length > 0 && (
          <Section
            title={t('settings.trackers.title')}
            description={t('settings.trackers.descriptionAll')}
          >
            <div className="space-y-6">
              {TRACKER_ORDER.filter((provider) => connected.includes(provider)).map((provider) => (
                <TrackerDefault
                  key={provider}
                  provider={provider}
                  value={defaults[provider]}
                  gone={loaded.gone[provider]}
                  onChange={(next) => {
                    const value = changed(next);
                    setDefaults((current) => ({ ...current, [provider]: value }));
                  }}
                />
              ))}
            </div>
          </Section>
        )}
      </Sections>

      <div className="mt-10 flex items-center gap-4 border-t pt-6">
        <Button disabled={saving || Boolean(cards && cardsProblem(cards))} onClick={save}>
          {t('settings.save')}
        </Button>
        {saved && <span className="text-sm text-muted-foreground">{t('settings.saved')}</span>}
        <ErrorMessage>{error}</ErrorMessage>
      </div>
    </>
  );
}

/**
 * A team's own settings, which override the organisation's, and the chat
 * channel its meetings are announced in. Only owners, admins and the team's
 * admins reach it; anyone else is sent back to the team page, which never
 * links here for them.
 */
export function TeamSettings() {
  const { t } = useTranslation('team');
  const { id = '' } = useParams();
  const { teams, loaded } = useTeams();
  const team = teams.find((entry) => entry.id === id);
  const [settings, setSettings] = useState<Settings>();
  const [connected, setConnected] = useState<TrackerProvider[]>();
  const [error, setError] = useState<string>();

  const allowed = team?.canManageSettings;
  useEffect(() => {
    if (!allowed) return;
    api<Settings>('GET', `/api/teams/${id}/settings`).then(setSettings, (failure: Error) =>
      setError(failure.message),
    );
    api<TrackerConnection[]>('GET', '/api/trackers').then(
      (found) => setConnected(found.map((entry) => entry.provider)),
      () => setConnected([]),
    );
  }, [id, allowed]);

  if (loaded && !allowed) return <Navigate to="/team" replace />;
  if (!team) return null;

  return (
    <>
      <PageHeader
        title={t('settings.title', { name: team.name })}
        description={t('settings.description')}
      >
        <Link className="text-sm text-brand-text underline underline-offset-4" to="/team">
          {t('settings.back')}
        </Link>
      </PageHeader>
      <ErrorMessage>{error}</ErrorMessage>
      {settings && connected && <SettingsForm teamId={id} loaded={settings} connected={connected} />}
      {settings && connected && (
        // Saved on its own, so it comes after the settings' Save button.
        <div className="mt-10 border-t pt-10">
          <Sections>
            <ReferenceStoriesManager teamId={id} />
            <ChatChannel teamId={id} />
            <ChatBot teamId={id} />
          </Sections>
        </div>
      )}
    </>
  );
}
