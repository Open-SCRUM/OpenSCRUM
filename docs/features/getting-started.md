# Getting started

A new organisation is led from its name to its first meeting: you invite the people you work with, then a short checklist on the home page shows what is left, with a sample planning session to try a meeting straight away.

On a fresh [self-hosted install](/self-hosting/installation#first-start) the setup wizard creates the first account and organisation; the checklist below then appears on the home page in the same way.

## Inviting your team

Right after you name a new organisation, OpenSCRUM asks who to invite.

- Enter an email address on each row and choose a role for it: **Member** or **Admin**. **Add another** adds a row.
- To invite many people at once, paste a list of addresses into a row, for example from a spreadsheet or the To line of an email. Each address gets a row of its own, with the role of the row you pasted into; addresses already in the list are not added twice.
- Choose **Send invitation** (**Send 3 invitations** for three, and so on), or **Create invitation** on an installation without [email](/self-hosting/configuration#email), which leaves sharing the links to you. The people invited are listed underneath, each with **Copy link** to share the invitation yourself.
- If an invitation cannot be made, for example because that person is already invited, its row stays with the reason, and the others go ahead.

Choose **Skip for now** to go straight to the home page, or **Continue** once you have invited someone. You can invite people later from the **Team** page, which has the same rows, roles and pasting under **Invite people**.

Only owners and admins can invite people, so only they see the invite step and the Team page's invitations.

## The getting-started checklist

Owners and admins see a **Get started** checklist at the top of the home page, with how many of its steps are done:

| Step | Done when | Leads to |
|---|---|---|
| Invite your team | Someone else is in the organisation, or has been invited | **Team** |
| Connect Jira or Linear | A [tracker is connected](./issue-trackers) | **Settings → Issue trackers** |
| Create a team | The organisation has a [team](./accounts-and-organisations#teams) | **Team** |
| Run a first meeting | A meeting of any kind has been started, archived or not | **Start a sample session**, or **Start a meeting** for a planning session of your own |

Each step is ticked off from what the organisation already has, so a step done another way (inviting from the Team page, say) counts too. The checklist is the same for every owner and admin of the organisation.

It disappears once every step is done. **Dismiss** puts it away earlier, for the whole organisation and for good. Members never see it, as the steps are for owners and admins to take.

### Sample planning session

**Start a sample session** starts a planning poker session called **Sample planning session** with four example stories, in your language, and opens it, ready to vote on the first story. It is an ordinary session in every way: invite people into it, try the reveal and saving an estimate, then archive or delete it like any other.

## Pointers to a tracker

While an organisation has no meetings and no tracker connected, the home page's empty list of meetings points owners and admins to connecting Jira or Linear, so that stories can be brought into meetings. Members, who cannot connect one, do not see it.
