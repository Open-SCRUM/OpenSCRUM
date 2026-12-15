# Team health checks

A team health check is a way to find out how the team really feels. Everyone rates a set of areas, such as teamwork, speed and fun, as **green**, **amber** or **red**, in secret. When the votes are revealed the team sees where it agrees and where it does not, and talks about the areas that stand out. The areas with the most red, or the most disagreement, come first.

It follows the "Squad Health Check" model that Spotify made popular. Like the other meetings, everything updates live for everyone who has the health check open, and it works on a phone as well as a laptop.

## Starting a health check

1. On the **Health checks** page, under **Start a health check**, enter a name such as "Health check, Q4".
2. If your organisation uses [teams](./accounts-and-organisations#teams), choose the team it is for. If you are in that team, you can also tick **Private to team members** to restrict it to members of that team (pre-selected when turned on in [team settings](./accounts-and-organisations#team-settings)), or switch privacy on or off later from the **⋯** menu.
3. To collect votes ahead of a live call, tick **Async: people take part in their own time** and choose when voting closes. See [Async health checks](#async-sessions).
4. Choose **Start**.
5. Choose **Share** in the meeting bar and copy the health check's link for your team. Anyone in your organisation (or only members of the team, for a [private health check](./accounts-and-organisations#private-meetings)) can open it; they will be asked to sign in first if they are not already. For someone without an account, turn on the [guest link](#guests) once the health check is live.

The meeting bar, at the top of a health check's page and edged in the health check's green, works as in [planning poker](./planning-poker#meeting-bar): where you are and the health check's name, who [hosts](#facilitating-a-health-check) it, **Summary** once it is being discussed, **Share**, **Present** for the [presenter view](#presenter-view) and **⋯**. On a narrower screen the host and **Summary** move into **⋯**, **Present** does below 768 pixels wide, and on a phone **Share** does too.

Health checks are listed on the **Health checks** page, newest first, and can be filtered by team.

## Choosing the areas

A health check starts with eleven areas. Each has a line on what green looks like and what red looks like, so that everyone is rating the same thing:

| Area | Green looks like | Red looks like |
|---|---|---|
| Delivering value | We deliver great stuff. We are proud of it and our stakeholders are happy. | We deliver poor stuff. We are embarrassed by it and our stakeholders are unhappy. |
| Easy to release | Releasing is simple, safe and painless, and mostly automatic. | Releasing is risky and painful, with lots of manual work, and takes a long time. |
| Fun | We enjoy going to work and have fun working together. | Work is boring and nobody looks forward to it. |
| Health of codebase | We are proud of our code. It is clean, easy to read and well tested. | Our code is a mess. It is hard to change and technical debt is slowing us down. |
| Learning | We are learning interesting things all the time. | We never have the time or the chance to learn anything new. |
| Mission | We know exactly why we are here, and we are excited about it. | We have no idea why we are here, or what our work is for. |
| Pawns or players | We are in control of our own destiny. We decide what to build and how. | We are just pawns, with no say in what we build or how we build it. |
| Speed | We get things done quickly, with no waiting or delays. | Nothing ever seems to get done. We keep getting stuck or interrupted. |
| Suitable process | Our way of working fits us perfectly. | Our way of working gets in the way. |
| Support | We always get great help and support when we ask for it. | We keep getting stuck because we cannot get the help and support we ask for. |
| Teamwork | We are a great team with awesome collaboration. | We are a bunch of individuals who neither know nor care what the others are doing. |

Before voting starts, whoever started the health check (and the host, an owner or an admin) can remove areas the team does not need, and add its own with **New area**. A new area can have its own "what green looks like" and "what red looks like" lines. A health check can have up to 20 areas. Everyone else sees the list while it is being chosen.

Choose **Start voting** when the areas are right. From then on the areas cannot be changed. You can also tick **Async: people take part in their own time** right before choosing **Start voting** if you want to customize the areas first and then open async voting with a closing time.

## Async health checks {#async-sessions}

Distributed teams can run a health check asynchronously so live call time is spent discussing the areas that need attention rather than filling in ratings.

- **Starting async:** Tick **Async: people take part in their own time** when starting the health check (or in the setup step after customizing areas) and choose a closing time up to 30 days ahead (24 hours by default). Starting directly in async mode opens voting straight away with the eleven default areas.
- **Anonymous voting until reveal:** Everyone rates each area green, amber or red with an optional trend whenever suits them before the deadline. Until the reveal, nobody else's votes leave the server.
- **Completion counts without naming anyone:** Unlike planning poker or retrospectives, an async health check never lists who has finished or who has voted — not even for the host, owners or admins. Everyone sees only their own progress and how many people have finished rating every area so far.
- **Reminders and chat notifications:** If email is set up, OpenSCRUM emails each person who has not finished rating all areas once, about **3 hours** before the closing time (only their own progress is mentioned). If the team has a connected [Slack or Microsoft Teams channel](./chat-notifications), a "closing soon" message is posted about **1 hour** before the deadline (for non-private health checks).
- **Automatic or early reveal:** At the closing time — or earlier if someone chooses **Reveal now** (only the host in a [hosted health check](#facilitating-a-health-check)) — the anonymous totals are revealed automatically, ordered with the most red and widest disagreement first, ready for live discussion. A `meeting.revealed` [webhook](./webhooks) and team chat summary are sent once (for non-private health checks).
- **Guests:** Guest links cannot be turned on while async voting is open; they can be turned on once the health check is revealed for live discussion.

## Voting

For each area, choose **Green**, **Amber** or **Red**. Each choice is tinted in its colour from the start, and the one you choose is filled in and ticked, so it shows without the colour too. Once you have, you can also say which way you think the area is heading: **Getting better**, **The same** or **Getting worse**. The trend is optional, and **No view** takes it back.

- On a phone you see one area at a time, with **Previous area** and **Next area** buttons and, between them, which area you are on, such as "Area 1 of 11". On a larger screen all the areas are on the page, in one column in the middle, the same width as a [stand-up](./standups)'s.
- You can change a vote until the votes are revealed. Your votes are saved as you choose them.
- You can use the keyboard throughout: move between the choices with the arrow keys.

### Votes are secret, and anonymous

Until the votes are revealed, the other votes are **not sent to your browser at all**: you see only your own, and how many people have voted so far. Nobody can see who has voted on which area.

The votes stay anonymous after the reveal too. The result of an area is only how many people chose each colour and each trend. Nothing on the page, in the summary, in the download or in the data the server sends says who voted what. The one thing the server does keep is which person cast each vote, so that you can change your own vote and see it when you come back; it is never sent to anyone.

## Revealing the votes

Choose **Reveal votes** when everyone has voted. Unless the health check is [hosted](#facilitating-a-health-check), anyone can. It asks first, because it cannot be undone: after the reveal nobody can vote or change their vote.

Each area then shows how the votes spread: a bar split into green, amber and red, and the counts in words ("2 green, 1 amber, 3 red"), with the trend most people chose. If only one person has voted, revealing shows that person's votes, so wait until everyone has.

The areas are listed so that the ones most worth talking about are first: the most red votes, then the widest disagreement, then the order they were listed in.

The reveal lands the same way for everyone: the areas' results tip into place down the list, one after the other, and then the first area's **verdict** settles, all in about half a second. The verdict is a large tile in the colour that best stands for the votes, with the colour written in it, beside the area's name. If your device is set to reduce motion, everything simply appears. For someone using a screen reader, the reveal moves the focus to the first area and its verdict, such as "Speed: Red", or announces it if they were busy elsewhere on the page.

## Discussing the areas

The team goes through the areas one at a time, starting with the first. Choose an area in the list, to the left of the area being discussed on a wide screen (where planning poker keeps its stories) and under it on a narrower one, to move the whole team to it; unless the health check is hosted, anyone can.

For each area the team can:

- **Write notes.** They are saved when you click away or choose **Save notes**, and everyone sees them.
- **Add action items.** Each has a title and, if you like, an owner from the health check's team (or the organisation, for one with no team) and a due date. See [Action items](#action-items).

## Action items {#action-items}

All the health check's action items are listed under the list of areas, each with the area it is about. Tick one off when it is done, drop it if the team decides not to do it, change its owner or due date, or remove it if it was a mistake. They go on the team's [action list](./action-items), and stay in every later retrospective and health check of the team until they are done or dropped.

Under them, **the team's open action items** lists the items from the team's other meetings (its retrospectives, health checks and stand-ups) that are not done or dropped yet, so the team can check on them too, and change them right there. **All action items** opens the team's whole list.

## Scheduling the next one {#scheduling-the-next-one}

Health checks work best at a steady rhythm, such as every four weeks. Once the votes are revealed, **Schedule the next one** at the bottom of the page sets up the next health check: a **Name**, a **Date** and **Time** in your own time zone, and under **Repeat**, **Does not repeat** or **Every week** up to **Every 4 weeks**.

The day before each date, OpenSCRUM creates the health check, ready to vote on. It has the same team, hosting and **areas** as the one it was scheduled from, including areas the team added or removed, with what green and red look like for each. Whoever scheduled it hosts it, while they are still in the organisation. It starts with **no guest link**. A repeating one stays at the same time of day in the time zone it was scheduled in, when the clocks change.

The series is shown in place of the form, and under **Scheduled** at the top of the **Health checks** page, with a calendar invite to **Download (.ics)** for Apple Calendar or Outlook, **Add to Google Calendar** and **Add to Outlook** links, and **Pause** and **Stop**. These work as for [retrospectives](./retrospectives#scheduling-the-next-one): the invite opens the latest health check of the series, pausing skips the dates until you carry on, and stopping keeps the health checks already created.

### Sending action items to Jira or Linear

If your organisation's tracker connection has write access, each action item has a **Send to Jira** (or **Send to Linear**, or **Send to GitHub**) button, and **Send all open** sends every item of this health check that is not done or dropped and has not been sent yet. It works as a [retrospective's](./retrospectives#sending-action-items) does, and goes to the same place in the tracker, chosen once for the whole organisation (or the team's own, where it has one): the issue's title is the item's, its description links back to the health check, and it is assigned to the item's owner when they have an account in the tracker with the same email address. Once sent, the item shows the issue's key as a link. If the tracker refuses, the item says why. The buttons only appear when there is a connection that can create issues.

## Presenter view {#presenter-view}

Whoever shares their screen in the call can choose **Present** in the meeting bar. The health check then takes the whole width of the screen, at a size the call can read:

- while voting, every area with what green and red look like for it, and how many people have voted so far, but none of your own votes;
- after the reveal, the area being discussed with its verdict large, and the results of every area, most red first.

**Reveal votes**, choosing the area to discuss, notes and action items stay, for whoever may use them. Press **Esc**, or choose **Stop presenting**, to leave it. It is a setting of your device, not of the health check: nobody else's screen changes, and your browser remembers it until you leave it. See [planning poker](./planning-poker#presenter-view).

## Trends over time

A health check shows how the team did **last time**, next to this time's result, for each area. "Last time" is the team's most recent earlier health check whose votes were revealed. If the health check is for a team, that means the same team's; if it is for the whole organisation, it is the previous health check for the whole organisation. Areas are matched by name, so an area you added shows no previous result until it has been used twice.

Choose **History** on the **Health checks** page to see each area over the team's past health checks, oldest first (up to the last 12). Choose the team above the grid. Each dot is the colour most of the team chose. The grid is a picture, so a list that says the same in words ("Speed: Amber, then Red, then Red.") is there for screen readers.

## Renaming, archiving and deleting

Choose **⋯** in the meeting bar for these:

- **Rename…** changes the name for everyone, straight away. Anyone in your organisation can rename a health check.
- **Archive** hides a finished health check from the **Health checks** page. Anyone in your organisation can archive one.
- **Delete** removes the health check with its votes, notes and action items, after you confirm. It cannot be undone. Only the person who started it, an owner or an admin can delete it, and the option is only shown to them. Anyone who has it open is taken back to the **Health checks** page and told it was deleted.

Choose **Archived health checks** on the **Health checks** page to see archived ones. They can still be opened, but are read-only until you choose **Restore**. An archived health check is still used for "last time".

## Hosting a health check {#facilitating-a-health-check}

A health check can have a host who alone reveals the votes and chooses the area being discussed. Hosting is off by default; the meeting bar then says **No host**. Whoever starts a health check is the one who hosts it once hosting is on. That person, an owner or an admin chooses **No host** in the meeting bar, which says what a host does, and ticks **Only the host moves the meeting on**. The bar then says who hosts, such as **Host: Priya**.

While a health check is hosted:

- Only the host can reveal the votes and choose the area. Everyone else does not see those controls.
- The host votes like everyone else, and everyone can still write notes and add action items.
- The host can choose someone else who has the health check open under **Hand hosting to someone else**. If the host has left, an owner or an admin chooses **Take over as host**.

This is enforced by the server, not just by what is shown.

## The summary

Once the votes are revealed, choose **Summary** in the meeting bar (in its **⋯** on a narrower screen) for the record of the health check: each area's result, last time's result, the notes, and the action items with their owners and whether they are done. Dropped items are left out.

- **Copy as text** copies it as plain text with no markup, ready to paste into Slack or Teams.
- **Download Markdown** saves it as a Markdown file. Text typed by people is escaped, so it cannot add headings, links or HTML.

Neither says who voted what.

## Guests {#guests}

A health check can take guests: people with no account, such as a contractor who works with the team, or someone who joined so recently that they have not been invited yet. Guest links are off until someone turns them on, and work as [planning poker's](./planning-poker#guests) do.

Whoever started the health check, an owner or an admin turns the link on in **Share**, under **Guest link**, with **Turn on guest link**. Copy the link and send it. Opening it asks for a display name and nothing else, and then the person is in the health check. It works on a phone, and needs no sign-up.

When you turn the link on, or replace it, **Link works for** says how long it works: **Until it is turned off**, **1 day**, **7 days** or **30 days**. **Share** then shows until when it works. Once that time is over, nobody can join by the link, anyone who opens it is told it has expired, and the guests who joined with it are out. Replace it to let guests in again: the new link has a new address, and the old one never works again.

A guest's page has the same meeting bar, with the health check's name, "You're joining as" their name, and **Leave**. Leaving closes the health check for them; their votes stay, and the link lets them back in until their 24 hours are up.

Guests are marked **Guest** in the list of people here. They can:

- vote on each area, and on its trend, while voting is open;
- see the results once the votes are revealed, and write the notes on each area;
- see this health check's action items, and add new ones. An item a guest adds has no owner until a member gives it one.

**A guest's votes are as secret and as anonymous as anyone's.** Before the reveal nobody else's browser is sent them, and after it the results are only counts: nothing on the page, in the summary or in the data the server sends says who voted what, guests included. A guest sees only their own votes, and how many people have voted.

They cannot do anything else. They cannot choose the areas, start the voting, reveal the votes, choose the area being discussed, tick off, drop, change or send action items, see the summary, or rename, archive or delete the health check. They do not see last time's results or the team's [trends](#trends-over-time), the team's other action items or its [action list](./action-items), or any other meeting, the team, the settings or the trackers, and they are never the [host](#facilitating-a-health-check). A guest is not a member of your organisation and does not appear on the Team page.

A guest stays in for 24 hours after joining, or until the link expires if that is sooner. Someone who comes back by the link after their time has run out joins as a new guest, and the votes they cast before the reveal go, so they are never counted twice. **Replacing** the link or **turning it off** in **Share** removes the guests who joined with it straight away and closes their screens, so both ask you to confirm first. **Archiving** the health check removes its guests too, and the link opens nothing until it is restored. Before the reveal their votes go with them, so that someone removed mid-vote cannot join again and vote twice. After it, their votes stay in the results, with nobody's name on them, so the results do not change.

Owners and admins can turn guest links off for the whole organisation under **Settings → Guest links**. That switches off every meeting's link, health checks' included, and removes every guest. Turning guest links back on does not bring any link back.

Guests work the same on the self-hosted and the hosted service.

## Who can see a health check

Health checks belong to an organisation. Anyone in the organisation can open and take part in any of its health checks, and no one outside it can see them. This is the same in the self-hosted and the hosted edition. Teams group health checks and decide which one is "last time", but do not limit who can see them. [Guests](#guests) can open only the one health check whose link they used.

If someone deletes their account, their votes stay in the totals, and an action item they owned is left with no owner; so is one they owned when they leave the team or the organisation. [Data retention](./data-retention) can delete old health checks like any other meeting, except that one with open action items keeps those, and its name and date.

## Not available yet

- A timer for each area.
