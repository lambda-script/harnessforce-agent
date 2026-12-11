---
"@harnessforce/claude-code-plugin": minor
---

The diagram skill draws every diagram type in the Harnessforce theme, light and dark: the app's design tokens as mermaid theme variables, and CSS that finishes each type (rounded boxes, 1 px frames, no shadows; ER keys in a mono column; state start and end marks; sequence arrowheads and step numbers; Gantt stages colored by ids such as `ag1` and `wr2`, and planned bars apart from active ones). A diagram without a `theme` gets it; one that names a stock theme such as `neutral`, in its frontmatter or an `%%{init}%%` directive, keeps that theme, and a diagram's own theme variables keep what mermaid derives from them. `render.mjs --portable` writes the theme into the frontmatter without `var()`, so the block looks the same on mermaid.live and GitHub. The dark render swaps the theme's palette and, for diagrams delivered before, the earlier one.
