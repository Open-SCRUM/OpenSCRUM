import {
  trackerNames,
  type ActionIssueType,
  type RetroSendTarget,
  type TrackerProject,
  type TrackerProvider,
} from '@openscrum/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api } from '../../api.ts';
import { Button, ErrorMessage } from '../../ui.tsx';

/** A place in a tracker that issues are created in. */
export type ChosenDestination = {
  provider: TrackerProvider;
  projectId: string;
  projectName: string;
  /** Jira only. */
  issueTypeId?: string;
  issueTypeName?: string;
};

/**
 * Asks where in a tracker new issues go: a Linear team, a GitHub repository,
 * an Azure DevOps project or one of its teams (whose area path new work items
 * get), or a Jira project and the type of issue to create. It starts at each tracker's default
 * (`destination`), and offers a choice of tracker when there is more than one.
 * Retrospective action items and stories created from a meeting both use it.
 */
export function ChooseDestination({
  targets,
  title,
  description,
  submitLabel,
  onClose,
  onSubmit,
}: {
  /** The trackers to choose from, each with where it creates issues by default. At least one. */
  targets: RetroSendTarget[];
  /** The dialog's title, for the tracker chosen. */
  title: (tracker: string) => string;
  description: ReactNode;
  submitLabel: string;
  onClose: () => void;
  /** Acts on the choice. Resolves with what went wrong, which is shown, or nothing. */
  onSubmit: (destination: ChosenDestination) => Promise<string | undefined>;
}) {
  const { t } = useTranslation('retrospectives');
  const [provider, setProvider] = useState(targets[0]!.provider);
  const target = targets.find((entry) => entry.provider === provider) ?? targets[0]!;
  const [projects, setProjects] = useState<TrackerProject[]>();
  const [projectId, setProjectId] = useState(target.destination?.projectId ?? '');
  const [issueTypes, setIssueTypes] = useState<ActionIssueType[]>();
  const [issueTypeId, setIssueTypeId] = useState(target.destination?.issueTypeId ?? '');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setProjects(undefined);
    api<TrackerProject[]>('GET', `/api/retrospectives/send/${provider}/projects`).then(
      (found) => {
        setProjects(found);
        // The default, unless it is no longer there.
        setProjectId((current) => (found.some((entry) => entry.id === current) ? current : (found[0]?.id ?? '')));
      },
      (failure: Error) => setError(failure.message),
    );
  }, [provider]);

  // Jira creates issues of a type, which depends on the project.
  useEffect(() => {
    if (provider !== 'jira' || !projectId) return;
    setIssueTypes(undefined);
    api<ActionIssueType[]>(
      'GET',
      `/api/retrospectives/send/jira/projects/${encodeURIComponent(projectId)}/issue-types`,
    ).then(
      (found) => {
        setIssueTypes(found);
        setIssueTypeId((current) =>
          found.some((type) => type.id === current) ? current : (found[0]?.id ?? ''),
        );
      },
      (failure: Error) => setError(failure.message),
    );
  }, [provider, projectId]);

  const project = projects?.find((entry) => entry.id === projectId);
  const issueType = issueTypes?.find((entry) => entry.id === issueTypeId);
  // Only Jira needs an issue type.
  const ready = project && (provider !== 'jira' || issueType);

  const choose = (next: TrackerProvider) => {
    const chosen = targets.find((entry) => entry.provider === next);
    setProvider(next);
    setProjectId(chosen?.destination?.projectId ?? '');
    setIssueTypeId(chosen?.destination?.issueTypeId ?? '');
    setIssueTypes(undefined);
    setError(undefined);
  };

  const submit = async () => {
    if (!project) return;
    setPending(true);
    const failure = await onSubmit({
      provider,
      projectId: project.id,
      projectName: project.name,
      ...(provider === 'jira' && { issueTypeId: issueType?.id, issueTypeName: issueType?.name }),
    });
    setPending(false);
    setError(failure);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title(trackerNames[provider])}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {targets.length > 1 && (
            <div className="space-y-2">
              <Label htmlFor="send-tracker">{t('destination.tracker')}</Label>
              <NativeSelect
                id="send-tracker"
                className="w-full"
                value={provider}
                disabled={pending}
                onChange={(event) => choose(event.target.value as TrackerProvider)}
              >
                {targets.map((entry) => (
                  <option key={entry.provider} value={entry.provider}>
                    {trackerNames[entry.provider]}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="send-project">
              {provider === 'linear'
                ? t('destination.team')
                : provider === 'github'
                  ? t('destination.repository')
                  : provider === 'azure'
                    ? t('destination.projectOrTeam')
                    : t('destination.project')}
            </Label>
            <NativeSelect
              id="send-project"
              className="w-full"
              value={projectId}
              disabled={!projects || pending}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {projects?.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          {provider === 'jira' && (
            <div className="space-y-2">
              <Label htmlFor="send-issue-type">{t('destination.issueType')}</Label>
              <NativeSelect
                id="send-issue-type"
                className="w-full"
                value={issueTypeId}
                disabled={!issueTypes || pending}
                onChange={(event) => setIssueTypeId(event.target.value)}
              >
                {issueTypes?.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          <ErrorMessage>{error}</ErrorMessage>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={pending} onClick={onClose}>
              {t('cancel', { ns: 'common' })}
            </Button>
            <Button disabled={!ready} loading={pending} onClick={submit}>
              {submitLabel}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
