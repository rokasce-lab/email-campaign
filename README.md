# Content Factory

Internal workflow tool for NordVPN retention campaigns, in the five steps of
the retention team's mind map: **campaign details → visuals → preview →
copywriter review → output**, with a versioned audit trail behind every step.
Output is assembled email HTML and the copy of every other channel (push,
modal, slide-up, content card, UCP banner), downloaded as a ZIP or uploaded to
Braze.

AI copy generation is built and **verified against the live Nexos gateway**, but
**switched off by default**. Nothing in the workflow depends on it — copy is
typed in and reviewed by people, and the same guardrails run either way.

- **The one-page picture:** [`docs/OVERVIEW.html`](docs/OVERVIEW.html)
- **What each step and field is, as the retention team specified it:** [`docs/mind-map.png`](docs/mind-map.png)
- **How it all works, and how to operate it:** [`docs/HOW-IT-WORKS.md`](docs/HOW-IT-WORKS.md)
- Braze, reporting and Confluence, and what is unproven there: [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md)
- **What the 30 November meeting decided, and what it changes in the app:** [`docs/meeting-2026-11-30.md`](docs/meeting-2026-11-30.md)
- Every field, step by step, for the walk-through with the team: [`docs/field-walkthrough.md`](docs/field-walkthrough.md)
- What data leaves the app for Braze and the AI, and what could go wrong: [`docs/DATA-FLOWS.md`](docs/DATA-FLOWS.md)
- The two demos and how to show them: [`docs/demo-guide.html`](docs/demo-guide.html)
- Questions to ask each team before deciding what to automate: [`docs/interview-sheet.html`](docs/interview-sheet.html)
- The original design, which the build has since moved away from: [`docs/DESIGN.md`](docs/DESIGN.md)
- **Before sending anything to a customer:** [`docs/TEMPLATES-PENDING-VERIFICATION.md`](docs/TEMPLATES-PENDING-VERIFICATION.md)
- Operations: [`docs/RUNBOOK.md`](docs/RUNBOOK.md)
- The V1 test deploy, its settings and first-run steps: [`docs/DEPLOY-V1.md`](docs/DEPLOY-V1.md)

## Getting started

```bash
npm install
npm run db:migrate          # create the SQLite schema under ./data
npm run seed:admin          # admin user, workstream, disclaimers, templates
npm run seed:demo           # optional: demo users and four campaigns: two at Output, one at Copywriter review, one at Campaign details
npm run seed:examples       # the three finished campaigns as gold examples (seed:admin runs it too)
npm run dev                 # http://localhost:3000
```

`seed:admin` prints the admin credentials. `seed:demo` creates one user per
role (`retention@nordsec.com`, `copy@`, `design@`, `dev@`, all with password
`demo1234`) and four campaigns built through the five steps, each step taken by
the person who owns it:

- `Renewal_EarlyRenewal-26Q4_LT` is at **Output**. Campaign details and Visuals
  are filled in (a 5-day deal with DP text, so Main, Reminder 1 and Reminder 2,
  each with a DP version), the copywriter has approved and signed off the copy,
  the hero is approved, and the emails are assembled, so the export downloads.
- `V-Renewal-AllChannels-26Q4-December-2y81.36` is at **Output** too: the same campaign on
  every channel, so each send also has a push, a modal, a slide-up, a content
  card and a UCP banner. The one to open for app messages and the whole-send
  preview.
- `Renewal_Upgrade-Complete_LT` is at **Copywriter review**. A 3-day deal, so
  Main and Reminder, with draft copy and one open comment from the requester.
  Sign in as `copy@` to edit, approve or sign off.
- `V-Cancellation-SaveDeal-December-2y114.96` is at **Campaign details**, filled in but
  not signed off, with no visuals and no copy: the one to take through every
  step yourself, AI included (a 5-day deal with DP text, priced from the
  `CurrencyConverter-retention_p23` content block).

Rerunning `seed:demo` leaves a campaign that already exists as it is.

The demo seed is for a laptop. A **deployed** container runs `seed:admin` only,
so it starts with one account — the admin adds everyone else under **`/admin` →
People**, which is also where roles, passwords and access are managed.

## What it does

**Campaign details.** Replaces the Google Doc with the mind map's Step 1 as one
form. Its distinguishing feature is the **deal**: plan, prices, percent and
coupon code are the only values copy may quote, and every number and link in
the copy is checked against them and the CTA link mechanically. Everything else
in the form is direction the AI may read but nothing may quote.

**Visuals.** What each channel's visual should be, reference images, and the
image slots themselves: upload or generate, comment, approve.

**Copy.** One `content_item` per **touchpoint × channel block × variant tuple**,
generated from the brief's touchpoints and axes. A campaign declares its own
send moments and its own variant axes, so 26Q3 August Early Renewal is four
named touchpoints crossed with vertical A/B and Main/DP — 34 items, 16 of them
emails. Only the email body splits on both axes; notification copy is too short
to quote a price, so it splits on the vertical alone, exactly as the delivered
document does. Versions are append-only; every leaf field carries its source, status
and lock state. Notification copy is *derived* from its email and says so, until
someone edits it. Editing an approved item voids the approval and drags the
campaign back to review.

**Guardrails.** Run on every save, typed or generated:

| Rule | Level | Catches |
|---|---|---|
| Numeric grounding | blocks | `$0.98` where the brief says `$0.99`; any invented number |
| Coupon grounding | blocks | `NORDVIPP` where the code is `NORDVIP` |
| Offer completeness | blocks | an offer line that lost the price or the code |
| URL allowlist | blocks | any URL not in the fact sheet — including internal doc links |
| Disclaimer | blocks | a missing, unknown or mismatched disclaimer ID |
| Length limits | blocks / warns | subject over 70 chars, copy-on-visual over 6 words, >4 bullets |
| Banned claims | blocks | "100% secure", "military-grade", "guaranteed" |
| Spam lexicon | warns | all-caps runs, repeated exclamation marks |
| Urgency consistency | warns | "5 days left" surviving into reminder 2 |

Blocking findings stop the campaign advancing until the copy is fixed or
someone who can move the campaign on overrides the finding with a one-line
reason; editing that field brings the finding back. Warnings need a human
decision: the same people can dismiss one, with an optional reason, on the
same terms. The levels above are the defaults: an admin can set any rule to
block, advise or off per product (Admin → Guardrails → Rule states), and a
rule can be marked as not applying to one campaign, with a reason. A product's
knowledge-base page can give its own banned and warning phrases, allowed links,
disclaimer wording and limits (each inside a range the app owns) in place of
the ones in Settings, and the team's own checks, which advise until an admin
sets them to block. Before a rules change is saved, its effect on the open
campaigns and the gold examples can be previewed; Admin → Reports counts how
often each rule fires and is set aside, and what reviewers comment on.

**Review.** Field-anchored comments with one-click reason codes
(`tone | too-salesy | length | factual | structure | angle | legal | other`). A
comment carries two independent flags: whether it blocks approval, and whether
it goes into the next AI revision — a legal aside can hold the gate without
being shown to a model. Unresolved blocking comments are what open "changes
requested" and what hold the copy gate shut.

**Versions and diffs.** Every version is kept, with its author, its provenance
per field and its guardrail findings. Any two can be compared field by field,
and each approval screen shows *what changed since that reviewer's own last
sign-off* — not the whole document, which is how rubber-stamping starts.

**Assembly.** A pure function: `(template, approved copy, approved assets,
resolved disclaimer) → HTML`. Same inputs, same bytes; the hash is recorded.
No LLM touches production HTML. Braze Liquid passes through verbatim. All four
layouts the design system documents are built — standard with image, standard
without, with bullet points, with icons.

**Validation.** Runs on the rendered bytes: design-system contract, spacer
heights, exactly one CTA, image alt and dimensions, link and UTM checks, Liquid
balance, footer snippet present once, disclaimer byte-equality against the
library, and the 102 KB Gmail clipping limit.

**Output.** A ZIP with the HTML, the plain-text alternative, the image files, a
`manifest.json`, the inbox-test sheet, the copy of every channel that is not an
email, and a README telling the developer exactly what still needs hosting. Or,
with Braze configured, the same content uploaded: emails as templates, images
to the media library, app copy as one content block, and the campaign linked to
its Canvas and its reporting dashboard. Nothing is sent to customers from here;
the optional inbox test sends to the team's own test inboxes only. That path
has not been run against a real workspace yet: see `docs/INTEGRATIONS.md`.

**People.** Admins add accounts, set roles and passwords, and deactivate access
at `/admin` → People. There is no delete: campaign ownership, authorship,
comments and every approval reference these rows, so removing someone would
either fail on a foreign key or erase who signed what. Deactivating drops their
sessions immediately and leaves the record intact.

## Turning AI generation on

LLM traffic routes through the internal **Nexos** gateway, which speaks the
native Anthropic Messages API:

```bash
npm run ai:probe             # confirm the gateway forwards what the driver needs
npm run ai:probe -- --list   # every model this key can see

AI_ENABLED=1 NEXOS_API_KEY=… AI_OUTPUT_MODE=tooluse npm run dev
```

Nexos is the default provider and **Claude Opus 5** the default model, so a key
is the whole of the setup. `AI_MODEL` overrides the model and takes either
column the probe prints: the console **display name** with its suffix
(`"Claude Opus 5 (Trusted)"`) or the `nexos_model_id` behind it
(`6ffa93a5-…`) — the gateway resolves both, and the id is the half that
survives a console relabel. A direct key works too
(`AI_PROVIDER=anthropic ANTHROPIC_API_KEY=sk-…`), and reads `.env` /
`.env.local`. `AI_ENABLED=1` and a key remain two independent switches: with
either missing, the app runs with no AI surface at all. On the deployment
platform, which refuses values shorter than nine characters, every switch has a
long form — `AI_ENABLED=ai-enabled`, `AI_OUTPUT_MODE=tooluse-mode` — listed in
the runbook's configuration table.

**How the output is constrained, and why it is not what you would expect.**
Every Claude model on Nexos is Vertex-backed, and a Google Cloud organization
policy disallows the `structured_outputs` feature for partner models — so
`output_config.format` is accepted and *silently ignored*. The driver therefore
walks a ladder of ways to get a schema-valid package and keeps the first that
works: constrained output, then **one tool whose `input_schema` is the Zod
contract with `tool_choice` forced**, then the shape in the prompt with Zod
afterwards. On this gateway the tool rung is the one that runs, and it preserves
what mattered: the package is machine-checked against the same Zod schema the
database uses, with prompt caching (8,480 tokens read back on a real generation)
and adaptive thinking both intact. `AI_OUTPUT_MODE` names where the ladder
*starts*, so the driver does not spend a call rediscovering a dead rung after a
restart — the rungs below it stay available, so a pinned deployment still
degrades rather than failing.

**Run `npm run ai:probe` before trusting a new key.** It sends the real schema
rather than a toy one, reports which rung will carry traffic, and prints the
usage object verbatim so gateway-specific fields are facts. The result for the
current key is recorded in `docs/RUNBOOK.md`, under "The Nexos gateway".

**lock-and-verify** string-compares every human-locked field in the response and
rejects the *whole* generation if any differs — a regeneration can never
silently overwrite an edit, not even partially. Every attempt, successful or not,
writes an `ai_generations` row with tokens, latency and cost (from the gateway's
own `nexos_credits_cost`) and archives the request/response pair.

To prove the whole thing end to end against the real gateway:

```bash
AI_LIVE=1 AI_ENABLED=1 NEXOS_API_KEY=… npm run test:ai:live
```

Still open before a shared environment: the security sign-off for sending brief
content (unreleased features, prices, partner details) through the gateway. See
"The Nexos gateway" in `docs/RUNBOOK.md`.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | development server |
| `npm test` | guardrails, workflow guards, assembly, golden HTML snapshots, lock-and-verify, and a full lifecycle from Campaign details to Done through the real server actions, and the Braze and Confluence paths against fakes |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run db:generate` | create a migration from schema changes |
| `npm run db:migrate` | apply migrations |
| `npm run seed:admin` | idempotent bootstrap |
| `npm run seed:demo` | demo users and the four demo campaigns; skips any that exist |
| `npm run braze:probe` | check a real Braze workspace for what the upload relies on; read-only without flags. See `docs/INTEGRATIONS.md` |
| `npm run ai:probe` | ask the configured LLM endpoint what it actually supports, and which output rung the driver will use |
| `npm run test:ai:live` | opt-in: a real generation carried through every gate to a validated export. Costs money; needs a key |
| `npm run e2e` | the browser suite: one test per item of the retention team's "Improvements v3" list; see below |

## Running the e2e suite

```bash
npx playwright install chromium   # once per machine
npm run e2e
```

The suite drives the real app in headless Chromium, one test per item of
the team's "Improvements v3" list (items 1 to 19), named `v3 #N: …`, plus
later fixes named for what they check. It takes
about two minutes, most of it the seed and the first compile of each page.

Each run starts from nothing. `e2e/serve.mjs` deletes and recreates
`.e2e-data/`, runs `db:migrate`, `seed:admin` and `seed:demo` into it, and
starts `next dev` on port 3917 (set `E2E_PORT` to change it). Nothing leaves
the machine, and no key in `.env.local` is used. Every key is set to empty or
to a local stand-in: `e2e/mock-ai.mjs` answers as the AI gateway, images use
the placeholder card, and `e2e/fake-braze.mjs` answers as a made-up Braze
workspace inside the server process.

A failing test leaves a trace under `.e2e-results/`, and
`npx playwright show-report .e2e-report` opens the HTML report.

## Architecture

One Next.js app, one SQLite file on a persistent volume, one container. The
deployment platform provides app containers and volumes but no database
container, which is why it is SQLite rather than Postgres, and why the deploy
strategy must be **recreate, never rolling** — two writers on one file is the
corruption case.

```
src/
  app/                Next.js App Router pages, /admin, the export route
  components/         UI
  lib/schemas/        Zod contracts — shared by the API, the DB and the AI call
  server/
    db/               Drizzle schema, migrations, seeds
    workflow/         states, transition table, engine (the only status writer)
    guardrails/       grounding, urls, lint, lexicons, disclaimer
    templates/        blocks.ts (design system), layouts/email.hbs, assemble, validate
    assets/           storage adapter (local driver; S3 driver pending gate G2)
    braze/            the one way the app talks to Braze: templates, images, app copy block, Canvas link
    knowledge/        DEMO: the knowledge hub's store, the Confluence reader and the sync
    ai/               provider seam, Claude/Nexos driver + output ladder, lock-and-verify
    copy/             the single writer of content_versions
    actions/          server actions — every mutation passes role + guard checks
```
