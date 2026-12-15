# Data retention

Retrospective cards hold candid feedback, and stories imported from Jira or Linear carry copies of issue descriptions. Many organisations have a policy on how long such data may be kept. OpenSCRUM can delete old meetings automatically, so nobody has to remember to.

An **owner** or **admin** turns this on under **Settings → Keeping meetings**. Other members do not see the section at all.

## What gets deleted

It is **off** by default: until someone turns it on, nothing is ever deleted.

When it is on, you choose how long a meeting may go without a change: 30, 90, 180 or 365 days, or any number of days from 7 up. Once a meeting has gone longer than that without a change, it is deleted once a day, together with everything in it:

- [planning poker](./planning-poker) sessions, with their stories, votes and guests
- [retrospectives](./retrospectives), with their cards, groups, votes, action items and guests, except [open action items](#open-action-items)
- [refinement](./refinement) meetings, with their stories, notes, acceptance criteria, answers and guests
- [team health checks](./health-checks), with their areas, votes, notes, action items and guests, except [open action items](#open-action-items)
- [sprint reviews](./sprint-reviews), with their demo agenda items, stakeholder feedback, reactions, sprint goal notes, action items and guests, except [open action items](#open-action-items)
- days of [stand-ups](./standups), with their answers, ticked issues and blockers. The stand-up itself stays, because it recurs, and so do action items that are not done or dropped yet

[Scheduled meetings](./retrospectives#scheduling-the-next-one) are settings, like a stand-up, so a series still to come, or paused, is never old: the meetings it creates are, by the rules above. A meeting scheduled once that has been created is over; its schedule is deleted once its date is older than the period, in both modes, and the meeting itself stays until it is old in turn.

Each organisation has its own setting, and it only ever applies to that organisation's meetings.

### When a meeting counts as changed

A meeting counts as changed when something is added to it or happens in it: a story, card, group, demo item, feedback note, reaction, action item or guest is added, a story's votes are revealed, a story is refreshed from the tracker, planned or has its estimate sent back, an action item is ticked off or dropped, or a planning poker session is archived. If none of that has happened for longer than the period you chose, the meeting is old.

Votes and notes carry no time of their own, so changing only a vote or a note long after everything else does not count as a change. Nor does changing an action item's owner or due date.

### Open action items

An action item that is not done or dropped is on its team's [action list](./action-items), and in every retrospective and health check of the team, until it is done or dropped, however old the meeting it came from. So an old retrospective, health check or sprint review that still has open action items keeps them, and its name and date with them, in both modes. Everything else in it is deleted as usual: a retrospective's cards, groups, votes and closed action items, a health check's areas (with their votes and notes) and closed action items, a sprint review's demo items, feedback, reactions, sprint goal notes and closed action items, and the guests, and the guest link is turned off. Once its items are done or dropped, and it has gone unchanged for the period again, the rest goes.

## Keeping a skeleton

Deleting a meeting also deletes its estimates, so later trends and velocity have nothing to work with. Choose **Keep a skeleton** to keep what those need and delete the rest.

- **Planning poker sessions** keep their name, date and cards, and each story that has an agreed estimate keeps that estimate. Story titles and tracker details are cleared, stories without an estimate are deleted, and so are votes, guests and the guest link. Who started or hosted the session is cleared too.
- **Retrospectives** keep their name and date. All the cards, groups, votes and action items go, except the open action items described above, and so do the guests and the guest link.
- **Refinement meetings** keep their name and date. Their stories, notes and answers go, and so do the guests and the guest link.
- **Health checks** keep their name and date. Their areas, votes, notes and action items go, except the open action items described above, and so do the guests and the guest link.
- **Sprint reviews** keep their name, date and sprint goal outcome. Their demo items, feedback, reactions, sprint goal notes and closed action items go, except the open action items described above, and so do the guests and the guest link.
- **Stand-up days** keep their date. Their answers, ticked issues and blockers go; action items that are not done or dropped stay.

A meeting is made into a skeleton once. If you later switch off **Keep a skeleton**, the skeletons that are old enough are deleted at the next clean-up.

## Audit log retention {#audit-log-retention}

By default, your organisation's [audit log](./accounts-and-organisations#audit-log) is kept indefinitely. Under **Settings → Keeping meetings**, owners and admins can optionally turn on **Delete old audit log entries automatically** and choose a retention window (30, 90, 180 or 365 days, or any number of days from 7 to 3650).

Audit log retention works independently of meeting deletion: you can keep meetings forever while pruning old audit records, or vice versa. The daily clean-up removes organisation audit entries older than the configured window and never touches instance-level audit events.

## Before it deletes

**Keeping meetings** says in plain words what will happen, and when the next clean-up is. When you turn deletion on, or make the period shorter, OpenSCRUM first counts how many meetings that would delete now and asks you to confirm before it saves. Deleted meetings cannot be brought back.

## When it runs

The clean-up runs once a day, starting shortly after the server starts. If you run more than one copy of the server on the same database, only one of them does each run.

## Backups

Deleting a meeting removes it from the database, but **database backups still hold the old data** until they are replaced. Keep that in mind if your policy covers backups too: decide how long you keep them, and see [Upgrading and backups](/self-hosting/upgrading-and-backups).

## Not included

There is no retention period for single meetings, no way to hold a meeting back from deletion and no deleting of people's accounts.
