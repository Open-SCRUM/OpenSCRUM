# Exporting summaries

Every meeting has a summary: what was estimated in [planning poker](./planning-poker), what was decided in [refinement](./refinement), the board and action items of a [retrospective](./retrospectives), the results of a [health check](./health-checks) and each day of a [stand-up](./standups). You can take it away to file it, share it or paste it elsewhere.

The summary page of each meeting has the same two buttons:

- **Copy as text** copies the summary as plain text.
- **Export** opens a menu with the files the meeting has, plus **Publish to Confluence**, **Publish to Notion** and **Publish to Linear** when your organisation has connected them.

A format a meeting does not have is not in its menu.

| | Planning poker | Capacity plan | Confidence vote | Refinement | Sprint review | Retrospective | Health check | Stand-up | Sprint digest |
|---|---|---|---|---|---|---|---|---|---|
| Copy as text | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Markdown | ✓ | ✓ | ✓ | | ✓ | ✓ | ✓ | | ✓ |
| CSV | ✓ | | | ✓ | | | | | |
| PDF | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Confluence | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Notion | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Linear Documents | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

Everything is written in your language: the one saved on your account, or else the one your browser asks for. Summaries leave out what the meetings never show. A retrospective summary never says who wrote a card, and a health check's never says who voted what.

A health check has a summary once its votes are revealed, and a retrospective once voting has ended. Until then there is nothing to export.

## Text {#text}

**Copy as text** copies the summary with no formatting codes, ready to paste into Slack, Microsoft Teams or a tracker comment. Each item is a bullet (•), and links are written out in full, which those tools turn into links themselves. On a plain-HTTP address, where browsers do not allow copying, the text is shown for you to copy by hand.

## Markdown {#markdown}

Planning poker sessions, capacity plans, confidence votes, sprint reviews, retrospectives, health checks and Sprint digests download as a Markdown file (`.md`), with headings, lists and, for a health check, a table of the areas. Text that people typed is escaped, so a card cannot add headings, links or HTML to the file.

## CSV {#csv}

Planning poker sessions and refinement meetings download as a spreadsheet file (`.csv`) with one row per story. See [planning poker](./planning-poker) and [refinement](./refinement) for the columns. It opens correctly in Excel and Google Sheets, accented and non-Latin letters included. A value that starts with `=`, `+`, `-` or `@` gets a leading apostrophe, so a spreadsheet never runs it as a formula.

## PDF {#pdf}

**Download PDF** saves the summary as a document to print or file, on A4 pages:

- at the top, the summary's title, then the meeting's team (if it has one), its date and how many people took part
- the summary in its sections, as on the summary page: the stories, a retrospective's columns, each person's update, the action items
- at the foot of every page, the title and the page number: "Page 2 of 3"

The date is the day the meeting was held: a scheduled retrospective or health check's scheduled day, a stand-up's day, or else the day the meeting was started. Everyone who voted, wrote a card or answered counts as taking part, guests included. People who only watched do not count, and nor does anyone who has since deleted their account.

The PDF is made on the OpenSCRUM server. Its font, Roboto, has the letters of German and the other European languages, including accented ones, as well as Greek and Cyrillic. Links in the summary, such as a story's issue, can be clicked in the PDF.

For a stand-up, the PDF is of the day you are looking at.

## Publishing to Confluence {#confluence}

If your organisation has [Jira Cloud connected](./issue-trackers#confluence), **Publish to Confluence** makes the summary a page in Confluence on the same Atlassian site:

1. Choose **Export**, then **Publish to Confluence**.
2. Choose a **space**, and, if you want, a page in it to put the summary **under**. Otherwise it goes at the top of the space.
3. Choose **Publish**. When it is done, **Open in Confluence** takes you to the page.

The page is titled with the summary's title and the meeting's date, for example "Sprint 12 – retrospective (26 November 2026)", because a space cannot have two pages with the same title. A stand-up's title has its day already. It starts with the team, the date and how many took part, then the summary, with headings, lists and links.

**Publishing again updates the same page**. Once a summary has a page, the menu says **Update in Confluence**, and publishing replaces what the page says with the summary as it is now, as a new version of the page. Confluence keeps the earlier versions in the page's history. The page stays where it is, even if someone moved it. If it was deleted in Confluence, publishing again makes a new one, offered in the same space (under the team's page, if the team publishes there).

Each stand-up day has a page of its own.

**OpenSCRUM remembers where each team published.** The next time anyone publishes one of the team's meetings, the dialog starts on the same space and page. A meeting with no team starts on the first space.

### Which spaces you can publish to

Confluence is reached with the account Jira was connected with, the same as everything else in the [shared connection](./issue-trackers#connecting-a-tracker). The **space** list only has the spaces that account may add pages to, and OpenSCRUM checks again with Confluence when you publish. Updating a page needs that account to be allowed to edit it. The parent page list shows up to 250 pages of the space, by title.

Anyone in the organisation who can see a meeting's summary can publish it. The page is created and edited in Confluence as the account Jira was connected with.

### When publishing is not offered

**Publish to Confluence** is only in the menu when the organisation's Jira connection can reach Confluence:

- **Jira Cloud connected with Connect with Jira (OAuth)** needs write access, which now includes the Confluence scopes. A connection made before publishing to Confluence was possible does not have them, and has to be [connected again](./issue-trackers#confluence-scopes). Owners and admins see **Connect Jira again to publish to Confluence** in the menu instead, which takes them to Atlassian to agree to it. Other members do not see Confluence in the menu until then.
- **Jira Cloud connected with an API token** can publish if the token's account uses Confluence on that site.
- **Jira Data Center** cannot: Confluence Data Center is not supported.

If Atlassian stops accepting the connection, for example because someone removed OpenSCRUM under **Connected apps** in their Atlassian account, publishing says that an owner or admin needs to connect Jira again.

## Publishing to Notion {#notion}

Owners and admins can connect a Notion workspace under **Settings → Summary publishing**, either with **Connect with Notion** (when [Notion OAuth](/self-hosting/configuration#connect-with-notion) is configured) or by pasting a Notion internal integration token. The token is encrypted at rest with the organisation's encryption key.

Once Notion is connected, **Publish to Notion** appears in the **Export** menu of every meeting summary:

1. Choose **Export**, then **Publish to Notion**.
2. Choose a **parent page or database** that has been shared with your Notion integration.
3. Choose **Publish**. When it is done, **Open in Notion** takes you to the page.

The summary Markdown is converted into native Notion blocks — headings, paragraphs, formatted text and links, bulleted and numbered lists, action-item checklists, dividers, quotes, code blocks and tables (such as a health check's results table). The page is titled with the summary's title and the meeting's date (except stand-ups, whose title already includes the day).

**Publishing again updates the same page.** Once a summary has a Notion page, the menu says **Update in Notion**, and publishing updates its title and replaces its body blocks in place rather than creating a duplicate. If the page was trashed or archived in Notion, publishing again creates a new page under the team's remembered parent.

**OpenSCRUM remembers each team's preferred publisher and parent location.** The next time anyone publishes one of the team's meetings, the team's most recently used publisher appears first in the menu and the Notion dialog starts on the same parent page or database.

Anyone in the organisation who can see a meeting's summary can publish it. Only pages and databases explicitly shared with the Notion integration (or granted during OAuth) appear in the target picker.

## Publishing to Linear Documents {#linear-documents}

If your organisation has [Linear connected](./issue-trackers), **Publish to Linear** creates a Linear Document directly in your connected Linear workspace:

1. Choose **Export**, then **Publish to Linear**.
2. Choose a **project** to attach the document to, or leave it on **Workspace (no project)** to create a workspace-level document.
3. Choose **Publish**. When it is done, **Open in Linear** takes you to the document.

The summary is published as clean Markdown with the team, date and participant metadata at the top. Each stand-up day gets its own document.

**Publishing again updates the same document.** Once a summary has a Linear Document, the menu says **Update in Linear**, and publishing updates that document's title and Markdown body in place rather than creating duplicates. If the document was trashed or archived in Linear, publishing again creates a new one in the team's remembered project (or workspace).

**OpenSCRUM remembers each team's project choice** and puts the team's most recently used publisher first in the **Export** menu.

### Linear permissions

Publishing Linear Documents reuses your organisation's existing Linear connection:

- **Connected with Connect with Linear (OAuth)** requires **write access** (`write` scope, which covers Linear Document mutations). If Linear was connected read-only, owners and admins see **Connect Linear again to publish documents** in the **Export** menu.
- **Connected with a personal API key** can publish as long as the key has permission to create and edit documents in the workspace.

## With the API {#api}

The same exports can be had with an [API token](./api), next to each meeting's summary:

- `GET …/summary` gives the summary as JSON, its text included.
- `GET …/summary.csv` (planning poker and refinement) and `GET …/summary.md` (retrospectives and health checks) give the files.
- `GET …/summary.pdf` gives the PDF, for every kind of meeting.

For example `/api/retrospectives/{id}/summary.pdf`. A stand-up's take `?day=2026-11-26` for another day than today.

## Not available yet

- Exporting as an image, an Excel workbook or a Word document.
- Publishing to Confluence Data Center, or to another site than the connected Jira's.
- Moving an already published page or document to a different Confluence space, Notion parent or Linear project from OpenSCRUM: move it in Confluence, Notion or Linear instead.
