import {
  signInDirectoryNames,
  type DirectoryImport,
  type SignInConnection,
  type SignInProvider,
} from '@openscrum/shared';
import { Download } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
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
import { api, errorMessage } from '../api.ts';
import { ErrorMessage, Section } from '../ui.tsx';

/** How many matching people the list shows at once; searching finds the rest. */
const SHOWN = 200;

/** The reasons a provider can send an admin back with, which have a message of their own. */
const reasons = ['cancelled', 'not_admin', 'wrong_tenant'];

/**
 * Adding people from the organisation's connected Microsoft Entra ID or
 * Google Workspace. Only for owners and admins, and only once one is
 * connected. `onAdded` reloads the members list.
 */
export function ImportPeople({ onAdded }: { onAdded: () => Promise<unknown> }) {
  const { t } = useTranslation('team');
  const [connections, setConnections] = useState<SignInConnection[]>();
  const [error, setError] = useState<string>();
  const [added, setAdded] = useState<number>();
  const [params, setParams] = useSearchParams();
  // Set when the provider sends an admin back here.
  const [returned] = useState(() => ({
    id: params.get('import'),
    error: params.get('import-error'),
    provider: params.get('provider') as SignInProvider | null,
  }));
  const [importId, setImportId] = useState(returned.id);

  useEffect(() => {
    api<SignInConnection[]>('GET', '/api/sign-in-connections').then(setConnections, () =>
      setConnections([]),
    );
    // Only act on coming back once, not again after a reload.
    if (params.has('import') || params.has('import-error')) setParams({}, { replace: true });
  }, []);

  if (!connections || connections.length === 0) return null;

  const start = async (provider: SignInProvider) => {
    setError(undefined);
    try {
      const { url } = await api<{ url: string }>(
        'POST',
        `/api/sign-in-connections/${provider}/import`,
      );
      window.location.assign(url);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  const returnedName = returned.provider && signInDirectoryNames[returned.provider];

  return (
    <Section
      title={t('import.title')}
      description={t('import.description')}
    >
      <div className="space-y-4">
        {added !== undefined && (
          <Alert>
            <AlertDescription>
              {t('import.added', { count: added })}
            </AlertDescription>
          </Alert>
        )}
        {returned.error && returnedName && (
          <ErrorMessage>
            {reasons.includes(returned.error)
              ? t(`import.reasons.${returned.error}`, { name: returnedName })
              : t('import.failed', { name: returnedName })}
          </ErrorMessage>
        )}
        <ErrorMessage>{error}</ErrorMessage>
        <p className="text-sm text-muted-foreground">
          {t('import.explanation')}
        </p>
        <div className="flex flex-wrap gap-2">
          {connections.map(({ provider }) => (
            <Button key={provider} variant="outline" onClick={() => start(provider)}>
              <Download />
              {t('import.importFrom', { name: signInDirectoryNames[provider] })}
            </Button>
          ))}
        </div>
      </div>
      {importId && (
        <ChoosePeople
          id={importId}
          onClose={() => setImportId(null)}
          onAdded={async (count) => {
            setImportId(null);
            setAdded(count);
            await onAdded();
          }}
        />
      )}
    </Section>
  );
}

/** Choosing whom to add from the people fetched from the directory. */
function ChoosePeople({
  id,
  onClose,
  onAdded,
}: {
  id: string;
  onClose: () => void;
  onAdded: (count: number) => Promise<void>;
}) {
  const { t } = useTranslation('team');
  const fieldId = useId();
  const [directory, setDirectory] = useState<DirectoryImport>();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    api<DirectoryImport>('GET', `/api/directory-imports/${encodeURIComponent(id)}`).then(
      setDirectory,
      (failure: Error) => setError(failure.message),
    );
  }, [id]);

  const name = directory ? signInDirectoryNames[directory.provider] : t('import.yourDirectory');
  const query = search.trim().toLowerCase();
  const matching = (directory?.people ?? []).filter(
    (person) =>
      !query || person.name.toLowerCase().includes(query) || person.email.includes(query),
  );
  const shown = matching.slice(0, SHOWN);
  const choosable = shown.filter((person) => !person.member);
  const allChosen = choosable.length > 0 && choosable.every((person) => selected.has(person.email));

  const toggle = (email: string) => {
    const next = new Set(selected);
    if (!next.delete(email)) next.add(email);
    setSelected(next);
  };

  const chooseAll = () => {
    const next = new Set(selected);
    for (const person of choosable) {
      if (allChosen) next.delete(person.email);
      else next.add(person.email);
    }
    setSelected(next);
  };

  const add = async () => {
    setAdding(true);
    let count = 0;
    const failure = await errorMessage(
      api<{ added: number }>('POST', `/api/directory-imports/${encodeURIComponent(id)}`, {
        emails: [...selected],
      }).then((result) => {
        count = result.added;
      }),
    );
    setAdding(false);
    if (failure) setError(failure);
    else await onAdded(count);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('import.importFrom', { name })}</DialogTitle>
          <DialogDescription>
            {t('import.chooseDescription')}
          </DialogDescription>
        </DialogHeader>
        <ErrorMessage>{error}</ErrorMessage>

        {directory && directory.people.length === 0 && (
          <p className="text-muted-foreground">
            {t('import.nobodyInDirectory', { name })}
          </p>
        )}

        {directory && directory.people.length > 0 && (
          <>
            <div className="space-y-2">
              <Label htmlFor={`${fieldId}-search`}>{t('import.search')}</Label>
              <Input
                id={`${fieldId}-search`}
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <span>
                {matching.length > SHOWN
                  ? t('import.showing', { shown: SHOWN, total: matching.length })
                  : t('people', { count: matching.length })}
              </span>
              {choosable.length > 0 && (
                <Button variant="ghost" size="sm" onClick={chooseAll}>
                  {allChosen ? t('import.clearThese') : t('import.chooseAll')}
                </Button>
              )}
            </div>

            {/* The list keeps one height whatever it holds, so the dialog and
                its buttons do not jump while searching. */}
            {shown.length === 0 ? (
              <p className="grid h-72 place-items-center rounded-lg border border-dashed text-muted-foreground">
                {t('import.nobodyMatches')}
              </p>
            ) : (
              <ul className="h-72 divide-y overflow-y-auto rounded-lg border">
                {shown.map((person) => (
                  <li key={person.email}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-accent has-disabled:cursor-default has-disabled:hover:bg-transparent">
                      <Checkbox
                        className="mt-0.5"
                        checked={person.member || selected.has(person.email)}
                        disabled={person.member}
                        onCheckedChange={() => toggle(person.email)}
                      />
                      <span className="min-w-0 text-sm">
                        <span className="block font-medium wrap-anywhere">{person.name}</span>
                        <span className="block wrap-anywhere text-muted-foreground">
                          {person.email}
                          {person.member && t('import.alreadyMember')}
                        </span>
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
          <Button disabled={selected.size === 0 || adding} onClick={add}>
            {selected.size === 0
              ? t('import.addNone')
              : t('import.add', { count: selected.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
