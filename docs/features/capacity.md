# Capacity planning

Before a team commits to a sprint, it needs to know how much it can take on, and that depends on who is away. Jira has no built-in way to record time off, and Linear's capacity view only looks at velocity. **Capacity planning** puts both together, so a team no longer needs a spreadsheet for it.

It is used at the start of sprint planning, on the **Capacity** page. For one sprint (or one range of dates) it shows:

- **who is available**: each person's days away and how much of their time is on this team, filled in by the team together
- **velocity**: the points the team usually completes, read from the tracker
- **capacity**: velocity scaled by the share of person-days that are available, with the working shown in words
- **what is already in the sprint**, from the tracker, set against that capacity: "over by 4 points" or "room for 6 points"

Like the meetings, it updates live for everyone who has it open, and it works on a phone as well as a laptop.

## Choosing the sprint

Open **Capacity**, choose the **team**, or **Whole organisation**, and then the sprint:

- **A sprint or cycle from the team's tracker.** If the team has [chosen a place in a tracker](./issue-trackers#team-defaults) in its settings (a Jira project, a Linear team, a GitHub repository, an Azure DevOps project or team, or a GitLab project), and that tracker is [connected](./issue-trackers), the active and upcoming sprints (Jira), cycles (Linear), milestones (GitHub), iterations (Azure DevOps), or iterations/milestones (GitLab) are listed. Choose **Plan this sprint**. If the team has chosen more than one, you choose which tracker first.
- **Dates you type in.** Enter a start and an end date and choose **Plan these dates**. This works for every team, whether or not it has a tracker.

**Working days** are Monday to Friday, counting both the first and the last date. Public holidays are not taken off: put them in as days away.

Each team, and the whole organisation, has one plan for each sprint (or range of dates). Choosing the same sprint again opens the same plan, with the same numbers, and the page lists a team's recent plans so you can go back to them. Choosing another sprint, or another team, starts a separate plan.

The **Whole organisation** plan counts everyone in the organisation. It has no tracker, because the tracker is chosen per team, so its sprint is a range of dates and its velocity is typed in.

### Jira boards

Jira's sprints belong to a scrum board. OpenSCRUM finds the scrum boards of the team's Jira project:

- With **one scrum board**, its sprints are listed.
- With **several**, you choose which board the team uses.
- With **only a kanban board**, there are no sprints to choose from. The page says so, and you enter the dates instead.

Sprints that Jira has not given dates to yet are listed too. Open one and enter its dates on the plan.

### Linear cycles

A Linear cycle ends at the moment the next one starts, so its last working day is the day before the day it ends on.

### GitHub milestones {#github-milestones}

A repository's open milestones are its sprints: the one due soonest is the current one, and the others are to come, by due date. A milestone has a due date but no start date, so a plan for one has no dates until you enter them, as for a Jira sprint not yet scheduled.

### Azure DevOps iterations {#azure-devops-iterations}

Iterations belong to an Azure DevOps team, chosen in its sprint settings in Azure DevOps. If the team's default is an Azure DevOps team, its current and future iterations are listed, with their dates. If it is a whole project, with one team, that team's are; with several, you choose which team, as for a Jira project's boards.

### GitLab iterations and milestones {#gitlab-sprints}

When Iterations are available on your GitLab tier (Premium/Ultimate) and exist for the project's group, OpenSCRUM lists its current and upcoming iterations with their start and due dates. On GitLab Free, or when no iterations exist, OpenSCRUM falls back automatically to the project's and ancestor groups' active milestones (using their start and due dates when set).

## Who is available

Each person in the team has a row with two numbers:

- **Days away** in this sprint, in whole or half days.
- **On this team**, the percentage of their time that goes to this team. It starts at 100%. Someone who is on two teams, half each, is 50% on each.

Under each row the page says what that comes to, for example "8 person-days available: 8 of 10 working days."

Who can change a row:

- **Anyone in the team** can change their own row.
- **Team admins** can change every row of their team, and **owners and admins** every row of every plan.
- Everyone else can look, but the boxes are not shown to them.

Rows are saved when you leave a box or press Enter, and appear straight away for everyone else who has the plan open, so the team can fill it in together on a call. People in the team can also change the velocities (below), and add stories.

## Velocity

For a plan that comes from a tracker, velocity is the **average of the points completed in the last three closed sprints or cycles**. Each of the three is shown, and anyone who can change the plan can **type a number over it**, for example for a sprint that was unusual. The average uses what is typed where there is something typed, and what the tracker says elsewhere.

- **Jira** adds up the story points of the issues in each closed sprint that Jira says are done. The story points field is found the way [sending estimates](./issue-trackers) finds it: it is a number field called **Story point estimate** or **Story points**, whichever the site has, whatever its id is.
- **Linear** adds up the estimates of the issues each closed cycle completed. A team that estimates in T-shirt sizes counts the numbers Linear stores for them.
- **GitHub** adds up the points of the issues closed as done in the last three closed milestones, latest due first. Issues closed as not planned do not count. The points are read from where [estimates are sent](./trackers/github#github-estimates): the chosen project's number field, or else the issue's `estimate: N` label, when N is a number.
- **Azure DevOps** adds up the estimates of the team's work items in its last three past iterations whose state is in the **Completed** category, such as **Closed** or **Done**. Resolved and removed ones do not count, nor do tasks, which are part of their backlog item. The estimate is read from the field the project's process keeps it in, or the one [chosen instead](./trackers/azure-devops#azure-devops-estimates). Azure DevOps' own team capacity, in hours, is not read: days away are entered here.
- **GitLab** adds up the points of the closed issues in the last three closed iterations (or closed milestones on GitLab Free / when no iterations exist). Points are read from each issue's **Weight** field when set, or its `estimate: N` label otherwise.

Closed sprints are read each time the plan is opened. **Refresh** reads them again.

A team **without a tracker**, or a sprint chosen by dates, types its velocity in: **Points the team completes in a sprint**. So does a team whose tracker has no closed sprints yet.

## Capacity

Capacity is velocity scaled by the share of person-days that are available:

> **velocity × (available person-days ÷ full person-days)**

- **Full person-days** are the number of people × the working days in the sprint.
- **Available person-days** are, for each person, their working days less their days away, times the percentage of their time on this team.

The page writes the working out, for example:

> 34 of 40 person-days available → 85% of 30 points = 25.5 points

Four people for ten working days is 40 person-days. If 6 of them are days away, 34 are available, which is 85%, and 85% of a velocity of 30 is 25.5 points.

A few cases the page says plainly rather than guessing:

- **Someone at 50%** counts for half of their working days. Two people, one of them at 50%, with nobody away, is 15 of 20 person-days.
- **Nobody available** is 0 points, not an error.
- **No velocity yet** shows the person-days and asks for a velocity, with no points.
- **No one in the team**, or **no working days** between the dates, is said in words.

### Against what is already in the sprint

For a sprint or cycle from a tracker, the page also reads the **points already in it**, from the issues' story points (Jira), estimates (Linear and Azure DevOps) or points (GitHub, as for velocity), and sets them against the capacity:

> Over by 4 points: 29.5 in the sprint against a capacity of 25.5.

or "Room for 6 points". Cancelled Linear issues are not counted. Issues with no estimate count for nothing, and the page says how many there are.

## From planning poker

If the team has estimated its stories in [planning poker](./planning-poker), **Add stories from a planning session** puts them in the sprint:

1. Choose one of the team's planning sessions.
2. Tick the stories to add. Only a story that has an **agreed estimate** and is **linked to an issue** of the plan's tracker is listed. Stories you typed in yourself are not issues, so they cannot go in a sprint.
3. Choose **Add … to the sprint**.

Each story is put in the Jira sprint, the Linear cycle, the GitHub milestone (an issue of the milestone's own repository only) or the Azure DevOps iteration (a work item of the team's project only), and shown as **added**. Adding the same story again does nothing, so it never goes in twice.

Adding stories changes things in the tracker, so it needs the connection to have **write access**: a connection made with a token has it if the token allows it, and one made with **Connect with** has it if it was connected with write access. Without it, the choice of stories is not shown. Only people in the team, and owners and admins, can add stories. A plan for typed-in dates has no sprint in a tracker to add them to.

Adding a story moves the issue. It does not write its estimate onto the issue: turn on [sending estimates](./issue-trackers) for that, and the points in the sprint then count it.

## Sprint confidence vote (Fist of Five) & exports {#confidence-vote}

At the bottom of any capacity plan, choose **Run confidence vote** to check the team's confidence (1–5) in meeting the sprint commitment before locking it in:

- Everyone votes 1–5 in secret, with live reveal showing the average, 1–5 spread, and low-confidence concerns (votes of 1–2).
- After discussing risks, choose **Re-vote** to run a fresh round while keeping your risk notes and action items.
- Record brief risk notes and promote concerns directly to the team's [Action items](./action-items) list.
- Open the full view for optional host mode, observers and guest links.

Use **Copy as text** or **Export** at the top of a capacity plan to export the plan's dates, availability, velocity, calculated capacity, added stories, and revealed confidence vote as **text**, **Markdown**, **PDF**, or publish to **Confluence**. See [Exporting summaries](./exports).

## Saved plans and your data

Everything on a plan is saved as it is changed: each person's row, the typed-in velocities, the dates of a sprint that had none, and the stories added. Nothing is lost by closing the page.

- **Data retention.** If an owner or admin has turned on [data retention](./data-retention), a capacity plan that nobody has changed for the chosen number of days is deleted, together with the days away on it, whether or not meetings are kept as skeletons. Plans are not counted among the meetings in the warning that is shown before saving.
- **Your data.** **Download my data** on your Account page includes the days away you entered, under `capacityDaysAway`.
- **Deleting your account** deletes the days away you entered. The plan itself stays, for the team.
- **Deleting a team** deletes its plans.

Each organisation only ever sees its own plans.

## Limits

- Public holidays are not calendared: enter them as days away.
- A person's share of their time is a percentage, not hours.
- It plans one sprint at a time. There is no forecast beyond the next sprint.
- Velocity needs a scrum board (Jira), cycles (Linear), closed milestones (GitHub), past iterations (Azure DevOps) or closed iterations/milestones (GitLab); otherwise type it in.
- Like the rest of the tracker support, it has been tested against simulated Jira (Cloud and Data Center), Linear, GitHub, Azure DevOps and GitLab services, not real accounts.
