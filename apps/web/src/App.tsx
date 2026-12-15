import { useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router';
import { authClient } from './auth-client.ts';
import { AppShell } from './components/AppShell.tsx';
import { SourceFooter } from './components/SourceLink.tsx';
import { isLocale, setLocale } from './i18n/index.ts';
import { Account } from './pages/Account.tsx';
import { Actions } from './pages/actions/Actions.tsx';
import { Capacity } from './pages/capacity/Capacity.tsx';
import { ConfidenceVotePage } from './pages/confidence/ConfidenceVotePage.tsx';
import { ConfidenceVotes } from './pages/confidence/ConfidenceVotes.tsx';
import { DesktopCallback, DesktopHandoff, DesktopSignIn } from './pages/DesktopAuth.tsx';
import { Guest, GuestSession } from './pages/Guest.tsx';
import { ForgotPassword } from './pages/ForgotPassword.tsx';
import { Home } from './pages/Home.tsx';
import { Insights } from './pages/Insights.tsx';
import { InstanceSettings } from './pages/instance/InstanceSettings.tsx';
import { OperatorDashboard } from './pages/instance/OperatorDashboard.tsx';
import { Invitation } from './pages/Invitation.tsx';
import { NoOrganisation } from './pages/NoOrganisation.tsx';
import { InviteStep } from './components/onboarding/InviteStep.tsx';
import { PlanningSession } from './pages/PlanningSession.tsx';
import { PlanningSessions } from './pages/planning/PlanningSessions.tsx';
import { ResetPassword } from './pages/ResetPassword.tsx';
import { HealthCheck } from './pages/health-checks/HealthCheck.tsx';
import { HealthChecks } from './pages/health-checks/HealthChecks.tsx';
import { HealthHistory } from './pages/health-checks/HealthHistory.tsx';
import { Standup } from './pages/standups/Standup.tsx';
import { Standups } from './pages/standups/Standups.tsx';
import { Refinement } from './pages/refinement/Refinement.tsx';
import { Refinements } from './pages/refinement/Refinements.tsx';
import { Retrospective } from './pages/retrospectives/Retrospective.tsx';
import { Retrospectives } from './pages/retrospectives/Retrospectives.tsx';
import { SprintReview } from './pages/sprint-reviews/SprintReview.tsx';
import { SprintReviews } from './pages/sprint-reviews/SprintReviews.tsx';
import { SprintHub } from './pages/sprints/SprintHub.tsx';
import { Sprints } from './pages/sprints/Sprints.tsx';
import { ScheduledMeeting } from './components/ScheduleNext.tsx';
import { Setup } from './pages/setup/Setup.tsx';
import { useSetupOpen } from './pages/setup/useSetupOpen.ts';
import { Settings } from './pages/Settings.tsx';
import { AuditLogPage } from './pages/AuditLog.tsx';
import { SignIn } from './pages/SignIn.tsx';
import { CheckYourEmail, SignUp } from './pages/SignUp.tsx';
import { Team } from './pages/Team.tsx';
import { TeamSettings } from './pages/teams/TeamSettings.tsx';

function ServerRedirect({ to }: { to: string }) {
  useEffect(() => {
    window.location.assign(to);
  }, [to]);
  return null;
}

export function App() {
  const { data: session, isPending } = authClient.useSession();
  // The language chosen on the account wins over this browser's, so that it follows
  // the person to every device.
  const accountLocale = session?.user.locale;
  useEffect(() => {
    if (isLocale(accountLocale)) void setLocale(accountLocale);
  }, [accountLocale]);
  const { pathname } = useLocation();
  const setup = useSetupOpen(pathname);
  // After signing in, return to the `redirect` parameter if it is a local path.
  const redirect = useSearchParams()[0].get('redirect');
  const afterSignIn = redirect?.startsWith('/') && !redirect.startsWith('//') ? redirect : '/';

  if ((isPending && !session) || !setup) return null;
  // Until the first account exists, every page leads to the setup wizard.
  if (setup.open && !pathname.startsWith('/setup')) return <Navigate to="/setup" replace />;

  const alreadySignedIn = afterSignIn.startsWith('/api/') ? (
    <ServerRedirect to={afterSignIn} />
  ) : (
    <Navigate to={afterSignIn} replace />
  );

  /** Shows `page` to someone signed in to an organisation, or the step they need first. */
  const forMembers = (page: ReactNode) => {
    if (!session) {
      const signIn = pathname === '/' ? '/sign-in' : `/sign-in?redirect=${encodeURIComponent(pathname)}`;
      return <Navigate to={signIn} replace />;
    }
    if (session.session.activeOrganizationId) return page;
    // Someone with no organisation can still reach their account, to export or delete it.
    return pathname === '/account' ? <Account standalone /> : <NoOrganisation />;
  };

  return (
    <Routes>
      <Route path="/setup/:step?" element={<Setup setup={setup} />} />
      <Route path="/sign-in" element={session ? alreadySignedIn : <SignIn />} />
      <Route path="/sign-up" element={session ? alreadySignedIn : <SignUp />} />
      <Route path="/check-your-email" element={<CheckYourEmail />} />
      <Route path="/forgot-password" element={session ? alreadySignedIn : <ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/desktop/sign-in" element={<DesktopSignIn />} />
      <Route path="/desktop/callback" element={<DesktopCallback />} />
      <Route path="/desktop/handoff" element={<DesktopHandoff />} />
      <Route path="/invitations/:id" element={<Invitation />} />
      {/* Guests have no account, so these sit outside the app shell. */}
      <Route element={<SourceFooter />}>
        <Route path="/join/:link" element={<Guest />} />
        <Route path="/guest/:id" element={<GuestSession />} />
        <Route path="/guest/retrospectives/:id" element={<GuestSession kind="retrospective" />} />
        <Route path="/guest/refinement/:id" element={<GuestSession kind="refinement" />} />
        <Route path="/guest/health-checks/:id" element={<GuestSession kind="health-check" />} />
        <Route path="/guest/sprint-reviews/:id" element={<GuestSession kind="sprint-review" />} />
        <Route path="/guest/confidence-votes/:id" element={<GuestSession kind="confidence-vote" />} />
      </Route>
      {/* The first run's invite step, after naming a new organisation, is shown on its own. */}
      <Route path="/welcome" element={forMembers(<InviteStep />)} />
      {/* Everything inside the app shares the header and the loaded organisation. */}
      <Route element={forMembers(<AppShell />)}>
        <Route path="/" element={<Home />} />
        <Route path="/team" element={<Team />} />
        <Route path="/team/:id/settings" element={<TeamSettings />} />
        <Route path="/insights" element={<Insights />} />
        <Route path="/actions" element={<Actions />} />
        <Route path="/account" element={<Account />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/settings/audit-log" element={<AuditLogPage />} />
        <Route path="/instance" element={<InstanceSettings />} />
        <Route path="/instance/operator" element={<OperatorDashboard />} />
        <Route path="/sprints" element={<Sprints />} />
        <Route path="/sprints/:id" element={<SprintHub />} />
        <Route path="/planning" element={<PlanningSessions />} />
        <Route path="/planning/:id" element={<PlanningSession />} />
        <Route path="/confidence-votes" element={<ConfidenceVotes />} />
        <Route path="/confidence-votes/:id" element={<ConfidenceVotePage />} />
        <Route path="/refinement" element={<Refinements />} />
        <Route path="/refinement/:id" element={<Refinement />} />
        <Route path="/sprint-reviews" element={<SprintReviews />} />
        <Route path="/sprint-reviews/:id" element={<SprintReview />} />
        <Route path="/retrospectives" element={<Retrospectives />} />
        <Route path="/retrospectives/:id" element={<Retrospective />} />
        <Route path="/health-checks" element={<HealthChecks />} />
        <Route path="/health-checks/history" element={<HealthHistory />} />
        <Route path="/health-checks/:id" element={<HealthCheck />} />
        <Route path="/scheduled/:id" element={<ScheduledMeeting />} />
        <Route path="/standups" element={<Standups />} />
        <Route path="/standups/:id/:day?" element={<Standup />} />
        <Route path="/capacity/:planId?" element={<Capacity />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
