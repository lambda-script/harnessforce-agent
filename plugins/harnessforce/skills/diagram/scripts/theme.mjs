// The Harnessforce theme every diagram is drawn in, in one place: the palette, the fonts, mermaid's theme variables and
// the CSS that finishes each diagram type. render.mjs writes the variables into the diagram's frontmatter and the CSS
// into its themeCSS, so the delivered Mermaid looks the same on mermaid.live and GitHub as in the PNGs.
//
// Each color is a design token of the Harnessforce web app (its theme.generated.css: `:root` for light, `.dark` for
// dark), written out as hex, or a token mixed into the page the way the app's --hf-face mixes --brand into
// --background ("tint"). Hex, not hsl() or var(): mermaid.live and
// GitHub do not have the app's variables, and render.mjs makes the dark render by swapping hex values.

const LIGHT = {
	page: "#ffffff", // --background
	ink: "#0d1b2e", // --foreground
	inkMuted: "#50617a", // --muted-foreground
	tone: "#6b7c93", // --tone
	primary: "#2861e6", // --primary
	frame: "#d3dde9", // --input
	line: "#e5edf5", // --line
	panel: "#f8fafd", // --panel
	muted: "#eef2f7", // --muted
	axis: "#9aa9be", // --axis
	destructive: "#b91c1c", // --destructive
	good: "#48cd8c", // --status-good
	warning: "#f7b828", // --status-warning
	serious: "#ea805b", // --status-serious
	critical: "#d03736", // --status-critical
	chart1: "#3987e5", // --chart-1
	chart2: "#d85218", // --chart-2
	chart3: "#199e70", // --chart-3
	chart4: "#c98500", // --chart-4
	chart5: "#e87ba4", // --chart-5
	chart6: "#008300", // --chart-6
	chart7: "#4a3aa7", // --chart-7
	chart8: "#e26a6e", // --chart-8
	primaryTint: "#f2f6fe", // --primary 6% into --background
	primaryFrame: "#b4c8f6", // --primary 35% into --background
	goodTint: "#e5f8ef", // --status-good 14%
	warningTint: "#fef4dd", // --status-warning 16%
	seriousTint: "#fcede8", // --status-serious 14%
	criticalTint: "#faebeb", // --status-critical 10%
	stripe: "#f8f8f9", // --foreground 3%: every other gantt row
	waitingBar: "#b6bbc0", // --foreground 30%: a gantt stage where the work waits
	mergeBar: "#d9aa4d", // --chart-4 70%: a gantt stage waiting to merge
};

const DARK = {
	page: "#0e141d", // --background
	ink: "#eef1f7", // --foreground
	inkMuted: "#a3b0c3", // --muted-foreground
	tone: "#a3b0c3", // --tone (var(--muted-foreground))
	primary: "#6e9bf0", // --primary
	frame: "#3b4049", // --input (--foreground at 0.2 over --background)
	line: "#2d333c", // --line (var(--border): --foreground at 0.14)
	panel: "#111821", // --panel
	muted: "#242c38", // --muted
	axis: "#5e6a7a", // --axis
	destructive: "#f47b7b", // --destructive
	good: "#48cd8c",
	warning: "#f7b828",
	serious: "#ea805b",
	critical: "#d03736",
	chart1: "#2a78d6",
	chart2: "#d85218",
	chart3: "#199e70",
	chart4: "#c98500",
	chart5: "#d55181",
	chart6: "#008300",
	chart7: "#9085e9",
	chart8: "#e26a6e",
	primaryTint: "#1a2436", // --primary 12%
	primaryFrame: "#39517c", // --primary 45%
	goodTint: "#17322f", // 16%
	warningTint: "#332e1f", // 16%
	seriousTint: "#312527", // 16%
	criticalTint: "#311a22", // 18%
	stripe: "#151b24",
	waitingBar: "#51565e",
	mergeBar: "#916309",
};

export const PALETTE = { light: LIGHT, dark: DARK };

// The dark render swaps each light color of the palette in the diagram's text for its dark one. The page color stays:
// a #ffffff in a diagram is meant white in both themes (white text on a bar, a logo's tile).
const SWAPPED = Object.keys(LIGHT).filter(
	(role) => role !== "page" && LIGHT[role] !== DARK[role],
);
if (new Set(SWAPPED.map((role) => LIGHT[role])).size !== SWAPPED.length)
	throw new Error("two palette roles share a light color");
// The palette the skill drew in before this theme. A delivered diagram carries its Mermaid, so one written in these
// colors can be rendered again (render.mjs --source); its dark render still swaps them. New diagrams use the theme's.
const EARLIER_DARK_COLORS = {
	"#f5f8ff": "#16213a",
	"#93b4f5": "#3b5ea8",
	"#fff7ed": "#2a1f12",
	"#f59e0b": "#b45309",
	"#f0fdf4": "#12261a",
	"#86efac": "#2f855a",
	"#fef2f2": "#2a1416",
	"#f87171": "#b91c1c",
	"#f8fafc": "#1e293b",
	"#cbd5e1": "#475569",
	"#2563eb": "#60a5fa",
	"#64748b": "#94a3b8",
	"#94a3b8": "#64748b",
	"#dc2626": "#f87171",
	"#d97706": "#fbbf24",
	"#1e293b": "#e2e8f0",
};
const THEME_DARK_COLORS = Object.fromEntries(
	SWAPPED.map((role) => [LIGHT[role], DARK[role]]),
);
if (Object.keys(THEME_DARK_COLORS).some((hex) => hex in EARLIER_DARK_COLORS))
	throw new Error("a palette color is also a color of the earlier palette");
// Each color is swapped once, in one pass: a swapped color is not looked up again.
export const DARK_COLORS = { ...EARLIER_DARK_COLORS, ...THEME_DARK_COLORS };

// The app's fonts first. Arimo, Arial and Liberation Sans (what Chromium on Linux draws for Arial) have the same widths;
// a renderer without IBM Plex measures the labels in one of them, which Windows, macOS and most Linux desktops draw, and
// a viewer with IBM Plex draws its slightly wider letters past the label's box instead of cutting them off
// (SVG_TEXT_CSS in render.mjs). No font is embedded, so the SVG carries no font license.
export const FONT_FAMILY =
	'"IBM Plex Sans JP", Arimo, Arial, "Liberation Sans", sans-serif';
const SANS = FONT_FAMILY.replace(/"/g, "'");
const MONO = "'IBM Plex Mono', 'Liberation Mono', monospace";
// --radius: 0.375rem.
const RADIUS = 6;

// mermaid's base theme derives each of these variables from the ones listed when a diagram leaves it unset (its
// theme-base.js, mermaid 12.3; only the variables the theme writes are listed).
const DERIVED_FROM = {
	activationBkgColor: ["secondaryColor"],
	activationBorderColor: ["secondaryColor"],
	activeTaskBkgColor: ["primaryColor"],
	activeTaskBorderColor: ["primaryColor"],
	actorBkg: ["mainBkg"],
	actorBorder: ["primaryBorderColor"],
	actorLineColor: ["actorBorder"],
	actorTextColor: ["primaryTextColor"],
	clusterBkg: ["tertiaryColor"],
	clusterBorder: ["tertiaryBorderColor"],
	compositeBackground: ["background", "tertiaryColor"],
	compositeTitleBackground: ["mainBkg"],
	edgeLabelBackground: ["secondaryColor"],
	labelBackgroundColor: ["stateBkg"],
	labelBoxBkgColor: ["actorBkg"],
	labelBoxBorderColor: ["actorBorder"],
	labelTextColor: ["actorTextColor"],
	lineColor: ["background"],
	loopTextColor: ["actorTextColor"],
	mainBkg: ["primaryColor"],
	nodeBorder: ["primaryBorderColor"],
	nodeTextColor: ["primaryTextColor"],
	noteBorderColor: ["noteBkgColor"],
	primaryBorderColor: ["primaryColor"],
	secondaryBorderColor: ["secondaryColor"],
	secondaryColor: ["primaryColor"],
	secondaryTextColor: ["secondaryColor"],
	sectionBkgColor: ["secondaryColor", "tertiaryColor"],
	sectionBkgColor2: ["primaryColor"],
	sequenceNumberColor: ["lineColor"],
	signalColor: ["textColor"],
	signalTextColor: ["textColor"],
	stateBkg: ["mainBkg"],
	stateLabelColor: ["primaryTextColor", "stateBkg"],
	taskBkgColor: ["primaryColor"],
	taskBorderColor: ["primaryBorderColor"],
	taskTextColor: ["primaryTextColor", "textColor"],
	taskTextDarkColor: ["textColor"],
	taskTextLightColor: ["textColor"],
	taskTextOutsideColor: ["textColor"],
	tertiaryBorderColor: ["tertiaryColor"],
	tertiaryColor: ["primaryColor"],
	tertiaryTextColor: ["tertiaryColor"],
	textColor: ["primaryTextColor"],
	titleColor: ["tertiaryTextColor"],
	transitionColor: ["lineColor"],
	transitionLabelColor: ["textColor"],
};

const derivedFromAny = (key, own) =>
	(DERIVED_FROM[key] ?? []).some(
		(from) => own.has(from) || derivedFromAny(from, own),
	);

// mermaid's `base` theme takes every color from these variables; the stock themes (neutral, dark) override some. A
// variable the diagram sets is left out, and so is every variable mermaid derives from one it sets: a diagram's own
// primaryColor then tints its nodes, actors and bars as it would without the theme.
export function themeVariables(mode, own = new Set()) {
	return Object.fromEntries(
		Object.entries(paletteVariables(mode)).filter(
			([key]) => !own.has(key) && !derivedFromAny(key, own),
		),
	);
}

function paletteVariables(mode) {
	const p = PALETTE[mode];
	return {
		darkMode: mode === "dark",
		background: p.page,
		primaryColor: p.panel,
		primaryBorderColor: p.frame,
		primaryTextColor: p.ink,
		secondaryColor: p.muted,
		secondaryBorderColor: p.frame,
		secondaryTextColor: p.ink,
		tertiaryColor: p.panel,
		tertiaryBorderColor: p.frame,
		tertiaryTextColor: p.ink,
		lineColor: p.tone,
		textColor: p.ink,
		titleColor: p.ink,
		mainBkg: p.panel,
		nodeBorder: p.frame,
		nodeTextColor: p.ink,
		clusterBkg: p.panel,
		clusterBorder: p.frame,
		edgeLabelBackground: p.page,
		actorBkg: p.panel,
		actorBorder: p.frame,
		actorTextColor: p.ink,
		actorLineColor: p.frame,
		signalColor: p.tone,
		signalTextColor: p.ink,
		labelBoxBkgColor: p.panel,
		labelBoxBorderColor: p.frame,
		labelTextColor: p.ink,
		loopTextColor: p.inkMuted,
		noteBkgColor: p.warningTint,
		noteBorderColor: p.warning,
		noteTextColor: p.ink,
		activationBkgColor: p.muted,
		activationBorderColor: p.frame,
		sequenceNumberColor: "#ffffff",
		transitionColor: p.tone,
		transitionLabelColor: p.inkMuted,
		stateLabelColor: p.ink,
		stateBkg: p.panel,
		labelBackgroundColor: p.page,
		compositeBackground: p.page,
		compositeTitleBackground: p.panel,
		specialStateColor: p.ink,
		attributeBackgroundColorOdd: p.page,
		attributeBackgroundColorEven: p.panel,
		sectionBkgColor: p.page,
		altSectionBkgColor: p.stripe,
		sectionBkgColor2: p.page,
		gridColor: p.line,
		todayLineColor: p.primary,
		// A bar without done, active or crit is planned work: tinted, apart from the solid bar of active work.
		taskBkgColor: p.primaryTint,
		taskBorderColor: p.primaryFrame,
		taskTextColor: p.ink,
		taskTextLightColor: "#ffffff",
		taskTextDarkColor: p.ink,
		taskTextOutsideColor: p.inkMuted,
		activeTaskBkgColor: p.chart1,
		activeTaskBorderColor: p.chart1,
		doneTaskBkgColor: p.waitingBar,
		doneTaskBorderColor: p.waitingBar,
		critBkgColor: p.critical,
		critBorderColor: p.critical,
		excludeBkgColor: p.muted,
	};
}

// The gantt stages, colored by the prefix of the task's id (gantt.md). Each color is a token; a stage whose bar is dark
// enough has its length written in white.
const STAGES = [
	["ag", (p) => `fill: ${p.chart1}; stroke: none;`, "white"], // at work: an agent session or a person on it
	["wr", (p) => `fill: ${p.waitingBar}; stroke: none;`], // waiting for review
	["ir", (p) => `fill: ${p.chart7}; stroke: none;`, "white"], // in review
	["ci", (p) => `fill: ${p.chart2}; stroke: none;`, "white"], // CI running or failing
	["wm", (p) => `fill: ${p.mergeBar}; stroke: none;`], // approved, waiting to merge
	[
		"la", // likely arrival, a forecast
		(p) =>
			`fill: ${p.primaryTint}; stroke: ${p.primary}; stroke-width: 1.25px; stroke-dasharray: 4 3;`,
	],
	["mg", (p) => `fill: ${p.good};`, "white"], // merged
	["rl", (p) => `fill: ${p.primary};`, "white"], // released
	["rv", (p) => `fill: ${p.critical};`, "white"], // reverted
	["fx", (p) => `fill: ${p.serious};`, "white"], // fixed again by a later change
];

// A stage id is the stage's prefix and a number, with a letter for a later part of the same stage: `ag1`, `wr2`, `ag2b`.
// Only such ids are colored, so a whole-item chart's `fix-ci`, `agent` or `i12` keeps mermaid's colors and names.
const STAGE_ID = new RegExp(
	`^(${STAGES.map(([prefix]) => prefix).join("|")})\\d+[a-z]?$`,
);

// The stage ids of a gantt chart's tasks: each comma-separated part after a task's colon that has the stage form.
export function ganttStageIds(text) {
	const body = text.replace(/^---\n[\s\S]*?\n---\n?/, "");
	const parts = body
		.split("\n")
		.filter((line) => !line.trim().startsWith("%%"))
		.flatMap((line) =>
			line
				.split(":")
				.slice(1)
				.join(":")
				.split(",")
				.map((part) => part.trim()),
		);
	return [...new Set(parts.filter((part) => STAGE_ID.test(part)))];
}

// mermaid gives a task's bar the id `<svg id>-<task id>` and its name `<svg id>-<task id>-text`.
function ganttStageCss(p, stageIds) {
	const rules = [];
	for (const [prefix, rule, text] of STAGES) {
		const ids = stageIds.filter((id) => id.match(STAGE_ID)[1] === prefix);
		if (ids.length === 0) continue;
		rules.push(
			`${ids.map((id) => `rect[id$='-${id}']`).join(", ")} { ${rule(p)} }`,
		);
		if (text === "white")
			rules.push(
				`${ids.map((id) => `text[id$='-${id}-text']`).join(", ")} { fill: #ffffff; }`,
			);
	}
	// A stage's name that does not fit its bar would be drawn beside it, over the next stage: the legend under the chart
	// says what each color is, and the section names the item.
	if (stageIds.length > 0)
		rules.push(
			`${stageIds
				.flatMap((id) => [
					`text[id$='-${id}-text'].taskTextOutsideRight`,
					`text[id$='-${id}-text'].taskTextOutsideLeft`,
				])
				.join(", ")} { display: none; }`,
		);
	return rules;
}

// The finish of each type, as CSS mermaid accepts from a diagram: no var(), which only the app defines, and no ">",
// "<" or "url(data:", for which mermaid empties a diagram's whole themeCSS. Text that stands on the page (titles,
// messages, section names) takes its color from the theme variables, which render.mjs --portable turns gray for
// GitHub's dark page; a rule here gives such text the tone only, which reads on both.
// mermaid's default look (neo) casts a gray shadow under every box, which reads as a glow on the dark page. The app's
// boxes are flat, with a 1 px frame.
const FLAT = [
	"[data-look].node rect, [data-look].cluster rect, [data-look].node polygon, [data-look].node .outer-path, [data-look].node circle { filter: none; }",
	// Mermaid's own selectors for these weigh as much as the ones below, which win by coming later.
	"rect.actor.outer-path[data-look], rect.note[data-look], g rect.rect, .labelBox, [filter] { filter: none; }",
];

const TYPE_CSS = {
	flowchart: () => [
		".flowchartTitleText { font-size: 20px; font-weight: 600; }",
		`.cluster rect, .node rect { rx: ${RADIUS}px; ry: ${RADIUS}px; }`,
	],
	sequence: (p) => [
		// The title is the only text mermaid gives no class in a sequence diagram.
		"text:not([class]) { font-size: 20px; font-weight: 600; }",
		`rect.actor, rect.note { rx: ${RADIUS}px; ry: ${RADIUS}px; stroke-width: 1px; }`,
		`.labelBox { fill: ${p.muted}; stroke: ${p.frame}; }`,
		`.loopLine, .actor-line { stroke: ${p.frame}; stroke-width: 1px; }`,
		// The open head of a send (-)) has no color of its own and came out black.
		`[id$='-arrowhead'] path, [id$='-filled-head'] path { fill: ${p.tone}; stroke: ${p.tone}; }`,
		`[id$='-sequencenumber'] { fill: ${p.primary}; }`,
		`.sequenceNumber { font: 600 11px ${MONO}; }`,
		// An alt or loop condition stands at the middle of its frame, on the lifeline of the middle participant when
		// the frame spans three: a halo in the page color cuts the line behind it.
		`text.loopText, .loopText tspan { paint-order: stroke; stroke: ${p.page}; stroke-width: 6px; stroke-linejoin: round; }`,
	],
	state: (p) => [
		".statediagramTitleText { font-size: 20px; font-weight: 600; }",
		`.node circle.state-start { fill: ${p.primary}; stroke: ${p.primary}; }`,
		// The end state is two circles drawn as paths: a ring and a dot, in the ink like a bullseye.
		// mermaid names it <parent>_end; a state the diagram names `trial_end` is a statediagram-state.
		`.node:not(.statediagram-state)[id*='_end-'] .outer-path path { stroke: ${p.ink}; }`,
		`.node:not(.statediagram-state)[id*='_end-'] .outer-path g path { fill: ${p.ink}; stroke: ${p.ink}; }`,
		`.node rect { rx: ${RADIUS}px; ry: ${RADIUS}px; }`,
	],
	er: (p) => [
		".erDiagramTitleText { font-size: 20px; font-weight: 600; }",
		".label.name .nodeLabel { font-weight: 600; }",
		`.label.attribute-type .nodeLabel { font-family: ${MONO}; color: ${p.inkMuted}; }`,
		`.label.attribute-keys .nodeLabel { font-family: ${MONO}; font-weight: 600; color: ${p.primary}; }`,
		`.label.attribute-comment .nodeLabel { color: ${p.inkMuted}; }`,
		// mermaid darkens the odd rows from the node color itself (near black on the dark page) and paints the even rows
		// in the entity's fill: the odd rows take the page, so the rows alternate between the page and the entity's tint.
		`.row-rect-odd path:first-child { fill: ${p.page}; }`,
		`.relationshipLine { stroke: ${p.tone}; stroke-width: 1.25px; }`,
		`.marker.er { stroke: ${p.tone}; }`,
	],
	gantt: (p, { stageIds }) => [
		".titleText { font-size: 16px; font-weight: 600; }",
		`.grid .tick line { stroke: ${p.line}; }`,
		`.grid .tick text { fill: ${p.tone}; font: 400 11px ${SANS}; }`,
		".grid path { display: none; }",
		".section { stroke: none; }",
		`.section0, .section2 { fill: ${p.page}; }`,
		`.section1, .section3 { fill: ${p.stripe}; }`,
		"rect.task { stroke-width: 1px; rx: 5px; ry: 5px; }",
		`text.taskText { font: 500 11px ${MONO}; text-anchor: middle; }`,
		// mermaid writes a name inside a bar in one ink, an active one with !important; active and crit bars are dark, so
		// their names are white.
		"text.taskText[class*=' activeText'], text.taskText[class*=' activeCritText'], text.taskText[class*=' critText'] { fill: #ffffff !important; }",
		`rect.milestone { fill: ${p.primary}; rx: 2px; ry: 2px; stroke: ${p.page}; stroke-width: 2px; }`,
		`rect.milestone[class*='done'] { fill: ${p.waitingBar}; }`,
		`rect.milestone[class*='crit'] { fill: ${p.critical}; }`,
		...ganttStageCss(p, stageIds),
		`line.today { stroke: ${p.primary}; stroke-width: 1.5px; }`,
	],
};

// The CSS render.mjs puts before the diagram's own themeCSS, whose rules win over these when they weigh as much.
// stageIds are a gantt chart's (ganttStageIds).
export function themeCss(
	type,
	mode,
	{ stageIds = /** @type {string[]} */ ([]) } = {},
) {
	const rules = TYPE_CSS[type]?.(PALETTE[mode], { stageIds });
	return rules ? [...FLAT, ...rules].join("\n") : "";
}
