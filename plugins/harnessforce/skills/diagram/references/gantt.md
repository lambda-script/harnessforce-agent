# Gantt charts

Work over time: what was built when, what is in progress, what is planned. Draw it as `gantt` from issue and PR history.

## Contents

- Sources and what to take from them
- Where a bar ends
- Shape of the chart
- Stages and their colors
- Template
- Limits

## Sources and what to take from them

```sh
gh pr list --state all --limit 500 --json number,title,createdAt,mergedAt,closedAt,headRefName,labels,closingIssuesReferences
gh issue list --state all --limit 500 --json number,title,createdAt,closedAt,labels,milestone
gh api repos/<owner>/<repo>/milestones?state=all
gh api repos/<owner>/<repo>/issues/<n>/timeline --paginate   # closed, reopened, cross-referenced, comments
```

| Source | Take |
| --- | --- |
| PRs | a task per PR or per branch topic: start = `createdAt`, end = `mergedAt` (or `closedAt` when not merged) |
| Issues | a task per issue when the chart is about features or bugs: start = `createdAt`, end = see below; open issues are `active` |
| Milestones, release tags | `milestone` tasks on their due date or tag date |
| Dated plan documents | planned tasks after today |
| Labels (`area:*`), branch prefixes (`feature/`, `bugfix/`) | sections |

GitHub Projects fields (iterations, dates) need a token with the `read:project` scope.

A repository with hundreds of PRs does not fit one chart. Pick one question and the label or period that answers it, for example the issues labeled `release-blocker`, or one milestone.

## Where a bar ends

An issue's `closedAt` is when someone closed it, not when the work landed. When the chart answers "when was it fixed", end the bar at the merge of the last PR that fixed it:

- `closedByPullRequestsReferences` names the fixing PRs, including PRs in other repositories. `gh issue view --json` drops the repository, so ask GraphQL for `repository { nameWithOwner }` and mark those tasks (`other-repo#7`).
- An issue closed by hand has no fixing PR in that field. Read its closing comment, which usually names the PRs, and use their `mergedAt`.
- A reopened issue (a `reopened` event in the timeline) gets a second task from the reopening to the next fix, styled `crit` so it stands out.
- An issue whose fix had merged before it was reported (a test run on an old build) is a `milestone` at the report, named for the PR that already fixed it.

Keep the issue's close as a `milestone` when the gap matters, for example a batch closed by hand a day after the fixes.

## Shape of the chart

- `dateFormat YYYY-MM-DD`, an `axisFormat` that fits the span (`%m/%d` for weeks, `%Y-%m` for months), `todayMarker` on for open work. For a span of hours, `dateFormat YYYY-MM-DD HH:mm`, `axisFormat %m/%d %H:%M` and `tickInterval 6hour`.
- Sections by area or by milestone; at most about 30 tasks per chart. Merge PRs that share a branch topic into one task, or chart issues instead of PRs.
- `done` for merged or closed work, `active` for open work, `milestone` for releases and one-off events. Keep `crit` for the exception (a release blocker among other work, a reopened issue): when every task is `crit` it says nothing.
- Task names are short titles with the issue or PR number and, for issues, the fixing PR (`#12 Short title · fix #15`). A `:` in a name ends the name; use `·` or `,` instead.
- Put the source instants above each task as a `%%` comment, so a reviewer can check the bar without converting time zones.
- Name the time zone in the title.

`gantt` takes no layout engine, logos or `classDef`. `render.mjs` colors it from the Harnessforce theme (mermaid-layout.md, Style): `done` bars gray, `active` bars blue, `crit` bars red, planned bars (no tag) in a pale blue with a blue frame, milestones blue in a frame of the page color, and its CSS lightens the grid to `--line`, sets the axis in 11 px `--tone`, rounds the bars, stripes every other section, and colors the stages below.

## Stages and their colors

When the question is where each item's time went (at work, waiting for review, in CI), draw stages instead of one bar per item: one section per issue or PR, named `#41 Short title`, and one bar per stage, back to back. A stage's id is its prefix and a number, with a letter for a later part of the same stage (`ag1`, `wr2`, `ag2b`). `render.mjs` reads those ids from the chart and colors each bar from its prefix; mermaid gives each bar the element id `<diagram>-<task id>`, which its CSS matches (`rect[id$='-wr2']`). The tags `done`, `active` and `crit` are not needed and would read as a second meaning.

| Prefix | Stage | Color | Token |
| --- | --- | --- | --- |
| `ag` | at work: an agent session or a person on it | blue | `--chart-1` |
| `wr` | waiting for review | gray | `--foreground` at 30% |
| `ir` | in review | indigo | `--chart-7` |
| `ci` | CI running, or failing and waiting for a fix | orange | `--chart-2` |
| `wm` | approved, waiting to merge | amber | `--chart-4` at 70% |
| `la` | likely arrival, a forecast after today | primary tint, dashed primary frame | `--primary` |
| `mg` | merged (milestone) | green | `--status-good` |
| `rv` | reverted (milestone) | red | `--status-critical` |
| `fx` | fixed again by a later change (milestone) | coral | `--status-serious` |
| `rl` | released (milestone) | blue | `--primary` |

- Number the ids after the prefix (`ag1`, `wr1`, `ag2b`); an id must be unique in the chart. Only ids of that form are stages: `fix-ci`, `agent` and `i12` keep mermaid's colors and names.
- Name each stage bar with its length (`20h 10m`, `1d 3h`): the section names the item, and the color names the stage.
- A stage's name that does not fit inside its bar is not drawn: mermaid would put it beside the bar, over the next stage, so the theme hides the names outside the bars of stage ids (`text[id$='-wr2-text'].taskTextOutsideRight`, …). Stage milestones carry no visible name either; name them for the reader of the source (`Merged 57`, `v1.4.0`). A chart of whole items keeps its names beside short bars, as long as no id has the stage form: write `i12`, not `ci12`.
- `displayMode: compact` puts an item's stages on one row. Keep a milestone at least one bar height clear of the bars around it, or it takes a row of its own: a revert drawn at the moment the next stage starts did.
- Explain the colors in a table under the chart, one row per prefix the chart uses (mermaid-layout.md rule 52).

## Template

```mermaid
---
title: "Project issues, from report to merge (UTC+9)"
config:
  gantt:
    displayMode: compact
    useWidth: 1100
    barHeight: 20
    barGap: 14
    topPadding: 56
    leftPadding: 250
    rightPadding: 24
    gridLineStartPadding: 36
    fontSize: 11
    sectionFontSize: 12
    numberSectionStyles: 2
    topAxis: true
---
gantt
  dateFormat YYYY-MM-DD HH:mm
  axisFormat %a %-d
  tickInterval 1day
  todayMarker off

  section #12 Short title
  %% #12 opened 2026-01-05T00:30:00Z; #15 opened 2026-01-05T05:00:00Z, merged 2026-01-06T08:10:00Z
  4h 30m       :ag1, 2026-01-05 09:30, 2026-01-05 14:00
  20h 10m      :wr1, 2026-01-05 14:00, 2026-01-06 10:10
  2h           :ir1, 2026-01-06 10:10, 2026-01-06 12:10
  5h           :wm1, 2026-01-06 12:10, 2026-01-06 17:10
  Merged 15    :milestone, mg1, 2026-01-06 17:10, 0m

  section #13 Another title
  %% #13 opened 2026-01-06T00:00:00Z; #16 open
  8h           :ag2, 2026-01-06 09:00, 2026-01-06 17:00
  1d 2h        :wr2, 2026-01-06 17:00, 2026-01-07 19:00
  likely 2d    :la2, 2026-01-07 19:00, 2026-01-09 19:00

  section Release
  v1.4.0       :milestone, rl3, 2026-01-08 15:00, 0m
```

## Limits

- A task is one continuous bar: a PR that waited two weeks for review looks like two weeks of work, and an issue bar includes the time before anyone started on it. Say so under the chart when it matters.
- `themeVariables.gridColor` does not reach the grid lines (d3 sets their stroke itself); the default black lines ran through the labels drawn outside the bars. The theme's CSS sets them to `--line`. A diagram's own frontmatter `themeCSS` comes after the theme's, so its rule wins over one of the theme's that weighs as much: to recolor a stage, use the same form (`rect[id$='-ag1']`), since a class rule (`.task0`) weighs less.
- A `:vert` task draws a vertical line across every section, for one moment that frames the chart (the last blocker closed). Its label sits under the axis; two or three `vert` lines a few hours apart printed their labels over each other. Use one, and keep the other moments as milestones.
- Excluded days (`excludes weekends`) lengthen tasks instead of cutting them.
- Dates come in UTC from GitHub. `dateFormat` carries no offset, so write the wall-clock time of the team's zone (convert before taking the date part) and keep the UTC instant in the comment. `render.mjs` renders in UTC, so a daylight-saving change on the rendering machine cannot move a bar.
