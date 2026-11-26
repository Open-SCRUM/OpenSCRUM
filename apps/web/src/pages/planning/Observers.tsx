import type { PlanningRole } from '@openscrum/shared';
import { Eye, UserCog } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

/**
 * Those watching the session without voting, in a row of their own apart
 * from the voters' tiles: they are not waited for and are left out of the
 * spread. Anyone here can switch themselves between voting and watching
 * (`canChooseOwn`), and whoever runs the session can switch anyone here
 * (`canChooseAny`). The shared screen only says who is watching.
 */
export function Observers({
  people,
  observers,
  you,
  canChooseOwn,
  canChooseAny,
  presenting,
  onChange,
  className,
}: {
  /** Everyone with the session open. */
  people: { userId: string; name: string }[];
  /** The ids of those who watch, here or not. */
  observers: string[];
  you: string;
  canChooseOwn: boolean;
  canChooseAny: boolean;
  presenting: boolean;
  /** Sets the viewer's own role, or with `personId` someone else's. */
  onChange: (role: PlanningRole, personId?: string) => void;
  className?: string;
}) {
  const { t, i18n } = useTranslation('planning');
  const watching = people.filter((person) => observers.includes(person.userId));
  const observing = observers.includes(you);
  const chooseOwn = canChooseOwn && !presenting;
  const chooseAny = canChooseAny && !presenting && people.length > 0;
  if (watching.length === 0 && !chooseOwn && !chooseAny) return null;

  const names = new Intl.ListFormat(i18n.resolvedLanguage, { style: 'long', type: 'conjunction' }).format(
    watching.map((person) => person.name),
  );
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-muted',
        presenting ? 'justify-center text-lg' : 'text-sm',
        className,
      )}
    >
      {watching.length > 0 && (
        <p className="flex min-w-0 items-center gap-1.5">
          <Eye aria-hidden className="size-4 shrink-0" />
          <span className="wrap-anywhere">{t('observers.watching', { names })}</span>
        </p>
      )}
      {chooseOwn && (
        <Button variant="ghost" size="sm" onClick={() => onChange(observing ? 'voter' : 'observer')}>
          {observing ? t('observers.vote') : t('observers.watch')}
        </Button>
      )}
      {chooseAny && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">
              <UserCog />
              {t('observers.whoVotes')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-max max-w-80">
            <DropdownMenuLabel className="font-normal text-fg-muted">{t('observers.whoVotesHint')}</DropdownMenuLabel>
            {people.map((person) => (
              <DropdownMenuCheckboxItem
                key={person.userId}
                checked={!observers.includes(person.userId)}
                // The menu stays open, so several people can be switched in turn.
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(checked) => onChange(checked ? 'voter' : 'observer', person.userId)}
              >
                <span className="wrap-anywhere">{person.name}</span>
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
