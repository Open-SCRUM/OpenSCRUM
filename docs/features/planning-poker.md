# Planning poker

Planning poker is a way for a team to estimate stories together. Everyone chooses a card in secret, the cards are revealed at the same moment, and the team agrees on an estimate. Voting in secret stops the first number spoken from swaying everyone else.

Everything in a session updates live for everyone who has it open — there is no need to refresh.

## Starting a session

1. On the **Planning** page, under **Start a session**, enter a name such as "Sprint 12 planning".
2. Under the name, **Cards** shows the cards the session will have: your organisation's usual cards, Fibonacci unless an owner or admin has [chosen others](#your-organisations-cards). Choose others if this session needs them. See [Cards](#cards).
3. Choose **Start**.
4. Choose **Share** in the [meeting bar](#meeting-bar) and copy the session's link for your team. Anyone in your organisation can open it; they will be asked to sign in first if they are not already.

Sessions are listed on the **Planning** page, newest first, so you can return to one later.

To let people vote in their own time instead of all at once, see [Async sessions](#async-sessions).

## The meeting bar {#meeting-bar}

A session's page leaves out the app's navigation, so that the session has the screen. Its top bar is the meeting bar, edged in planning's blue. From left to right it holds:

- where you are: your organisation, **Planning** (back to the list of sessions) and the session's name;
- the [timer](#timer), as a countdown while one runs;
- who [hosts](#facilitating-a-session) the session, such as **Host: Priya**, or **No host**;
- **Summary**, the [record of the session](#the-session-summary);
- **Share**, the session's link for the people in your organisation and, for those who may manage it, the [guest link](#guests);
- **Present**, the [presenter view](#presenter-view) for a shared screen;
- **⋯**, with **Rename…**, **Change cards…**, **Archive** and **Delete…**.

On a narrower screen the bar keeps the session's name, the timer and **⋯**, and the rest moves into **⋯**: the host and **Summary** below 1024 pixels wide, **Present** below 768, and on a phone **Share** too, with **All sessions** to go back to the list.

## Cards

Every session has a set of cards, plus **?** ("I'm not sure") and a coffee cup ("I need a break"):

| Cards | Values |
|---|---|
| **Fibonacci** | 0, 1, 2, 3, 5, 8, 13, 21 |
| **Extended Fibonacci** | 0, ½, 1, 2, 3, 5, 8, 13, 20, 40, 100 |
| **T-shirt sizes** | XS, S, M, L, XL, XXL |
| **Powers of two** | 0, 1, 2, 4, 8, 16, 32 |
| **Custom** | Your own, typed in with commas between them, such as `1, 2, 4, 8`. |

A custom set has between 2 and 20 cards, each up to four characters long. The **?** and coffee cards are added for you.

Cards that are all numbers, such as the Fibonacci ones or a custom `1, 1.5, 2`, are **numeric**: the list of stories shows the total of their estimates. For T-shirt sizes and any set with a word in it there is no total.

Only numbers that are **evenly spaced**, such as `1, 2, 3, 4, 5` or `1, 1.5, 2`, also show the average of the revealed votes. On Fibonacci cards or powers of two an average falls between the cards (votes of 5, 8 and 13 average 9, which is no card), so those show how far the votes spread instead, such as "Votes 5–13".

### Changing a session's cards

Choose **⋯** in the [meeting bar](#meeting-bar), then **Change cards…**. Everyone in the session gets the new cards straight away. Estimates that have already been saved are kept as they are.

The cards can only be changed before anyone votes on the story being estimated. Once someone has, clear the votes with **Vote again**, or move to a story nobody has voted on, first.

### Your organisation's cards

An owner or admin can choose the cards new sessions start with: go to **Settings**, choose them under **Planning poker cards** and choose **Save cards**. Sessions that already exist keep their cards. Members don't see this setting.

## Renaming, archiving and deleting a session

Choose **⋯** in the [meeting bar](#meeting-bar) for these, and to [change its cards](#changing-a-sessions-cards):

- **Rename…** changes the name for everyone who has the session open, straight away. Anyone in your organisation can rename a session.
- **Archive** hides a finished session from the **Planning** page. Anyone in your organisation can archive a session.
- **Delete** removes the session with all its stories, votes and estimates, after you confirm. It cannot be undone. Only the person who started the session, an owner or an admin can delete it, and the option is only shown to them. Anyone who has the session open is taken back to the **Planning** page and told it was deleted.

### Archived sessions

Choose **Archived sessions** on the **Planning** page to see them. An archived session can still be opened, from that list or by its link, but it is read-only: nobody can vote, add or remove stories, or rename it.

To use it again, choose **Restore**, either next to it in the list or at the top of the session.

## Adding stories

Under **Stories**, type a story's title into **New story** and choose **Add**. The first story you add becomes the one being estimated.

On a wide screen the stories are listed to the left of the story being estimated, numbered in order, with the current one edged in blue. On a phone, or in a window less than 1024 pixels wide, they are in a panel instead: choose the button under the story's title, such as **Story 3 of 12**, to open it. Choosing a story there closes it again.

- Choose a story's title to estimate that story next, or to estimate it again.
- **Add several** under **New story** opens a box where you paste a list, one story on each line, for example from a spreadsheet or a document. Blank lines are skipped, and up to 100 stories are added at once, in the order you pasted them. The button says how many it will add.
- Choose **⋯** next to a story, then **Edit title** to fix a typo. An imported story keeps its link to the issue, and the new title waits to be [sent to the issue](./issue-trackers#sending-story-changes).
- To change the order, drag a story up or down the list with a mouse. On a phone, or with a keyboard, choose **⋯** next to the story, then **Move up** or **Move down**. The order is saved and everyone sees it change straight away. If two people move stories at once, both moves are made, one after the other.
- **Next story**, under the cards (under everyone's cards once the votes are revealed), moves to the next story in the list that has no estimate yet, starting again from the top when there are none further down. It is not shown when no other story is waiting for an estimate.
- To give a typed-in story a description, make it the story being estimated and choose **Add a description**. Descriptions can use Markdown, such as `**bold**`, lists and links. To change it later, choose **⋯** beside the story's details, then **Edit description**.
- Choose **×** next to a story and confirm to remove it, along with its votes.

You can also import stories from Jira or Linear with the **Import from…** buttons, once a tracker is connected. See [Jira and Linear](./issue-trackers). Imported stories show the issue's key, which links to the issue in your tracker.

## The story's details

Under the title of the story being estimated are its description and, for an [imported story](./issue-trackers#what-is-copied), its key, type, status, assignee and labels. A long description scrolls on a wide screen. On a phone it is cut to a few lines; choose **Show more** to read it all.

An imported story's details come from the tracker. Choose **Refresh** to fetch the latest. See [Refreshing stories](./issue-trackers#refreshing-stories).

The **⋯** beside the details holds what can be done to the story:

- **Edit description** (or **Add a description**), and for an imported story **Edit labels**. Jira takes any label; a Linear story can have its team's labels, picked from a list.
- **Send to Jira** (or **Linear**), for an imported story whose title, description or labels were changed here. The changes stay in OpenSCRUM until someone sends them; until then the story says **Not sent to Jira** and what is waiting, with **Review and send**. You see what will be sent before anything is written. See [Sending story changes](./issue-trackers#sending-story-changes), including what happens if the issue changed in the tracker meanwhile.
- **Create in Jira** (or **Linear**), for a story that was typed in. It asks for the project and issue type, or the team, and links the story to the new issue. See [Creating issues from stories](./issue-trackers#creating-issues).

Sending and creating need a connection with write access. In a [hosted session](#facilitating-a-session), only the host sees them.

## Voting

The story being estimated leads the page, its title first. On a wide screen the list beside it marks which story it is; on a phone, or in a window less than 1024 pixels wide, the button under the title says where it is in the list, such as **Story 3 of 12**.

Under the title are the people who have the session open, each on a tile with their name, a tick once they have voted, and your own tile edged in blue. On a wide screen up to eight people share one row; a name too long for its tile is cut short, and the whole name shows when you point at it and is read out in full by screen readers. On a phone each person is their initials. Then come how many have voted, such as "2 of 3 voted", with a bar that fills as the votes come in, and **Reveal votes**. Your cards run along the bottom, on a wide screen as wide as the story above them. On a phone all of that fits on the first screen, so nobody has to scroll to vote.

1. Choose a card. Your choice lifts and turns blue, and you can change it for as long as the votes are hidden.
2. A tick appears on your tile and the count goes up. Other people can see that you have voted, but not what you chose.
3. When everyone is ready, anyone chooses **Reveal votes**. In a [hosted session](#facilitating-a-session), only the host does.

The cards are the [session's cards](#cards), plus **?** ("I'm not sure") and a coffee cup ("I need a break").

### Watching without voting {#observers}

A product owner, a stakeholder or a manager can sit in on a session without voting. Everyone votes until they choose otherwise.

- **Watch without voting**, under the count of votes, makes you an observer. Your cards go, and the votes you had already cast on stories whose votes are not revealed yet are taken back, including a story the session moved away from before its reveal. Once the votes are revealed, your card stays in that round, as a revealed vote cannot be changed, and you are left out from the next round. **Vote instead** makes you a voter again. Guests can do this too.
- Observers are not on the voters' tiles. They are listed apart, under the count, such as "Watching: Priya and Sam".
- Nobody waits for them: "2 of 2 voted" counts only voters, so the votes are ready to reveal once every voter has voted. Their cards are never in the verdict or the spread, and the server refuses a vote from an observer.
- The host can set anyone's role in **Who votes**, next to it: ticked people vote, and the rest watch. Unless the session is [hosted](#facilitating-a-session), anyone in it can do that, as they can everything else.
- Your role is kept for the session, so leaving and coming back keeps it. It does not carry over to other sessions.

A [host who unticks **I vote too**](#facilitating-a-session) is an observer in the same way, and is listed as one. Choosing **Vote instead** ticks **I vote too** again.

In an [async session](#async-sessions), **Watch without voting** is under the story, and observers are left out of **Who has finished** and are not sent the [reminder](#reminders).

### With the keyboard {#keyboard}

On a computer you can vote without the mouse:

- On number cards, the digit keys choose the card with that number: **5** is 5 and **0** is 0. Cards of two or more digits, such as 13, and ½ have no key.
- On cards without numbers, such as T-shirt sizes, **1** to **9** choose the cards in order, so **1** is XS.
- **?** chooses **?**, and **C** the coffee cup.
- **R** reveals the votes, for whoever may reveal them.

On a wide screen each card shows its key in its corner, and **Reveal votes** shows R. The keys do nothing while you are typing, such as a new story, or while a menu or a dialog is open. They work in [async sessions](#async-sessions) too, for the story you are on, and in the [presenter view](#presenter-view), where your cards are not shown.

## Agreeing an estimate

When the votes are revealed, everyone sees the same thing land at once. Each person's card turns over, one after the other, and then the **verdict** settles above them, all in about half a second. If your device is set to reduce motion, everything simply appears.

The verdict leads, so that the whole call reads it at once:

- a large card with the **suggested estimate**: the card nearest the middle (median) vote. For number cards it is the card nearest the median of the numbers, so votes of 3, 5 and 8 on Fibonacci cards suggest 5. For T-shirt sizes and other cards with words in them it goes by the order of the deck, so S, L and XL suggest L. When the middle falls halfway between two cards, the higher card is suggested. **?** and the coffee cup are left out;
- beside it, **Agreed** when everyone chose the same card, or **Split** and how far the votes spread, such as **Split: 5 to 13**, with the suggestion written out under it. Evenly spaced [number cards](#cards) also give the average.

A split is something to talk about rather than an answer, so it looks different: the agreed card is filled blue, while after a split it is only outlined, with a dashed blue edge. When only one person voted, or the rest chose **?** or the coffee cup, the card is filled and the heading says which card was chosen, such as **Votes 5**.

Under the verdict are each person's card, lowest first so that the outliers sit at the ends, with their name under it, cut short like on the tiles if it is too long, and marks such as **Guest** on a row of their own, so that they line up. On a wide screen the cards turn over along the bottom of the page, where your cards were. Under them is **Show spread**, which opens a bar for each card someone chose, with how many chose it, and who chose the lowest and the highest card, so the team knows who to hear from first. Screen readers are given the same counts in words, such as "2 people chose 5", without opening it.

For someone using a screen reader, the reveal moves the focus to the verdict, which is read out, such as "Split: 5 to 13. Suggested estimate: 8". If they were busy elsewhere on the page, such as typing a new story, their focus stays where it is and the verdict is announced instead.

The suggestion is only a starting point: nothing is saved until someone saves it (the host, in a hosted session). Right under the verdict, so that they are on screen without scrolling, on a laptop and on a phone, are:

- **Save estimate**, with the suggested card. Choose **Another card** to save a different one of the session's cards instead. It is saved against the story, and the session moves on to the next story without an estimate, which scrolls into view for everyone who had scrolled down;
- **Vote again**, if the votes are far apart: talk it through, then choose it to clear the votes and hide them so everyone can vote afresh.

When everyone agreed, **Save estimate** is the main button. After a split, **Save estimate** and **Vote again** look the same, so that neither is the obvious choice before the team has talked.

Both stay inactive for a moment as the votes land, so that a tap meant for something else cannot save an estimate or clear the votes by accident.

The estimate does not have to match any of the votes, but it has to be one of the session's cards. Each story's estimate is shown next to it in the list, and for [numeric cards](#cards) the total is shown above the list.

For a story imported from Jira or Linear, the estimate can also be [sent to the issue](./issue-trackers#sending-agreed-estimates): as soon as it is saved, or with **Send to Jira** (or **Linear**) above the list, depending on what an owner or admin chose in Settings. Sending is off until they turn it on. The story shows whether its estimate was sent, or why not, and the estimate is kept in OpenSCRUM either way.

## Presenter view {#presenter-view}

Whoever shares their screen in the call can switch to the presenter view with **Present** in the [meeting bar](#meeting-bar). It shows the meeting at a size the whole call can read:

- the story being estimated, its title large, with "Story 3 of 12" under it;
- the people in the session, a tile each with their name on one line, and how many have voted, such as "4 of 6 voted";
- after the reveal, the verdict and everyone's cards, larger.

All of it sits in the middle of the screen. The [timer](#timer) stays in the meeting bar, where everyone in the call also has it on their own screen.

It leaves out what is only yours: your own cards to vote with, which card you picked, the list of stories and the story's details. What moves the meeting on stays, for whoever may use it: **Reveal votes**, **Save estimate**, **Vote again** and **Next story**.

You can still vote while presenting, with the [keyboard](#keyboard): press the card's key, such as **5**, and your tile gets its tick and counts towards "4 of 6 voted" like everyone else's. A small note under the votes tells you whether you have voted ("You've voted", or "You haven't voted · press a number"), but never which card, so the room sees your card at the reveal along with everyone else's. If you are hosting without voting, it says so instead. Without a keyboard, vote from another window or device, which shows the session as usual.

Press **Esc**, or choose **Stop presenting** in the meeting bar, to leave it. The presenter view is a setting of your device, not of the session: nobody else's screen changes, and your browser remembers it, so the next meeting you open on this device starts in it too, until you leave it.

[Refinement](./refinement), [retrospectives](./retrospectives#presenter-view), [health checks](./health-checks#presenter-view) and [stand-ups](./standups#presenter-view) have a presenter view too.

## The session summary

Choose **Summary** in the [meeting bar](#meeting-bar) (in its **⋯** on a narrower screen) to see a record of the session. It lists each story, in order, with its tracker key (linked to the issue), the agreed estimate, the lowest and highest votes of the final round, and how many rounds of voting it took: one for the first vote, plus one each time **Vote again** was used. Below the list are the total of the estimates (only for number cards) and the stories that still have no estimate. Choose **Back to estimating** to return.

From the summary:

- **Copy as text** copies a plain-text version that pastes cleanly into Slack, Teams or a tracker comment. It uses no formatting codes: each story is a bullet, and links are written out in full, which those tools turn into links themselves. If the team ran a [confidence vote](#confidence-vote) and revealed it, its average, spread, concerns, risk notes and promoted action items are included.
- **Download Markdown** saves a Markdown (`.md`) version of the session summary and confidence vote.
- **Download CSV** saves a spreadsheet file with one row per story: title, tracker, key, URL, estimate, rounds and votes. It opens correctly in Excel and Google Sheets, including titles with commas, quotes and accented or non-Latin letters. A value that starts with `=`, `+`, `-` or `@` gets a leading apostrophe, so a spreadsheet never runs a story title as a formula.
- **Download PDF** and **Publish to Confluence** include both the estimated stories and the revealed confidence vote. See [Exporting summaries](./exports).

Only votes that were revealed are included, and only those of the last round. Anyone in your organisation who can open a session can open its summary and export it, including an archived session. It works on a phone too.

## Sprint confidence vote (Fist of Five) {#confidence-vote}

Once the team finishes estimating stories, choose **Confidence vote** in the [meeting bar](#meeting-bar) — or choose **Run confidence vote** directly from the wrap-up card shown after all stories have been estimated — to run a quick secret 1–5 check ("How confident are we in meeting this sprint commitment?").

- **Secret voting:** everyone picks a score from **1** (No confidence) to **5** (High confidence) in secret. The server never sends individual votes or aggregate averages until the round is revealed.
- **Live reveal:** revealing shows the average score, the 1–5 vote spread, each voter's score, and highlights low-confidence votes (**1** or **2**) as concerns to discuss.
- **Re-vote:** after discussing concerns or adjusting scope, choose **Re-vote** to clear the ballots and run the next round cleanly while keeping your recorded risk notes and action items.
- **Risk notes & team action items:** capture brief risk notes during discussion and promote any risk or concern directly into the team's [Action items](./action-items) list (where it can be assigned an owner, given a due date, and sent to a connected tracker).
- **Host mode, observers & guests:** a confidence vote attached to a planning poker session inherits the session's [host mode](#facilitating-a-session), [observers](#observers) (who cannot vote and are not waited for), and [guest link](#guests). Guests can cast a secret 1–5 vote and note risks.
- **Standalone checks:** you can also run a quick standalone confidence vote from **Planning → Confidence votes** (or from a [Sprint hub](./sprints)), with its own optional host mode, observers, guest link and exports.

## Async sessions {#async-sessions}

Not everyone can be on a call at the same time. A team across time zones, or one short on meeting time, can start a session as **async**: everyone votes on the stories in their own time, up to an end time, and the team then meets only to talk about the stories they disagree on.

### Starting one

1. Under **Start a session**, tick **Async: people take part in their own time**.
2. **Ends** shows when the session will end, 24 hours from now. Choose another date and time if you like, such as tomorrow at 10:00. You choose it in your own time zone, and it can be up to 30 days ahead.
3. Choose **Start**, add the stories, and share the session's link with **Share** as usual.

The end time is stored as one moment, so it is the same for everyone, and **everyone sees it in their own local time**, such as "Tue 24 Nov, 10:00 (in 5 hours)". On the **Planning** page, a session that is waiting for its end time is marked **Async**. An async session belongs to a team like any other, and starts with that team's cards.

A live session cannot be made async afterwards. Only a session started as async is one.

### Voting

Each person goes through the stories at their own pace. The panel shows one story at a time, with its details; the list marks which one, and on a phone the button under its title says, such as **Story 3 of 12**. Choose a card, then **Next story**. You can go back to any story, or open one from the list, and change your vote until the session ends. The list shows what you chose for each story, or **Not voted**, and the banner at the top shows your progress, such as "7 of 12 voted".

Stories can be added while the session is open. They count towards everyone's progress.

**Votes stay secret until the end.** The server does not send anyone else's votes to your browser, to the API or to a [webhook](./webhooks) before then. It does not even say who has voted on what. Only your own votes are sent to you. The session's summary and its CSV show no votes until they are revealed.

While a session is async, **Reveal votes**, **Vote again** and **Save estimate** are not offered: those belong to the live part. Guests cannot join an async session while it is waiting for its end time, and the cards cannot be changed once anyone has voted.

### Who has finished

The host, owners and admins can open **Who has finished** in the banner. It lists each person with how many stories they have voted on, such as "7 of 12 voted", and **Finished** for those who have voted on all of them. It never shows what anyone voted. Everyone else sees only their own progress.

The people it waits for are the members of the session's team, or everyone in the organisation if it has none, and anyone else who has voted. A [host who has chosen not to vote](#facilitating-a-session) and anyone [watching without voting](#observers) are left out.

### At the end time

When the end time passes, the votes on every story are revealed at once, to everyone, and the session carries on as an ordinary live session. This is done by the server, so it happens even if nobody has the page open. It can take up to a minute after the end time. Votes are not taken in that minute.

You do not have to wait. **Reveal now** in the banner reveals everything straight away and switches the session to live. In a [hosted session](#facilitating-a-session) only the host has the button, and in any other session anyone does. It asks first, because it cannot be undone: **an async session can be switched to live early, but a live session cannot go back to async.**

### Talking through the rest

Once revealed, **Votes from the async part** lists every story with a summary of how the votes went: "Everyone chose 5", how far they spread ("Votes 5–13"), the average for [evenly spaced cards](#cards), or the most common card for T-shirt sizes and other words. Open a story to see **How the votes spread**: a bar for each card someone chose, who chose the lowest and the highest card, and a suggested estimate.

**Accept agreed stories** saves the card in one step for every story without an estimate where **at least two people voted and all of them chose the same card**. A story where the votes differ, where everyone chose **?** or the coffee cup, or where only one person voted is left alone. It works as if you had saved each estimate yourself: it is the [host's](#facilitating-a-session) to do in a hosted session, each estimate is [sent to Jira or Linear](./issue-trackers#sending-agreed-estimates) if the organisation chose automatic sending, left for **Send to** if it chose manual, and not sent if it is off, and [webhooks](./webhooks#estimate-agreed) hear about each one.

The stories that are left are discussed live in the same session: choose **Discuss this story now**, or use the list as usual, then vote again, save an estimate, and move on.

### Reminders

If your instance has [email set up](/self-hosting/configuration#email), the people who have **not voted on every story** get one email about **3 hours** before the end time, with a link to the session. It is sent once, and not to anyone who has finished. A session started with less than 3 hours to go has no reminder, as everyone has only just been told about it. Without email, nothing is sent and nothing else changes.

## Hosting a session {#facilitating-a-session}

In a big team, anyone being able to reveal the votes can mean an early reveal, or two people saving different estimates. A session can have a host who alone moves the meeting on.

Hosting is off by default, so that "anyone can do anything" stays the quick way to run a session; the meeting bar then says **No host**. Whoever starts a session is the one who hosts it once hosting is on. That person, an owner or an admin chooses **No host** in the [meeting bar](#meeting-bar), which says what a host does, and ticks **Only the host moves the meeting on**. The bar then says who hosts, such as **Host: Priya**, and everyone in the session can open it to see what that means.

While a session is hosted:

- Only the host can reveal the votes, choose **Vote again**, save an estimate, send estimates to Jira or Linear, send a story's changes or create it in Jira or Linear, choose the story to estimate, move on with **Next story**, edit a story's title, change the order of the stories, and remove stories. Everyone else does not see those buttons. The server refuses these from anyone else too.
- Everyone can still vote, add stories (one at a time or several) and import stories.
- The host is marked **Host** beside their name in the list of people.
- The host can untick **I vote too** if they would rather not vote. Their card is then left out of the votes, and the votes they had already cast on stories not yet revealed are taken back. They are then an [observer](#observers), like anyone else who watches without voting.

Everyone sees changes as they happen. Unticking **Only the host moves the meeting on** puts the session back as it was, with everyone able to do everything.

### Handing over and taking over

The host can choose someone else who has the session open under **Hand hosting to someone else**. The new host chooses afresh whether they vote.

If the host has left the call, an owner or an admin chooses **Take over as host**, or hands the role to someone else.

## Reference stories {#reference-stories}

Keep estimates calibrated over time by pinning 1 to 3 benchmark stories per card value (for example, what a "3" or an "8" looks like for your team).

- **Viewing while estimating:** when a team (or organisation) has reference stories, a collapsible **Reference stories** panel appears at the top of the voting stage in both live and async sessions, and for guests too. It starts collapsed so it stays out of the way on phones and laptops, and is hidden in the presenter view.
- **Pinning from a session:** once a story has an agreed estimate, owners, admins and the team's admins can choose **Pin as reference** from the story's **⋯** menu and add an optional note explaining why it is a good benchmark.
- **Managing benchmarks:** add, edit or remove team reference stories under **Team settings → Reference stories**, or organisation-wide benchmarks under **Settings → Reference stories**. A team without its own reference stories inherits the organisation's.
- **Snapshots:** each reference story stores a snapshot of the title, card value, notes and optional tracker link, so archiving or deleting old planning sessions (including via data retention) never removes or breaks it.

## Timer {#timer}

Timebox the voting with a shared timer. Choose the timer button in the [meeting bar](#meeting-bar), then 1, 2, 3, 5 or 10 minutes, or type any whole number of minutes up to 60 and choose **Start**.

Everyone who has the session open sees the same countdown in the meeting bar, live, even if their device's clock is wrong, and a reloaded page shows the right time at once. Choose the countdown for its controls: **+1 minute** adds a minute, **Pause** keeps what is left until **Resume**, and **Stop** removes it. A timer can be started again at any time to replace the old one.

When the time is up everyone sees **Time's up** and hears a short chime. Each person can switch the sound off with **Sound when time is up**, under the countdown, and the browser remembers the choice. The chime is made in the browser, so nothing is downloaded. Screen readers are told when the timer starts, when a minute is left and when time is up, not every second.

The timer never does anything to the session itself: it does not reveal the votes or move to another story, so the host or the team still decides when to do that. Unless the session is [hosted](#facilitating-a-session), anyone in it can use the timer. In a hosted session only the host sees the timer's controls, and everyone else just sees the countdown. [Guests](#guests) see the countdown too, but never its controls.

## Guests

A session can take guests: people with no account, such as a contractor, someone from another team or a stakeholder joining once. Guest links are off until someone turns them on.

Whoever started the session, an owner or an admin turns the link on in **Share**, under **Guest link**, with **Turn on guest link**. Copy the link and send it. Opening it asks for a display name and nothing else, and then the person is in the session and can vote. It works on a phone, and needs no sign-up.

When you turn the link on, or replace it, **Link works for** says how long it works: **Until it is turned off**, **1 day**, **7 days** or **30 days**. **Share** then shows until when it works. Once that time is over, nobody can join by the link, anyone who opens it is told it has expired, and the guests who joined with it are out of the session. Replace it to let guests in again: the new link has a new address, and the old one never works again. A link you send outside your organisation is best given the shortest time that covers the meeting.

A guest's page has the same meeting bar, with the session's name, the timer, "You're joining as" their name, and **Leave**. Leaving closes the session for them, so they are no longer listed among the people here; their votes so far stay, and the link lets them back in until their 24 hours are up.

Guests are marked **Guest** in the list of people. They can:

- vote, and see the votes once they are revealed;
- [watch without voting](#observers) instead, and switch back;
- see the session's stories, and the details shown with them, including the description, status, labels and assignee copied from Jira or Linear. Anyone with the link can read these, so turn the link off for a session whose stories should not be shared.

They cannot do anything else. They cannot add, import or remove stories, reveal votes, save estimates, change the cards, rename, archive or delete the session, or see the summary. They cannot see any other session, the team, the settings or the trackers, and they are never the [host](#facilitating-a-session) and cannot be handed the role. A guest is not a member of your organisation and does not appear on the Team page.

A guest stays in for 24 hours after joining, or until the link expires if that is sooner. The link can be **replaced** or **turned off** at any time in **Share**. Either one removes the guests who joined with it straight away, together with their votes, and their screens are closed, so both ask you to confirm first. A replaced link gives a new address; the old one stops working.

Owners and admins can turn guest links off for the whole organisation under **Settings → Guest links**. That switches off every link in the organisation and removes every guest, with their votes, so unticking **Allow guest links** asks you to confirm first. Turning guest links back on does not bring any link back. While they are off, **Share** offers only the link for members.

Guests work the same on the self-hosted and the hosted service.

## Who can do what

Anyone in your organisation can open any of its sessions. Unless a session is [hosted](#facilitating-a-session), anyone can do everything in it: add and remove stories, vote, reveal the votes, vote again, save estimates, choose the story to estimate, change the cards, and rename or archive the session.

| | Anyone | Host | Owner or admin |
|---|---|---|---|
| Vote, add stories, import stories | Yes | Yes | Yes |
| Reveal votes, vote again, save an estimate, send estimates to the tracker, choose the story to estimate, remove stories | Only if the session is not hosted | Yes | Only if the session is not hosted, or after taking over |
| Send a story's changes to the tracker, create a typed-in story there | Only if the session is not hosted | Yes | Only if the session is not hosted, or after taking over |
| Switch hosting on or off | No | Yes | Yes |
| Hand the host role to someone else | No | Yes | Yes, which is also how they take it over |
| Choose whether the host votes | No | Yes | No |
| [Watch without voting](#observers), or vote again | Yes, for themselves, guests too | Yes | Yes |
| Choose who else votes and who watches | Only if the session is not hosted | Yes | Only if the session is not hosted, or after taking over |
| Delete the session | Whoever started it | Whoever started it | Yes |
| Turn the [guest link](#guests) on, replace it or turn it off | Whoever started the session | Whoever started the session | Yes |

Deleting a session is the one thing that does not depend on hosting: only whoever started it, an owner or an admin can do that.

People in other organisations cannot see or open your sessions. [Guests](#guests) can open only the one session whose link they used, and can only vote in it, or watch it without voting.
