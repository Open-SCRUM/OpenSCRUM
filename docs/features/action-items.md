# Action items

An action item is something the team agreed to do: in a [retrospective](./retrospectives), a [health check](./health-checks), a [sprint review](./sprint-reviews), or from a [stand-up](./standups) blocker. Each team has **one action list** with all of them, so that nothing drops out of sight when the next meeting starts. An item stays on the list, and in every retrospective and health check of the team, until it is done or dropped, however many meetings pass.

## The team's action list

Open it from the organisation menu (your organisation's name, top left) with **Action items**, from **Action items** on the **Retrospectives**, **Health checks** and **Sprint reviews** pages, or from **All action items** beside a meeting's own action items.

Each item shows its title and the meeting it came from, as a link to that meeting. You can:

- **tick it** when it is done;
- **drop it**, when the team decides not to do it after all. A dropped item leaves the open list, but is kept, and can be found under **Dropped**;
- **reopen** an item that is done or dropped;
- give it an **owner**, or take the owner away;
- give it a **due date**, or take it away. An open item whose due date has passed says **Overdue**.

Items with a due date come first, soonest first, then the rest in the order they were added.

### Filters

- **Team** chooses whose list it is. A meeting belongs to a team, or to the whole organisation, and its items are on that list. **Meetings without a team** is the list of the meetings that belong to no team. Moving a meeting to another team moves its items with it. The choice only appears when your organisation has teams.
- **Owner**: anyone, **Me**, **No owner**, or one person.
- **Status**: **Open** (the default), **Done**, **Dropped** or **All**.

The filters are in the page's address, so a link to the list opens it as it was.

## In a meeting

A retrospective and a health check show their own action items, and the team's **open** items from its other meetings under **The team's open action items**, each with the meeting it came from. They can be ticked off, dropped, given an owner and a due date right there. Once one is done or dropped it is no longer shown in the next meeting, and stays on the team's list under **Done** or **Dropped**.

A new action item can be given an owner and a due date as it is added. Stand-up items are made from a blocker with **Make action item** and then work like any other: see [Daily stand-ups](./standups#blockers-and-action-items).

[Sending action items to Jira, Linear or GitHub](./retrospectives#sending-action-items) works from a retrospective and from a health check, to the same place in the tracker. A retrospective can also send the open items of the team's earlier retrospectives; other items are sent from their own meeting. Wherever an item is shown, one that was sent links to its issue.

## Owners

An item's owner is someone in the meeting's team, or anyone in the organisation for a meeting that belongs to no team. Nobody has to own an item.

- When someone **leaves the team**, the team's items they owned stay on its list with no owner.
- When someone **leaves the organisation**, or is removed from it, every item they owned there stays, with no owner.
- When someone **deletes their account**, the same.
- When a **team is deleted**, its meetings belong to the whole organisation from then on, and their items move to the organisation-wide list with their owners.

## Reminders

On the day an item is due, its owner is emailed once, early that day (by the server's date), with the open items they own on that team's list that are due then, and a link to the list. An item with no owner or no due date, or one that is done or dropped, has no reminder. Changing an item's due date gives it a reminder on the new day.

Reminders are on for everyone. To turn them off for yourself, untick **Email me on the day my action items are due** at the bottom of the action list. It is for you alone, in this organisation, and nobody else's reminders change. Reminders need [email](/self-hosting/configuration#email) to be set up; until it is, nothing is sent and nothing is missed: a reminder due today still goes once email works.

## Guests

[Guests](./accounts-and-organisations#guests) of a retrospective or health check see that meeting's action items and can add new ones. An item a guest adds has no owner until a member gives it one. Guests do not see the team's other items, the team's list, who can own items, or where items can be sent, and they cannot tick off, drop, change or send an item.

## Who can see the list

Anyone in the organisation can open any team's action list and change its items, as they can open any of its meetings: a team groups meetings and does not restrict who sees them. No one outside the organisation can see them.

## Keeping and deleting

An open action item is kept for as long as it is open. If [data retention](./data-retention#open-action-items) is on, an old retrospective or health check with open items keeps those items, and its name and date, and loses the rest. Once the items are done or dropped, they go with the meeting.

Deleting a meeting deletes its action items too, open or not, after you confirm.

The action items someone owns are part of the copy of their data that they can download from [Your account](./accounts-and-organisations#your-account), with where they came from, their status and due date, and so is whether they turned reminders off.

## Not available yet

- Choosing the time of day reminders are sent, or a reminder before the due day.
- Keeping an item and the issue it was sent to in step.
