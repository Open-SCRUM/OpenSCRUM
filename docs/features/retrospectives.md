# Retrospectives

A retrospective is a meeting where the team looks back on the last sprint: what went well, what to improve, and what to try next. Everyone writes in secret first, so nobody is swayed by what others wrote, and the team ends with action items.

Like [planning poker](./planning-poker), everything updates live for everyone who has the retrospective open — there is no need to refresh.

## Starting a retrospective

1. On the **Retrospectives** page, under **Start a retrospective**, enter a name such as "Sprint 12 retrospective".
2. If you want a different number of votes for each person than the usual 3, change **Votes each**.
3. Under **Board**, choose a [template](#boards-and-templates), or keep the one your organisation starts with.
4. Choose **Start**.
5. Choose **Share** in the meeting bar and copy the retrospective's link for your team. Anyone in your organisation can open it; they will be asked to sign in first if they are not already. For someone without an account, turn on the [guest link](#guests).

The meeting bar, at the top of a retrospective's page and edged in the retrospective's orange, works as in [planning poker](./planning-poker#meeting-bar): where you are and the retrospective's name, the [timer](#timer), who [hosts](#facilitator) it, **Share**, **Present** for the [presenter view](#presenter-view) and **⋯**. On a narrower screen the host moves into **⋯**, **Present** does below 768 pixels wide, and on a phone **Share** does too.

Retrospectives are listed on the **Retrospectives** page, newest first, with the step each is on.

To let people write in their own time instead of all at once, see [Async retrospectives](#async-sessions).

## Boards and templates

The board is the set of columns cards are written in. Choose one when you start a retrospective:

| Template | Columns |
| --- | --- |
| Went well / To improve / Ideas | Went well, To improve, Ideas (the original board) |
| Start / Stop / Continue | Start, Stop, Continue |
| Mad / Sad / Glad | Mad, Sad, Glad |
| 4Ls | Liked, Learned, Lacked, Longed for |
| Sailboat | Wind, Anchors, Rocks, Island, each with a short prompt |

Or choose **Custom columns** and type in 2 to 6 columns. A name can be up to 40 characters and must differ from the others'. Each column can have a one-line prompt of up to 120 characters, shown under its name.

Each retrospective keeps its own copy of its columns, so nothing you change later alters a retrospective that has already started. Retrospectives started before templates existed keep their three columns and all their cards.

Owners and admins choose the board new retrospectives start with under **Retrospective board** in **Settings**. It starts as Went well / To improve / Ideas, so starting stays one step. Whoever starts a retrospective can still choose another board.

Grouping, voting and discussing work the same on every board. On a phone the columns are shown one under another.

Each column has a colour, shown as a dot beside its name and a quiet edge around it, so that a card can be told apart by where it came from. The colours go by the column's place on the board, the same for every template and for columns a team typed in: blue for the first, then orchid, cyan, periwinkle, rose and sky. None of them is green, amber or red, so a column never looks like a verdict on what is in it: those colours are kept for [meaning](./appearance#meeting-colours). When grouping, a card in a group says which column it came from, and when voting and discussing each card carries its column's dot. Colour is never the only sign: screen readers are told the column's name.

## The steps

A retrospective moves through four steps. Anyone can move it on to the next one, and it affects everyone, unless the retrospective has a [host](#facilitator). Anyone can also **go back one step** (such as **Back to writing**), and going back takes nothing away: the groups and the votes stay as they were.

The steps run in one row above the board: the step the retrospective is on is filled in, and the steps already done are ticked. The buttons that move it on or back sit in the same row, after the steps, and on a phone they wrap under them.

Because a step can always be undone, moving on does not ask "are you sure?". What the next step changes is written in one line under the row, such as "Cards can no longer be moved between groups. This is for everyone." When the step changes, a screen reader says so, for example "Now at the Vote step."

### 1. Write

Everyone adds cards to the board's columns.

Cards are hidden while people write. You see only your own, and a count of how many cards others have written. The other cards are not sent to your browser at all. You can remove your own cards until the cards are revealed.

You can change the text of your own card with its pencil button until the cards are revealed. Nobody else can change it.

Choose **Reveal the cards** when everyone is ready. If some of the people who have the retrospective open have not added a card yet, it says so under the button, for example "2 people haven't added a card yet. Move on anyway?". Only the number is shown, never who they are.

When the cards are revealed, everyone who has the retrospective open sees them turn over, one after the other, from a back in the retrospective's orange, as the votes do in [planning poker](./planning-poker). Each column keeps its colour. With reduced motion set on your device, nothing moves: the cards are simply there.

### 2. Group

Everyone now sees every card. **Who wrote a card is never shown**, to anyone.

Put related cards together in a group:

- Choose **Move to group** on a card, then **New group with this card** to start a group, or the name of a group to add it to that one.
- To take a card out of a group, choose **Move to group**, then **Take out of its group**.

This is a menu rather than drag and drop, so it works the same with a mouse and by touch on a phone.

Give a group a name by typing in its title. A group with no cards left in it disappears. When discussing, the name reads as a heading, and still changes when you click into it and type.

Choose **Start voting** when the cards are grouped.

### 3. Vote

Each person has a set number of votes, 3 unless the retrospective was started with another number. Spend them on cards or groups with the **+** and **−** buttons. You can put several votes on one card or group. A card that is in a group is voted on through its group.

You can only spend the votes you have. You can take votes back and spend them elsewhere until voting ends.

Votes are secret. You see only your own, and how many you have left. Choose **End voting** when everyone has voted.

### 4. Discuss

The cards and groups are listed with the most votes first, with each one's total. Talk through them in turn.

Write down what the team will do as **action items**. Each has a title and, if you like, an owner chosen from the people in the retrospective's team (or the organisation, for one with no team) and a due date. Tick an item when it is done, drop it if the team decides not to do it, and remove it if it was a mistake. The items go on the team's [action list](./action-items), and stay in every later retrospective of the team until they are done or dropped.

## Async retrospectives {#async-sessions}

A team that cannot all be on a call can write its cards over a day and meet only to group, vote and discuss. Start the retrospective as **async** and the writing step stays open until an end time.

### Starting one

1. Under **Start a retrospective**, tick **Async: people take part in their own time**.
2. **Ends** shows when writing will end, 24 hours from now. Choose another date and time if you like, up to 30 days ahead. You choose it in your own time zone.
3. Choose **Start** and share the page's address.

The end time is stored as one moment, so everyone sees it in **their own local time**, such as "Tue 24 Nov, 10:00 (in 5 hours)". On the **Retrospectives** page, one that is still waiting for its end time is marked **Async**. An async retrospective belongs to a team like any other. A live retrospective cannot be made async afterwards.

### Writing

Everyone writes cards whenever suits them, as in the [Write](#1-write) step. **Cards stay hidden until the end time**: you see only your own, and a count of how many cards others have written. The other cards are not sent to your browser, to the API or to a [webhook](./webhooks) before then.

Choose **I've finished writing** when you have nothing more to add. You can take it back with **I'm not finished after all**, and you can still write until the end time. It only tells the host, and decides who gets a reminder.

The host, owners and admins can open **Who has finished** in the banner. It lists each person with how many cards they have written and **Finished** for those who have said so. It never shows the cards. Everyone else sees only their own progress. The people it waits for are the members of the retrospective's team, or everyone in the organisation if it has none.

### At the end time

When the end time passes, the cards are revealed and the board moves on to **Group**, for everyone. Grouping, voting and discussing then happen live, as in any retrospective. The server does this, so it happens even if nobody has the page open. It can take up to a minute after the end time, and cards are not accepted in that minute.

**Reveal now** in the banner does it straight away. In a [hosted retrospective](#facilitator) only the host has the button, and in any other one anyone does. It asks first, because it cannot be undone: **an async retrospective can be switched to live early, but a live one cannot go back to async.**

### Reminders

If your instance has [email set up](/self-hosting/configuration#email), the people who have **not said they have finished** get one email about **3 hours** before the end time, with a link. It is sent once. A retrospective started with less than 3 hours to go has no reminder. Without email, nothing is sent.

## Host {#facilitator}

By default nobody is in charge: anyone can reveal the cards and move the retrospective between steps, and the meeting bar says **No host**. To stop one stray tap moving the whole team on, choose **No host**, which says what a host does, and tick **Only the host moves the meeting on**. The bar then says who hosts, such as **Host: Priya**.

- **Whoever started the retrospective is the one who hosts it.** They, and any owner or admin, can switch hosting on and off, and the host can hand the role to someone else who has the retrospective open.
- **An owner or admin can take over** with **Take over as host**, for example when the host has left.
- **When it is hosted, only the host** reveals the cards, moves between steps (forwards and back) and ends voting. Everyone else does not see those buttons.
- **Writing, grouping, naming groups, voting and action items stay open to everyone.**

Only the host, owners and admins can change who hosts; everyone else can open the host's name to see what it means.

## Timer {#timer}

Timebox writing, grouping, voting or a discussion with a shared timer. Choose the timer button in the meeting bar, then 1, 2, 3, 5 or 10 minutes, or type any whole number of minutes up to 60 and choose **Start**.

Everyone who has the retrospective open sees the same countdown in the meeting bar, live, even if their device's clock is wrong, and a reloaded page shows the right time at once. Choose the countdown for its controls: **+1 minute** adds a minute, **Pause** keeps what is left until **Resume**, and **Stop** removes it. A timer can be started again at any time to replace the old one.

When the time is up everyone sees **Time's up** and hears a short chime. Each person can switch the sound off with **Sound when time is up**, under the countdown, and the browser remembers the choice. The chime is made in the browser, so nothing is downloaded. Screen readers are told when the timer starts, when a minute is left and when time is up, not every second.

The timer never does anything to the retrospective itself: it does not reveal the cards or move to the next step, so people can finish a thought after the time is up. Unless the retrospective is [hosted](#facilitator), anyone in it can use the timer. In a hosted retrospective only the host sees the timer's controls, and everyone else just sees the countdown. [Guests](#guests) see the countdown too, but never its controls.

## Presenter view {#presenter-view}

Whoever shares their screen in the call can choose **Present** in the meeting bar. The retrospective then takes the whole width of the screen and the board is drawn at a size the call can read: the columns' names, the cards, the groups, and in the last step what to discuss with its votes. The [timer](#timer) is shown large.

It leaves out what is only yours, so that it never shows on the shared screen: while writing, your own cards and the box to write them (the board says how many cards have been written so far instead), and while voting, your votes and how many you have left. Moving to the next step, going back, grouping cards and adding action items stay, for whoever may do them.

Press **Esc**, or choose **Stop presenting**, to leave it. It is a setting of your device, not of the retrospective: nobody else's screen changes, and your browser remembers it until you leave it. See [planning poker](./planning-poker#presenter-view).

## Renaming, archiving and deleting

Choose **⋯** in the meeting bar.

- **Rename…** is open to anyone in the organisation.
- **Archive** hides the retrospective from the list and makes it read-only. It can still be opened from a link, and from **Archived retrospectives** under the list, where **Restore** brings it back.
- **Delete** removes the retrospective with its cards, groups, votes and action items. It asks first. Only whoever started it, an owner or an admin sees it. Anyone who has the retrospective open is told that it was deleted.

## Summary {#summary}

Once the retrospective reaches **Discuss**, a **Summary** appears under the action items. It lists each column's cards with their groups and vote counts, most votes first, then the action items with their owner, whether they are done, and the issue's key if they were sent to Jira or Linear. Dropped items are left out.

- **Copy as text** copies it as plain text for Slack, Teams or a tracker comment.
- **Download as Markdown** saves it as a `.md` file. Whatever is written on a card is escaped, so a card can never turn into a heading, a link or a list.

The summary **never says who wrote a card**, and the cards are not in the order they were written.

## Sending action items to Jira or Linear {#sending-action-items}

Action items that stay on the board tend to be forgotten, so OpenSCRUM can turn them into issues in your [Jira or Linear](./issue-trackers#sending-action-items). If your organisation's tracker connection has write access, each action item has a **Send to Jira** (or **Send to Linear**) button. Its title becomes the issue's title, the description links back to the retrospective, and the issue is assigned to the item's owner when they have an account in the tracker with the same email address as their OpenSCRUM account. If nobody matches, the issue is simply left unassigned.

- **The first time**, you choose where issues go: a Linear team, or a Jira project and the type of issue to create. The choice is kept for your whole organisation, so after that sending takes one click. The settings button beside **Send all open** changes it.
- **Send all open to Jira** sends every action item of this retrospective that is not done or dropped and has not been sent yet.
- **Health checks** send their action items the same way, to the same place: see [team health checks](./health-checks#action-items).
- **Once sent**, the action item shows the issue's key, such as WEB-12, as a link to the issue, and it cannot be sent again. If two people press the button at the same moment, one issue is created.
- **If the tracker refuses**, the action item says why, for example that a project does not exist or that Jira requires a field it has no default for. Fix that in the tracker (or choose another destination) and send it again.

The buttons only appear when your organisation has a Jira or Linear connection that can create issues. Otherwise there is nothing to see. OpenSCRUM does not keep the action item and the issue in step afterwards: ticking the item off here does not close the issue, and the other way round.

## Action items from earlier meetings {#earlier-action-items}

When you open a retrospective, **the team's open action items** are listed at the top: every item from its earlier retrospectives, health checks and stand-ups that is not done or dropped yet, however many meetings ago it was agreed, each with the meeting it came from. The team can check on them first: tick off the ones that are done, drop the ones it will not do, and change their owners and due dates. An item that is done or dropped no longer appears in the next retrospective. **All action items** opens the team's whole [action list](./action-items).

For a retrospective that belongs to no team, these are the open items of the other meetings that belong to no team.

## Guests {#guests}

A retrospective can take guests: people with no account, such as someone new who has not been invited yet, a contractor, or someone from another team joining once. Guest links are off until someone turns them on, and work as [planning poker's](./planning-poker#guests) do.

Whoever started the retrospective, an owner or an admin turns the link on in **Share**, under **Guest link**, with **Turn on guest link**. Copy the link and send it. Opening it asks for a display name and nothing else, and then the person is in the retrospective. It works on a phone, and needs no sign-up.

When you turn the link on, or replace it, **Link works for** says how long it works: **Until it is turned off**, **1 day**, **7 days** or **30 days**. **Share** then shows until when it works. Once that time is over, nobody can join by the link, anyone who opens it is told it has expired, and the guests who joined with it are out. Replace it to let guests in again: the new link has a new address, and the old one never works again.

A guest's page has the same meeting bar, with the retrospective's name, the timer, "You're joining as" their name, and **Leave**. Leaving closes the retrospective for them; what they wrote and voted stays, and the link lets them back in until their 24 hours are up.

Guests are marked **Guest** in the list of people here. They can:

- write cards, and change or take back their own while writing;
- group the cards and name the groups;
- vote, with as many votes as anyone else;
- see the board, the totals once it is time to discuss, this retrospective's action items, and the timer's countdown;
- add action items. An item a guest adds has no owner until a member gives it one.

**Who wrote a card stays hidden, guests' cards included.** While people are writing, a guest's cards are hidden from everyone else, as anyone's are. Once they are revealed, nobody, not even an owner or admin, can see who wrote which card, and the summary never says. A guest's votes are as secret as anyone's until it is time to discuss, and then only the totals are shown.

They cannot do anything else. They cannot move the retrospective between steps or end voting, tick off, drop, change or send action items, use the timer's controls, see the summary, or rename, archive or delete the retrospective. They do not see the team's action items from earlier meetings or its [action list](./action-items), or any other meeting, the team, the settings or the trackers, and they are never the [host](#facilitator). A guest is not a member of your organisation and does not appear on the Team page.

Guests write with everyone else, so the link cannot be turned on while a retrospective is [async](#async-sessions). Turn it on once it has gone live.

A guest stays in for 24 hours after joining, or until the link expires if that is sooner. Someone who comes back by the link after their time has run out joins as a new guest, and the votes they cast while voting is still secret go, so they are never counted twice. **Replacing** the link or **turning it off** in **Share** removes the guests who joined with it straight away and closes their screens, so both ask you to confirm first. **Archiving** the retrospective removes its guests too, and the link opens nothing until the retrospective is restored. Either way, the cards the guests wrote stay, written by nobody. Their votes go with them while voting is still secret, so that someone removed mid-vote cannot join again and vote twice; once the totals are shown, their votes stay, so the totals and the summary do not change.

Owners and admins can turn guest links off for the whole organisation under **Settings → Guest links**. That switches off every meeting's link, retrospectives' included, and removes every guest. Turning guest links back on does not bring any link back.

Guests work the same on the self-hosted and the hosted service.

## Who can see a retrospective

Retrospectives belong to an organisation. Anyone in the organisation can open and take part in any of its retrospectives, and no one outside it can see them. This is the same in the self-hosted and the hosted edition. [Guests](#guests) can open only the one retrospective whose link they used.

## Not available yet

- Keeping an action item and its issue in step after it was sent.
- A timer for the steps.
