# Refinement

A refinement meeting is where the team walks through upcoming stories, clarifies them and decides whether each one is ready to estimate. OpenSCRUM keeps the story on everyone's screen, with its notes, acceptance criteria and outcome saved against it, and hands the ready stories to [planning poker](./planning-poker) when you are done.

Like planning poker, everything updates live for everyone who has the meeting open — there is no need to refresh. It works on a phone as well as a laptop.

## Starting a meeting

1. On the **Refinement** page, under **Start a refinement meeting**, enter a name such as "Backlog refinement, 24 November".
2. To let the team review stories before the call, tick **Pre-meeting async prep: review stories before the live call** and choose when prep closes. See [Pre-meeting async prep](#async-sessions).
3. Choose **Start**.
4. Choose **Share** in the meeting bar and copy the meeting's link for your team. Anyone in your organisation can open it; they will be asked to sign in first if they are not already. For someone without an account, turn on the [guest link](#guests) once the meeting is live.

The meeting bar, at the top of a meeting's page and edged in refinement's violet, works as in [planning poker](./planning-poker#meeting-bar): where you are and the meeting's name, the [timer](#timer), who [hosts](#facilitating-a-meeting) the meeting, **Summary**, **Share**, **Present** (the [presenter view](#presenter-view)) and **⋯**. On a narrower screen the host and **Summary** move into **⋯**, and on a phone **Share** does too.

Meetings are listed on the **Refinement** page, newest first.

## Pre-meeting async prep {#async-sessions}

A refinement meeting can start with an optional **pre-meeting async prep** phase so team members read stories and surface uncertainties before the live call.

- **Starting with async prep:** Tick **Pre-meeting async prep: review stories before the live call** when creating the meeting and choose a closing time up to 30 days ahead (24 hours by default). Add or import the stories to review.
- **Reviewing stories independently:** While prep is open, each team member browses stories in their own order without moving anyone else's screen, reads each story's details and acceptance criteria, leaves **pre-meeting questions and notes**, and casts their secret **Do we understand this?** check (**Yes, we understand it**, **Partly** or **No, not yet**).
- **Server-side secrecy and progress:** Everyone's understanding checks stay secret on the server until prep ends — you see only your own checks and how many stories you have checked. The host, owners and admins can see who has finished checking all stories, never what anyone answered. Stories stay in their original order until reveal so nothing gives away secret answers early.
- **Reminders and chat notifications:** If email is set up, OpenSCRUM emails each person who has not checked every story once, about **3 hours** before the deadline. If the team has a connected [Slack or Microsoft Teams channel](./chat-notifications), a "closing soon" message is posted about **1 hour** before prep closes.
- **Revealing and prioritizing low-understanding stories:** At the closing time — or earlier when someone chooses **Start live walkthrough** (only the host in a [hosted meeting](#facilitating-a-meeting)) — all checks are revealed together, the meeting carries on live, and stories are automatically prioritized with **low understanding first** (most "No, not yet" answers, then most "Partly" answers). Low-understanding stories are highlighted in both the pre-meeting summary and the story list, and the walkthrough opens straight onto the story that needs the most discussion, with everyone's pre-meeting questions and notes already in place.
- **Guests:** Guest links cannot be turned on while async prep is open; they can be turned on once the live walkthrough begins.

## Renaming, archiving and deleting a meeting

Choose **⋯** in the meeting bar for these:

- **Rename…** changes the name for everyone who has the meeting open, straight away. Anyone in your organisation can rename a meeting.
- **Archive** hides a finished meeting from the **Refinement** page. Anyone in your organisation can archive a meeting.
- **Delete** removes the meeting with all its stories, notes, criteria and answers, after you confirm. It cannot be undone. Only the person who started the meeting, an owner or an admin can delete it, and the option is only shown to them. Anyone who has the meeting open is taken back to the **Refinement** page and told it was deleted.

### Archived meetings

Choose **Archived meetings** on the **Refinement** page to see them. An archived meeting can still be opened, from that list or by its link, but it is read-only: nobody can answer, write notes, add or remove stories or criteria, or rename it.

To use it again, choose **Restore**, either next to it in the list or at the top of the meeting.

## Adding stories

Stories can be typed in, or imported from Jira or Linear:

- Under **Stories**, type a title next to **New story** and choose **Add**. A story you typed in can be given a description.
- Choose **Import from Jira** or **Import from Linear** to pick issues from your connected tracker. This is the same import that planning poker uses, so see [Jira and Linear](./issue-trackers) to connect a tracker first. An issue can only be in a meeting once.

On a wide screen the list of stories is on the left of the story being discussed, as in planning poker, and on a phone it comes after it. The first story you add is discussed straight away. Choose any story in the list to move the whole team to it. Unless the meeting is [hosted](#facilitating-a-meeting), anyone can do this, and it affects everyone.

## The story being discussed

Everyone sees the story's title and, for an imported story, its link, type, status, assignee, labels and description from the tracker, as they do in planning poker. **Refresh** fetches the latest from the tracker.

The **⋯** beside the story's details holds what can be done to it:

- **Edit title** and **Edit description**, and for an imported story **Edit labels**. Jira takes any label; a Linear story can have its team's labels, picked from a list.
- **Send to Jira** (or **Linear**), for an imported story. Its changed title, description and labels go to the issue, and so do the meeting's work on it: the **acceptance criteria** become a checklist section of the issue's description, and the **notes and decisions** a comment, one per meeting, updated in place when sent again. Nothing is sent until someone chooses this; until then the story says **Not sent to Linear** and what is waiting, with **Review and send**. You see what will be sent before anything is written.
- **Create in Jira** (or **Linear**), for a story that was typed in, with its description, labels, acceptance criteria and notes. It asks for the project and issue type, or the team, and links the story to the new issue.

See [Sending story changes](./issue-trackers#sending-story-changes) for the formats, what happens if the issue changed in the tracker meanwhile, and who can send. In a [hosted meeting](#facilitating-a-meeting), only the host can send or create.

For each story the team can:

### Ask "Do we understand this?"

Everyone answers with **Yes, we understand it** (thumbs up), **Partly** (sideways) or **No, not yet** (down). Answers are **secret**: you see only your own, and who has answered. Each person here has a tile, as in [planning poker](./planning-poker), with a tick once they have answered, and a bar under the tiles shows how far the team has got, such as "4 of 6 answered". The other answers are not sent to your browser at all. You can change your answer until the answers are revealed.

Choose **Reveal answers** when everyone has answered, and everyone sees them together. Each person's answer turns over, as the cards do in planning poker, and a verdict leads:

- **Everyone understands it**, with a tick, when two or more answered and all said yes.
- Otherwise how the answers fell, such as **3 understand · 1 partly · 1 not yet**. When the answers differ, its card is only outlined, as a split vote's is, and shows the least anyone understands it; the line under it says who to hear from, such as "Partly: Dee Patel · Not yet: Femi Adeyemi".

Under it, each person's answer carries its label (**Yes**, **Partly**, **Not yet**, or **No answer**) and their full name. A screen reader is taken to the verdict, unless you were busy elsewhere on the page, such as writing notes, in which case it is read out. With reduced motion set on your device, nothing moves: the answers are simply there.

**Ask again**, right under the verdict, clears the answers for another round. It ignores taps for a moment after the reveal, so a tap meant for something else as the answers appear does not clear them.

### Write notes and decisions

Type in **Notes and decisions**. They are saved when you click away or choose **Save notes**. Everyone sees them. Markdown is fine to write, but is shown as you typed it.

### Add acceptance criteria

Add each criterion under **Acceptance criteria**. They form a checklist: tick one when it is settled, or remove it if it was a mistake.

### Decide the outcome

Under **Is it ready to estimate?** choose one:

- **Ready**: the team can estimate it.
- **Needs work**: it needs more clarifying first.
- **Split**: it is too big. Enter the titles of the new stories, one per line. On a connection with write access, **Create 2 new stories in Jira** (or Linear) then appears under the titles: it asks where they go and creates an issue for each, which links back to the story that was split when that one is in the tracker. Each new story then shows its issue's key. See [A Split's new stories](./issue-trackers#a-split-s-new-stories).

Choose the same outcome again to take it back. Each story's outcome is shown beside it in the list. In a [hosted meeting](#facilitating-a-meeting), only the host records the outcome; everyone else sees it.

## Hosting a meeting {#facilitating-a-meeting}

In a big team, anyone being able to move everyone to another story, or to record an outcome, can pull the meeting off course. A meeting can have a host who alone moves it on.

Hosting is off by default, so that "anyone can do anything" stays the quick way to run a meeting; the meeting bar then says **No host**. Whoever starts a meeting is the one who hosts it once hosting is on. That person, an owner or an admin chooses **No host** in the meeting bar, which says what a host does, and ticks **Only the host moves the meeting on**. The bar then says who hosts, such as **Host: Priya**, and anyone in the meeting can open it to see what that means.

While a meeting is hosted:

- Only the host can choose the story being discussed and record its outcome, send a story to Jira or Linear, and create issues from a typed-in story or a Split. Everyone else does not see those controls: the story list is just a list, and the outcome is shown but not editable.
- Everyone can still answer "Do we understand this?", reveal the answers, write notes, add and tick acceptance criteria, and add stories.
- The host can choose someone else who has the meeting open under **Hand hosting to someone else**.
- If the host has left the call, an owner or an admin chooses **Take over as host**, or hands the role to someone else.

Unticking **Only the host moves the meeting on** puts the meeting back as it was, with everyone able to do everything. This is enforced by the server, not just by what is shown, so it holds however someone reaches the meeting.

## Timer {#timer}

Timebox the discussion of each story with a shared timer. Choose the timer button in the meeting bar, then 1, 2, 3, 5 or 10 minutes, or type any whole number of minutes up to 60 and choose **Start**.

Everyone who has the meeting open sees the same countdown in the meeting bar, live, even if their device's clock is wrong, and a reloaded page shows the right time at once. Choose the countdown for its controls: **+1 minute** adds a minute, **Pause** keeps what is left until **Resume**, and **Stop** removes it. A timer can be started again at any time to replace the old one.

When the time is up everyone sees **Time's up** and hears a short chime. Each person can switch the sound off with **Sound when time is up**, under the countdown, and the browser remembers the choice. The chime is made in the browser, so nothing is downloaded. Screen readers are told when the timer starts, when a minute is left and when time is up, not every second.

The timer never does anything to the meeting itself: it does not record an outcome or move to another story. Unless the meeting is [hosted](#facilitating-a-meeting), anyone in it can use the timer. In a hosted meeting only the host sees the timer's controls, and everyone else just sees the countdown. [Guests](#guests) see the countdown too, but never its controls.

## The summary

Choose **Summary** in the meeting bar (in its **⋯** on a narrower screen) for the record of the meeting. **Back to refining** returns to the meeting. It lists each story with its tracker key and link, its outcome (**Ready**, **Needs work** or **Split**), the notes, the acceptance criteria with the ticked ones marked, and the titles of the stories a split made.

- **Copy as text** copies it as plain text with no markup, ready to paste into Slack, Teams or a tracker comment.
- **Download CSV** saves a spreadsheet with one row per story. Text that a spreadsheet could mistake for a formula is made safe, so a story titled `=HYPERLINK(...)` shows as text.

Anyone in your organisation who can open a meeting can open its summary and export it, including an archived meeting. It works on a phone too.

## Planning the ready stories

When at least one story is **Ready**, **Plan the ready stories** appears above the list. Choose it to:

1. Create a new planning poker session named after the meeting, with your organisation's usual cards.
2. Put the ready stories in it, in the order they were listed, keeping their tracker links, descriptions and details.
3. Open the session, with the first story ready to estimate.

A story is handed over once. It is marked **Planned** in the list and its outcome can no longer change, so pressing the button again only plans stories that became ready since.

## Presenter view {#presenter-view}

Whoever shares their screen in the call can choose **Present** in the meeting bar (in **⋯** on a phone) to show the meeting at a size the whole call can read: the story's title large, its tracker details, the [timer](#timer) large, who has answered "Do we understand this?" with large tiles, and the verdict and everyone's answers once they are revealed. It leaves out your own answer. Press **Esc**, or choose **Stop presenting**, to leave it. It is a setting of your device and changes nobody else's screen; it works as in [planning poker](./planning-poker#presenter-view).

## Guests {#guests}

A meeting can take guests: people with no account, such as a designer from an agency, someone from another team, or the stakeholder who asked for a story. Guest links are off until someone turns them on, and work as [planning poker's](./planning-poker#guests) do.

Whoever started the meeting, an owner or an admin turns the link on in **Share**, under **Guest link**, with **Turn on guest link**. Copy the link and send it. Opening it asks for a display name and nothing else, and then the person is in the meeting. It works on a phone, and needs no sign-up.

When you turn the link on, or replace it, **Link works for** says how long it works: **Until it is turned off**, **1 day**, **7 days** or **30 days**. **Share** then shows until when it works. Once that time is over, nobody can join by the link, anyone who opens it is told it has expired, and the guests who joined with it are out. Replace it to let guests in again: the new link has a new address, and the old one never works again.

A guest's page has the same meeting bar, with the meeting's name, the timer, "You're joining as" their name, and **Leave**. Leaving closes the meeting for them; what they added stays, and the link lets them back in until their 24 hours are up.

Guests are marked **Guest** among the people here and on the answers. They can:

- answer **Do we understand this?**, in secret until the answers are revealed, like anyone else;
- write the story's notes;
- add acceptance criteria, tick them off and remove them;
- see the stories, and the details shown with them, including the description, status, labels and assignee copied from Jira or Linear, and the timer's countdown. Anyone with the link can read these, so turn the link off for a meeting whose stories should not be shared.

They cannot do anything else. They cannot add, import, rename or remove stories, change a story's description or labels, choose the story being discussed, reveal the answers or ask again, decide the outcome, send anything to the tracker, plan the ready stories, use the timer's controls, see the summary, or rename, archive or delete the meeting. They cannot see any other meeting, the team, the settings or the trackers, and they are never the [host](#facilitating-a-meeting). A guest is not a member of your organisation and does not appear on the Team page.

A guest stays in for 24 hours after joining, or until the link expires if that is sooner. **Replacing** the link or **turning it off** in **Share** removes the guests who joined with it straight away, together with their answers to **Do we understand this?**, and closes their screens, so both ask you to confirm first. **Archiving** the meeting removes its guests too, and the link opens nothing until the meeting is restored. The notes and criteria they wrote stay.

Owners and admins can turn guest links off for the whole organisation under **Settings → Guest links**. That switches off every meeting's link, refinement meetings' included, and removes every guest. Turning guest links back on does not bring any link back.

Guests work the same on the self-hosted and the hosted service.

## Who can see a meeting

Meetings belong to an organisation. Anyone in the organisation can open and take part in any of its meetings, and no one outside it can see them. This is the same in the self-hosted and the hosted edition. [Guests](#guests) can open only the one meeting whose link they used.

Unless a meeting is [hosted](#facilitating-a-meeting), anyone can do everything in it, including renaming and archiving it. Only the person who started it, an owner or an admin can delete it.
