# Daily stand-ups

A daily stand-up is the one SCRUM meeting that happens every day, so it is built differently from the others. A stand-up is **one meeting with one link** that your team can bookmark. Each day it opens on that day's page, where everyone writes a short update, sees what the rest of the team wrote, and can see their own issues from Jira or Linear beside it, so nobody has to remember what they worked on. When the team meets, a live mode goes round the team one person at a time.

Like the other meetings, it updates live for everyone who has it open, and it works on a phone as well as a laptop.

## Starting a stand-up

1. On the **Stand-ups** page, under **Start a stand-up**, enter a name such as "Web team stand-up".
2. If your organisation uses [teams](./accounts-and-organisations#teams), choose the team it is for, or the whole organisation.
3. Choose **Start**.
4. Choose **Share** in the meeting bar and copy the stand-up's link, or bookmark the page. Anyone in your organisation can open it; they will be asked to sign in first if they are not already.

The meeting bar, at the top of a stand-up's page and edged in the stand-up's pink, works as in [planning poker](./planning-poker#meeting-bar): where you are and the stand-up's name, the timer, who [hosts](#facilitating) it, **Summary**, **Share**, **Present** (the [presenter view](#presenter-view)) and **⋯**. On a narrower screen the host and **Summary** move into **⋯**, **Present** does below 768 pixels wide, and on a phone **Share** does too.

Stand-ups are listed on the **Stand-ups** page, newest first, and can be filtered by team.

A stand-up of a team lists the people in that team. A stand-up of the whole organisation lists everyone. Someone outside the team who writes an update is listed too.

## One link, one day at a time

The stand-up's address always opens **today**. The first time anyone opens it on a new day, that day is created, with its own answers, ticked issues and blockers. Yesterday's stay as they were.

- **The date is the server's.** A day is a calendar date by the clock and time zone of the server that runs OpenSCRUM (on a self-hosted install, [set the server's `TZ`](/self-hosting/configuration#time-zone) to your own time zone so that a day starts when your day does). It is not the date on your computer, and there are no time zones for individual people. If your team works across several time zones, the day changes at the server's midnight for everyone.
- **Past days.** The date at the top of the page is also the list of days: choose another date from it to read an earlier day. Until the stand-up has more than one day, the date is shown on its own. A past day can be read but not changed. The list shows the latest 90 days.
- **A page left open overnight** is not written into the new day by mistake: if you write something on a day that is over, you are told, and can open today's page.

## Questions

A stand-up starts with three questions: **Yesterday**, **Today** and **Blockers**. Whoever started the stand-up, the team's admins, and owners and admins can change them under **⋯** in the meeting bar, **Questions…**. A stand-up has between two and five questions.

A change applies from the next day, and to today as well if nobody has answered yet. Days before are never rewritten: they keep the questions they were asked.

## Writing your update

Your own card has a box for each question. Write any time that day: what you write is saved as you go (when you pause typing or click away), and you do not have to be there when the team meets. Everyone who opens the stand-up sees everyone's answers so far, so a team can use it as a written stand-up, as a live one, or both.

Clearing every box takes your update away again.

At the top of the page, everyone who has the stand-up open has a tile, as in [planning poker](./planning-poker), with a tick once they have written their update that day, and a bar shows how many have, such as "3 of 5 have written an update". On a phone the tiles are just initials.

Blockers are written in one place: the day's list of [blockers](#blockers-and-action-items), where each can become an action item. So with the built-in **Blockers** question, your card has **Raise a blocker** instead of a box, which takes you to that list. If your card already has an answer to **Blockers**, its box stays so that you can change it. A question a team typed in, even one about blockers, always has a box.

## Your issues from the tracker

If your organisation has [connected Jira or Linear](./issue-trackers), each person's card shows their **issues in progress** beside their answers.

- **Matched by email address.** The people are matched to the tracker by the email address of their OpenSCRUM account: a person is the Linear user, or the Jira user, with the same address. Issues in progress are those assigned to them in a status that Linear calls *started*, or that Jira puts in the *In Progress* status category.
- **Limited to the team's place in the tracker.** If the team has chosen where it works in the tracker (a [Linear team or Jira project](./accounts-and-organisations#teams), under the team's settings), only issues there are shown. A team that has not chosen, and a stand-up of the whole organisation, show all of someone's issues in progress.
- **Jira and Linear.** Linear, Jira Cloud and Jira Data Center all work. An organisation connected to both shows both.
- **Tick the issues you will mention.** On your own card, tick the issues you are going to talk about. The ticked ones are kept with the day, with their key, title and link, so the day reads the same later, even if the issue changes or the tracker cannot be reached. Everyone sees what you ticked. You can only tick your own issues in progress.
- **Link an issue to a blocker.** When you raise a [blocker](#blockers-and-action-items), you can say which of your ticked issues it is about.

A few things to know:

- With **no tracker connection**, the issues column is not shown at all.
- Someone with **no matching account** in the tracker simply has no issues listed. It is not an error. People who hide their email address in Jira Cloud cannot be matched, because Jira does not tell OpenSCRUM the address; they have no issues listed, but can still write their update.
- OpenSCRUM remembers what the tracker said about a person for **about a minute**, so a stand-up of ten people opened by ten people does not mean a hundred requests. An issue you move to *In Progress* may take up to a minute to appear.
- If the tracker cannot be reached, or no longer accepts its saved details, the stand-up says so above the updates and carries on without issues.

Nothing is ever written to the tracker. Stand-ups only read from it.

## The live stand-up

When the team meets, choose **Start the live stand-up**. It goes through the people one at a time:

- **Whose turn it is** is highlighted for everyone, with **Speaking** on their card, and the page scrolls to them. Screen readers are told whose turn it is.
- **Next person** moves on. After the last person it says that everyone has had their turn. **Give the turn to** hands it to someone in particular, and **Stop** ends the live stand-up. Nothing is lost by stopping: the updates stay.
- **The order** is **Alphabetical** or **Shuffled**. A shuffle is the same for everyone and does not change when someone joins; **Shuffle again** makes a new one. The order shown on the cards is the speaking order.
- **A timer** counts down for everyone in the meeting bar, as in the other meetings: choose the timer button and a time (for example one minute each), then choose the countdown for **+1 minute**, pause, resume or stop. It never moves the stand-up on by itself. See the [timer](./planning-poker#timer).

Everyone sees the live stand-up as it happens, and each day starts with the live stand-up not started.

### Presenter view {#presenter-view}

Whoever shares their screen in the call can choose **Present** in the meeting bar (in **⋯** on a narrower screen) to show the stand-up at a size the whole call can read:

- **Before the live stand-up**, the day, a large tile for each person here with a tick once they have written their update, how many have, and **Start the live stand-up**.
- **During it**, whoever is speaking fills the screen: their name, their answers and blockers, and the issues they ticked to mention (or, if they ticked none, their issues in progress from the tracker). The timer is shown large, and who is next is listed, small, along the bottom. **Next person** and **Stop** are there for whoever may move the stand-up on.

It leaves out the boxes to write in, the day picker and the order. Press **Esc**, or choose **Stop presenting**, to leave it. It is a setting of your device and changes nobody else's screen; it works as in [planning poker](./planning-poker#presenter-view).

### Hosting {#facilitating}

Anyone can start the live stand-up and move to the next person, unless the stand-up has a **host**; the meeting bar then says **No host**. Whoever starts a stand-up is the one who hosts it once hosting is on. They, and owners and admins, choose **No host** in the meeting bar, which says what a host does, and tick **Only the host moves the meeting on**; the bar then says who hosts, such as **Host: Priya**. In a hosted stand-up only the host starts and stops the live stand-up, moves to the next person, chooses the order and runs the timer. Everyone else still writes their update, ticks issues and raises blockers. The host can hand the role to someone else who has the stand-up open, and an owner or admin can take it over with **Take over as host**, for when the host is away.

## Blockers and action items

Anyone can raise a **blocker** on today's page, with an optional link to one of their ticked issues. At the end of the stand-up the blockers are in one list for the whole team.

Each blocker can become an **action item** with **Make action item**, once. An action item has a title, an optional owner and a tick for done:

- Action items belong to the stand-up, not to a day. Open ones stay on every day's page until they are done, so a blocker that turned into work does not disappear tomorrow. A done item stays on the day it was done.
- Whoever raised a blocker can remove it, and so can whoever started the stand-up, its host, and owners and admins.
- An action item outlives the blocker it came from.

## The summary

Choose **Summary** in the meeting bar (in its **⋯** on a narrower screen) to see a plain-text summary of the day, and **Copy as text** to paste it into Slack, Teams or a tracker comment. It lists what each person wrote (and who has not written anything), the blockers, and the action items with their owners and whether they are done. It uses no formatting, so it looks right wherever it is pasted. Past days have a summary too.

## Renaming, archiving and deleting

**⋯** in the meeting bar has these, as in the other meetings:

- **Rename…**: anyone in the organisation can.
- **Archive** hides the stand-up from the main list and makes it read-only, with every day as it was; no new days are made. **Restore** brings it back. Archived stand-ups are under **Archived stand-ups**.
- **Delete** removes the stand-up with every day, answer, blocker and action item, for everyone. Only whoever started it, and owners and admins, can.

Stand-ups can also be moved to another team, or to the whole organisation, from the list.

## Your data

- **Deleted accounts.** If someone deletes their account, what they wrote stays in the days it was written on, shown as from a **Former member**. The issues they ticked are no longer shown, and their action items lose their owner but are kept. The updates a person wrote are part of the copy of their data that they can download ([Your account](./accounts-and-organisations#your-account)).
- **Data retention.** If [data retention](./data-retention) is on, a **day** of a stand-up counts as changed when something is written, ticked or raised on it, and is deleted (or, with **Keep a skeleton**, reduced to its date) once it has gone unchanged for longer than the period you chose. The stand-up itself stays, because it is recurring, and so do action items that are not done.

## Submitting from Slack or Microsoft Teams

If your team connects the optional [two-way Slack or Microsoft Teams bot](./chat-notifications#two-way-bot) under **Team settings**, OpenSCRUM can prompt the channel at your team's daily stand-up time and let team members submit their update directly from a Slack modal (`/openscrum standup` or the prompt button) or a Microsoft Teams Adaptive Card. Answers sync live into today's stand-up page in OpenSCRUM and update the combined summary in the channel.

## Not included

There are no AI summaries, and no per-person time zones for stand-up calendar dates (though scheduled chat stand-up prompts use the team's configured IANA time zone).
