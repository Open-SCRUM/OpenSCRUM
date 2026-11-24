import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { PageHeader } from '../../ui.tsx';
import { useTeams } from '../teams/useTeams.ts';
import { CapacityPlan } from './CapacityPlan.tsx';
import { ChooseSprint } from './ChooseSprint.tsx';

/**
 * Capacity planning, used at the start of sprint planning: how much a team can
 * take on, from who is away and how much it gets done. `/capacity` is where to
 * choose a team and a sprint; `/capacity/:id` is one plan, which the team fills
 * in together.
 */
export function Capacity() {
  const { t } = useTranslation('capacity');
  const { planId } = useParams();
  const [params, setParams] = useSearchParams();
  const { defaultTeamId, loaded } = useTeams();

  if (planId) return <CapacityPlan id={planId} />;
  // The team in the address, otherwise the person's usual one.
  const team = params.get('team') ?? defaultTeamId ?? 'organisation';

  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      {/* Wait for the teams, so the usual team is not flashed up and then changed. */}
      {loaded && <ChooseSprint team={team} onTeam={(value) => setParams({ team: value }, { replace: true })} />}
    </>
  );
}
