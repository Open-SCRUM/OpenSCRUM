import {
  trackerNames,
  type TrackerConnection,
  type TrackerIssue,
  type TrackerIssueFilterOptions,
  type TrackerProject,
  type TrackerProvider,
} from '@openscrum/shared';
import { Download } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, errorMessage } from '../api.ts';
import { useOrganisation } from '../organisation.ts';
import { ErrorMessage } from '../ui.tsx';

/**
 * Buttons for importing stories from each connected tracker, into a planning poker
 * session or, with `importPath`, to another meeting that takes stories the same way.
 */
export function ImportStories({ sessionId, importPath }: { sessionId?: string; importPath?: string }) {
  const { t } = useTranslation('planning');
  const { canManage } = useOrganisation();
  const [connections, setConnections] = useState<TrackerConnection[]>();
  const [importingFrom, setImportingFrom] = useState<TrackerProvider>();

  // Set when the connections could not be loaded, so it is not mistaken for none being connected.
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(() => {
    api<TrackerConnection[]>('GET', '/api/trackers').then(
      (result) => {
        setLoadFailed(false);
        setConnections(result);
      },
      () => setLoadFailed(true),
    );
  }, []);
  useEffect(load, [load]);

  if (loadFailed) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {t('import.loadFailed')}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setLoadFailed(false);
              load();
            }}
          >
            {t('home.tryAgain')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (!connections) return null;

  if (connections.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {canManage ? (
          <Trans
            t={t}
            i18nKey="import.connectAll"
            components={{
              a: <Link className="text-brand-text underline underline-offset-4" to="/settings" />,
            }}
          />
        ) : (
          t('import.askAdminAll')
        )}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {connections.map(({ provider }) => (
        <Button
          key={provider}
          variant="outline"
          size="sm"
          onClick={() => setImportingFrom(provider)}
        >
          <Download />
          {t('import.from', { name: trackerNames[provider] })}
        </Button>
      ))}
      {importingFrom && (
        <ImportDialog
          path={importPath ?? `/api/planning/sessions/${sessionId}/import`}
          provider={importingFrom}
          onClose={() => setImportingFrom(undefined)}
        />
      )}
    </div>
  );
}

/** Where an issue is in the list; issues no longer listed sort after those that are. */
const position = (issues: TrackerIssue[] | undefined, id: string) => {
  const index = issues?.findIndex((issue) => issue.id === id) ?? -1;
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
};

function ImportDialog({
  path,
  provider,
  onClose,
}: {
  path: string;
  provider: TrackerProvider;
  onClose: () => void;
}) {
  const { t } = useTranslation('planning');
  const fieldId = useId();
  const [projects, setProjects] = useState<TrackerProject[]>();
  // GitLab only: groups to narrow projects or import across a whole group.
  const [groups, setGroups] = useState<TrackerProject[]>();
  const [groupId, setGroupId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [search, setSearch] = useState('');
  // The filters start empty each time the picker opens; empty means all.
  // GitHub's and GitLab's milestone is its sprint.
  const [sprint, setSprint] = useState('');
  const [status, setStatus] = useState('');
  const [jql, setJql] = useState('');
  // GitHub and GitLab: a label, and closed issues instead of open ones.
  const [label, setLabel] = useState('');
  const [state, setState] = useState<'' | 'closed'>('');
  // GitLab only: an iteration (Premium/Ultimate).
  const [iteration, setIteration] = useState('');
  // Azure DevOps only: an area path, and WIQL.
  const [area, setArea] = useState('');
  const [wiql, setWiql] = useState('');
  const [filterOptions, setFilterOptions] = useState<TrackerIssueFilterOptions>();
  const [filtersError, setFiltersError] = useState<string>();
  const [issues, setIssues] = useState<TrackerIssue[]>();
  // Why the list could not be loaded, such as JQL that Jira would not run.
  const [listError, setListError] = useState<string>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();
  // Set to its name when the meeting's team chose somewhere that no longer exists in the tracker.
  const [missingDefault, setMissingDefault] = useState<string>();
  const [importing, setImporting] = useState(false);

  const name = trackerNames[provider];
  const base = `/api/trackers/${provider}`;

  // Opens on the project or team the meeting's team chose, if it has.
  useEffect(() => {
    const teamDefault = api<{ projectId: string; projectName: string } | null>(
      'GET',
      `${base}/team-default?${new URLSearchParams({ meeting: path })}`,
    ).catch(() => null);
    const loadedGroups =
      provider === 'gitlab'
        ? api<TrackerProject[]>('GET', '/api/trackers/gitlab/groups').catch(() => [] as TrackerProject[])
        : Promise.resolve(undefined);
    Promise.all([api<TrackerProject[]>('GET', `${base}/projects`), teamDefault, loadedGroups]).then(
      ([loaded, chosen, foundGroups]) => {
        setProjects(loaded);
        if (foundGroups) setGroups(foundGroups);
        const found = chosen && loaded.find((project) => project.id === chosen.projectId);
        setProjectId(found?.id ?? loaded[0]?.id ?? '');
        if (chosen && !found) setMissingDefault(chosen.projectName);
      },
      (failure: Error) => setError(failure.message),
    );
  }, [base, path, provider]);

  // The sprints or cycles and the statuses of the chosen project or team.
  useEffect(() => {
    if (!projectId) return;
    let stale = false;
    setFilterOptions(undefined);
    setFiltersError(undefined);
    api<TrackerIssueFilterOptions>('GET', `${base}/issue-filters?${new URLSearchParams({ project: projectId })}`).then(
      (loaded) => !stale && setFilterOptions(loaded),
      (failure: Error) => !stale && setFiltersError(failure.message),
    );
    return () => {
      stale = true;
    };
  }, [base, projectId]);

  // Reload the issues when the project or a filter changes, or shortly after typing stops.
  useEffect(() => {
    if (!projectId) return;
    let stale = false;
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ project: projectId, search, sprint, status });
      if (provider === 'jira') query.set('jql', jql);
      if (provider === 'github' || provider === 'gitlab') {
        query.set('label', label);
        query.set('state', state);
      }
      if (provider === 'gitlab') {
        query.set('iteration', iteration);
      }
      if (provider === 'azure') {
        query.set('area', area);
        query.set('wiql', wiql);
      }
      api<TrackerIssue[]>('GET', `${base}/issues?${query}`).then(
        (loaded) => {
          if (stale) return;
          setIssues(loaded);
          setListError(undefined);
        },
        (failure: Error) => {
          if (stale) return;
          setIssues([]);
          setListError(failure.message);
        },
      );
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [base, provider, projectId, search, sprint, status, jql, label, state, iteration, area, wiql]);

  const filtered = Boolean(search || sprint || status || jql || label || state || iteration || area || wiql);
  const clearFilters = () => {
    setSearch('');
    setSprint('');
    setStatus('');
    setJql('');
    setLabel('');
    setState('');
    setIteration('');
    setArea('');
    setWiql('');
  };

  const selectedGroup = groups?.find((group) => group.id === groupId);
  const visibleProjects =
    provider === 'gitlab' && selectedGroup && projects
      ? projects.filter(
          (project) =>
            project.name === selectedGroup.name || project.name.startsWith(`${selectedGroup.name}/`),
        )
      : (projects ?? []);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };

  const importSelected = async () => {
    setImporting(true);
    const failure = await errorMessage(
      api('POST', path, {
        provider,
        // In the order shown in the list, whatever order they were ticked in.
        issueIds: [...selected].sort((a, b) => position(issues, a) - position(issues, b)),
      }),
    );
    setImporting(false);
    if (failure) setError(failure);
    else onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('import.from', { name })}</DialogTitle>
          <DialogDescription>
            {t('import.description')}
          </DialogDescription>
        </DialogHeader>
        <ErrorMessage>{error}</ErrorMessage>
        {missingDefault && (
          <p className="text-sm text-muted-foreground">
            {t(`import.missingDefault.${provider}`, { project: missingDefault, name })}
          </p>
        )}

        {projects && projects.length === 0 && (
          <p className="text-muted-foreground">
            {t(`import.noGroups.${provider}`, { name })}
          </p>
        )}

        {projects && projects.length > 0 && (
          <>
            {provider === 'gitlab' && groups && groups.length > 0 && (
              <div className="space-y-2">
                <Label htmlFor={`${fieldId}-gitlab-group`}>{t('import.gitlabGroup')}</Label>
                <NativeSelect
                  id={`${fieldId}-gitlab-group`}
                  className="w-full"
                  value={groupId}
                  onChange={(event) => {
                    const nextGroupId = event.target.value;
                    setGroupId(nextGroupId);
                    setIssues(undefined);
                    setSelected(new Set());
                    setSprint('');
                    setIteration('');
                    setLabel('');
                    if (nextGroupId) {
                      setProjectId(nextGroupId);
                    } else {
                      setProjectId(projects[0]?.id ?? '');
                    }
                  }}
                >
                  <NativeSelectOption value="">{t('import.anyGitLabGroup')}</NativeSelectOption>
                  {groups.map((group) => (
                    <NativeSelectOption key={group.id} value={group.id}>
                      {group.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor={`${fieldId}-project`}>{t(`import.group.${provider}`)}</Label>
                <NativeSelect
                  id={`${fieldId}-project`}
                  className="w-full"
                  value={projectId}
                  onChange={(event) => {
                    setProjectId(event.target.value);
                    setIssues(undefined);
                    setSelected(new Set());
                    // Sprints and statuses belong to a project or team, milestones and labels to a repository,
                    // iterations to a GitLab project/group, and area paths to an Azure DevOps project.
                    setSprint('');
                    setStatus('');
                    setLabel('');
                    setIteration('');
                    setArea('');
                  }}
                >
                  {selectedGroup && (
                    <NativeSelectOption value={selectedGroup.id}>
                      {t('import.allProjectsInGroup', { group: selectedGroup.name })}
                    </NativeSelectOption>
                  )}
                  {visibleProjects.map((project) => (
                    <NativeSelectOption key={project.id} value={project.id}>
                      {project.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-2">
                <Label htmlFor={`${fieldId}-search`}>{t('import.searchAny')}</Label>
                <Input
                  id={`${fieldId}-search`}
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </div>

            {/* The filters for the list, in one row beneath the project and search. */}
            {(provider === 'jira' ||
              provider === 'github' ||
              provider === 'gitlab' ||
              provider === 'azure' ||
              filterOptions?.sprints ||
              filterOptions?.statuses.length ||
              filtered) && (
              <div className="flex flex-wrap items-end gap-4 sm:flex-nowrap">
                {(provider === 'github' || provider === 'gitlab') && filterOptions?.milestones && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-1">
                    <Label htmlFor={`${fieldId}-milestone`}>{t('import.milestone')}</Label>
                    <NativeSelect
                      id={`${fieldId}-milestone`}
                      className="w-full"
                      value={sprint}
                      onChange={(event) => setSprint(event.target.value)}
                    >
                      <NativeSelectOption value="">{t('import.anyMilestone')}</NativeSelectOption>
                      {filterOptions.milestones.map((milestone) => (
                        <NativeSelectOption key={milestone.id} value={milestone.id}>
                          {milestone.name}
                        </NativeSelectOption>
                      ))}
                      <NativeSelectOption value="backlog">{t('import.noMilestone')}</NativeSelectOption>
                    </NativeSelect>
                  </div>
                )}
                {provider === 'gitlab' && filterOptions?.iterations && filterOptions.iterations.length > 0 && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-1">
                    <Label htmlFor={`${fieldId}-iteration`}>{t('import.iteration')}</Label>
                    <NativeSelect
                      id={`${fieldId}-iteration`}
                      className="w-full"
                      value={iteration}
                      onChange={(event) => setIteration(event.target.value)}
                    >
                      <NativeSelectOption value="">{t('import.anyIteration')}</NativeSelectOption>
                      {filterOptions.iterations.map((each) => (
                        <NativeSelectOption key={each.id} value={each.id}>
                          {each.name}
                        </NativeSelectOption>
                      ))}
                      <NativeSelectOption value="backlog">{t('import.noIteration')}</NativeSelectOption>
                    </NativeSelect>
                  </div>
                )}
                {(provider === 'github' || provider === 'gitlab') && filterOptions?.labels && filterOptions.labels.length > 0 && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-1">
                    <Label htmlFor={`${fieldId}-label`}>{t('import.label')}</Label>
                    <NativeSelect
                      id={`${fieldId}-label`}
                      className="w-full"
                      value={label}
                      onChange={(event) => setLabel(event.target.value)}
                    >
                      <NativeSelectOption value="">{t('import.anyLabel')}</NativeSelectOption>
                      {filterOptions.labels.map((name) => (
                        <NativeSelectOption key={name} value={name}>
                          {name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                )}
                {(provider === 'github' || provider === 'gitlab') && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-1">
                    <Label htmlFor={`${fieldId}-state`}>{t('import.state')}</Label>
                    <NativeSelect
                      id={`${fieldId}-state`}
                      className="w-full"
                      value={state}
                      onChange={(event) => setState(event.target.value === 'closed' ? 'closed' : '')}
                    >
                      <NativeSelectOption value="">{t('import.stateOpen')}</NativeSelectOption>
                      <NativeSelectOption value="closed">{t('import.stateClosed')}</NativeSelectOption>
                    </NativeSelect>
                  </div>
                )}
                {filterOptions?.sprints && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-1">
                    <Label htmlFor={`${fieldId}-sprint`}>{t(`import.sprint.${provider}`)}</Label>
                    <NativeSelect
                      id={`${fieldId}-sprint`}
                      className="w-full"
                      value={sprint}
                      onChange={(event) => setSprint(event.target.value)}
                    >
                      <NativeSelectOption value="">{t(`import.anySprint.${provider}`)}</NativeSelectOption>
                      {filterOptions.sprints.current && (
                        <NativeSelectOption value={filterOptions.sprints.current.id}>
                          {t('import.currentSprint', { name: filterOptions.sprints.current.name })}
                        </NativeSelectOption>
                      )}
                      {filterOptions.sprints.next && (
                        <NativeSelectOption value={filterOptions.sprints.next.id}>
                          {t('import.nextSprint', { name: filterOptions.sprints.next.name })}
                        </NativeSelectOption>
                      )}
                      <NativeSelectOption value="backlog">{t(`import.backlog.${provider}`)}</NativeSelectOption>
                    </NativeSelect>
                  </div>
                )}
                {filterOptions && filterOptions.statuses.length > 0 && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-1">
                    <Label htmlFor={`${fieldId}-status`}>{t('import.status')}</Label>
                    <NativeSelect
                      id={`${fieldId}-status`}
                      className="w-full"
                      value={status}
                      onChange={(event) => setStatus(event.target.value)}
                    >
                      <NativeSelectOption value="">{t('import.anyStatus')}</NativeSelectOption>
                      {filterOptions.statuses.map((option) => (
                        <NativeSelectOption key={option.id} value={option.id}>
                          {option.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                )}
                {provider === 'azure' && filterOptions?.areas && filterOptions.areas.length > 1 && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-1">
                    <Label htmlFor={`${fieldId}-area`}>{t('import.area')}</Label>
                    <NativeSelect
                      id={`${fieldId}-area`}
                      className="w-full"
                      value={area}
                      onChange={(event) => setArea(event.target.value)}
                    >
                      <NativeSelectOption value="">{t('import.anyArea')}</NativeSelectOption>
                      {filterOptions.areas.map((path) => (
                        <NativeSelectOption key={path} value={path}>
                          {path}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                )}
                {provider === 'azure' && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-[2]">
                    <Label htmlFor={`${fieldId}-wiql`}>{t('import.wiql')}</Label>
                    <Input
                      id={`${fieldId}-wiql`}
                      className="font-mono"
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={t('import.wiqlPlaceholder')}
                      aria-invalid={Boolean(listError && wiql) || undefined}
                      value={wiql}
                      onChange={(event) => setWiql(event.target.value)}
                    />
                  </div>
                )}
                {provider === 'jira' && (
                  <div className="w-full min-w-0 space-y-2 sm:flex-[2]">
                    <Label htmlFor={`${fieldId}-jql`}>{t('import.jql')}</Label>
                    <Input
                      id={`${fieldId}-jql`}
                      className="font-mono"
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={t('import.jqlPlaceholder')}
                      aria-invalid={Boolean(listError && jql) || undefined}
                      value={jql}
                      onChange={(event) => setJql(event.target.value)}
                    />
                  </div>
                )}
                {filtered && (
                  <Button variant="ghost" className="shrink-0" onClick={clearFilters}>
                    {t('import.clearFilters')}
                  </Button>
                )}
              </div>
            )}
            {filtersError && (
              <p className="text-sm text-muted-foreground">
                {t(provider === 'github' || provider === 'gitlab' ? 'import.filtersFailedGitHub' : 'import.filtersFailed', { error: filtersError })}
              </p>
            )}

            {/* The results keep one height whatever they hold, so the dialog
                and its buttons do not jump while searching. */}
            {!issues ? (
              <p className="grid h-72 place-items-center rounded-lg border border-dashed text-muted-foreground">
                {t('import.loading')}
              </p>
            ) : listError ? (
              <p
                role="alert"
                className="grid h-72 place-items-center overflow-y-auto rounded-lg border border-dashed px-6 text-center text-sm text-destructive"
              >
                {listError}
              </p>
            ) : issues.length === 0 ? (
              <p className="grid h-72 place-items-center rounded-lg border border-dashed text-muted-foreground">
                {t(state === 'closed' ? 'import.noneClosed' : 'import.none')}
              </p>
            ) : (
              <ul className="h-72 divide-y overflow-y-auto rounded-lg border">
                {issues.map((issue) => (
                  <li key={issue.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-accent">
                      <Checkbox
                        className="mt-0.5"
                        checked={selected.has(issue.id)}
                        onCheckedChange={() => toggle(issue.id)}
                      />
                      <span className="text-sm">
                        <span className="font-semibold text-muted-foreground">{issue.key}</span>{' '}
                        {issue.title}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel', { ns: 'common' })}
          </Button>
          <Button disabled={selected.size === 0 || importing} onClick={importSelected}>
            {selected.size === 0 ? t('import.submit') : t('import.submitCount', { count: selected.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
