// The errors people see in the web app, each with a code that never changes.
// `fail` (../http.ts) sends the code with the message, and the web app shows
// the message for that code in the person's language (apps/web/src/locales/*/
// errors.json), or the server's own words for an error without one. The
// message here is the English one the server sends, word for word: an error is
// given its code by what it says, so a message changed in one place has to be
// changed here too, or it loses its translation (errors.test.ts checks that).
//
// Only the common validation, permission and "not found" errors have a code so
// far. Errors from the trackers, and API errors that only scripts see, are in
// English only.

export const ERROR_MESSAGES = {
  // ── Permission ──────────────────────────────────────────────────────────
  'not-signed-in': 'Not signed in',
  'facilitator-only': 'Only the host can do that.',
  'facilitator-or-admin-only': 'Only the host, an owner or an admin can do that.',
  'admin-only': 'Only an owner or admin can change this.',
  'admin-only-default-cards': 'Only an owner or admin can choose the cards new sessions start with.',
  'admin-only-default-template':
    'Only an owner or admin can choose the template new retrospectives start with.',
  'instance-admin-only': 'Only instance administrators can do this.',
  'session-change-forbidden': 'Only whoever started the session, an owner or an admin can do that.',
  'session-delete-forbidden': 'Only whoever started the session, an owner or an admin can delete it.',
  'retrospective-delete-forbidden':
    'Only whoever started the retrospective, an owner or an admin can delete it.',
  'refinement-delete-forbidden': 'Only whoever started the meeting, an owner or an admin can delete it.',
  'health-check-delete-forbidden':
    'Only whoever started the health check, an owner or an admin can delete it.',
  'health-check-setup-forbidden':
    'Only whoever started the health check, the host, an owner or an admin can do that.',
  'standup-delete-forbidden': 'Only whoever started the stand-up, an owner or an admin can delete it.',
  'standup-questions-forbidden':
    'Only whoever started the stand-up, a team admin, an owner or an admin can change the questions.',
  'blocker-remove-forbidden':
    'Only whoever raised the blocker, the host, an owner or an admin can remove it.',

  // ── Validation ──────────────────────────────────────────────────────────
  'invalid-request': 'Invalid request.',
  'session-needs-name': 'A session needs a name.',
  'retrospective-needs-name': 'A retrospective needs a name.',
  'refinement-needs-name': 'A refinement meeting needs a name.',
  'health-check-needs-name': 'A health check needs a name.',
  'standup-needs-name': 'A stand-up needs a name.',
  'custom-board-needs-columns': 'A custom board needs its columns.',
  'custom-board-invalid':
    'A custom board needs 2 to 6 columns with different names of up to 40 characters, and prompts of up to 120.',
  'column-names-different': 'Column names must be different.',
  'column-not-on-retrospective': 'That column is not on this retrospective.',
  'template-unusable': 'That template cannot be used.',
  'cards-unusable': 'Those cards cannot be used.',
  'card-not-in-session': 'This session does not have that card.',
  'story-title-needed': 'Add at least one story title.',
  'story-title-too-long': 'Keep each story title to 200 characters or fewer.',
  'split-needs-titles': 'A split needs the titles of the new stories.',
  'guest-links-choice': 'Choose whether guest links are allowed.',
  'owner-not-in-organisation': 'The owner must be someone in the organisation.',
  'team-not-found': 'That team does not exist.',
  'not-a-date': 'That is not a date.',

  // ── Not found ───────────────────────────────────────────────────────────
  'session-not-found': 'Session not found.',
  'retrospective-not-found': 'Retrospective not found.',
  'refinement-not-found': 'Refinement meeting not found.',
  'health-check-not-found': 'Health check not found.',
  'standup-not-found': 'Stand-up not found.',
  'meeting-not-found': 'Meeting not found.',
  'standup-day-not-found': 'There is no stand-up for that day.',
  'story-not-found': 'Story not found.',
  'card-not-found': 'Card not found.',
  'group-not-found': 'Group not found.',
  'area-not-found': 'Area not found.',
  'criterion-not-found': 'Criterion not found.',
  'blocker-not-found': 'Blocker not found.',
  'action-item-not-found': 'Action item not found.',
  'person-not-in-organisation': 'That person is not in this organisation.',
  'person-not-in-standup': 'That person is not in this stand-up.',

  // ── Archived, and summaries asked for too early ─────────────────────────
  'session-archived': 'This session is archived. Restore it to make changes.',
  'retrospective-archived': 'This retrospective is archived. Restore it to make changes.',
  'refinement-archived': 'This meeting is archived. Restore it to make changes.',
  'health-check-archived': 'This health check is archived. Restore it to make changes.',
  'standup-archived': 'This stand-up is archived. Restore it to make changes.',
  'timer-meeting-archived': 'This meeting is archived. Restore it to use the timer.',
  'retrospective-summary-too-early': 'The summary is available once voting has ended.',
  'health-check-summary-too-early': 'The summary is available once the votes are revealed.',

  // ── Chat channels ───────────────────────────────────────────────────────
  'chat-not-slack-address':
    'That is not a Slack incoming webhook address. It starts with https://hooks.slack.com/services/.',
  'chat-not-teams-address': 'That is not a Microsoft Teams workflow or connector address.',
  'chat-address-needed': 'Paste the channel’s incoming webhook address.',
  'chat-not-connected': 'Connect a channel first.',
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

const CODES = new Map<string, ErrorCode>(
  Object.entries(ERROR_MESSAGES).map(([code, message]) => [message, code as ErrorCode]),
);

/** The code of an error people see, from what it says; undefined for one without a code. */
export const errorCodeOf = (message: string): ErrorCode | undefined => CODES.get(message);
