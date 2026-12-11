import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, it } from "vitest";
import {
	alignImageNodes,
	countCrossings,
	crossingReport,
	diagramThemeCss,
	groupEdgeLabelCss,
	groupLayoutCss,
	inlineIcons,
	liftTitleLogos,
	portableMarkdown,
	sourcesOfMarkdown,
	titleLogoCss,
	toDark,
	withTheme,
} from "../skills/diagram/scripts/render.mjs";
import {
	FONT_FAMILY,
	ganttStageIds,
	PALETTE,
	themeCss,
	themeVariables,
} from "../skills/diagram/scripts/theme.mjs";

const RENDER = fileURLToPath(
	new URL("../skills/diagram/scripts/render.mjs", import.meta.url),
);
const work = mkdtempSync(join(tmpdir(), "render-test-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
// render.mjs writes its check renders into ${XDG_CACHE_HOME}/harnessforce-diagram; the spawned scripts inherit this.
process.env.XDG_CACHE_HOME = join(work, "cache");

function iconsDir() {
	const dir = mkdtempSync(join(work, "icons-"));
	writeFileSync(join(dir, "neon.svg"), "<svg/>");
	writeFileSync(join(dir, "logo.png"), Buffer.from([0x89, 0x50]));
	return dir;
}

function decodeTile(text: string, quote = '"') {
	const match = text.match(
		new RegExp(
			`img: ${quote}data:image/svg\\+xml;base64,([^${quote}]+)${quote}`,
		),
	);
	assert.ok(match, text);
	return Buffer.from(match[1] ?? "", "base64").toString("utf8");
}

it("inlineIcons replaces quoted icon:<spec> with a tile holding the file named before : or =", () => {
	const source = "a@{ img: \"icon:neon\" }\nb@{ img: 'icon:logo:lucide/box' }";
	const { text, missing } = inlineIcons(source, [
		mkdtempSync(join(work, "empty-")),
		iconsDir(),
	]);
	assert.deepEqual(missing, []);
	assert.match(
		decodeTile(text),
		/<svg x="8" y="13" width="44" height="34" preserveAspectRatio="xMidYMid meet"\/>/,
	);
	assert.match(
		decodeTile(text.split("\n")[1], "'"),
		/href="data:image\/png;base64,iVA="/,
	);
});

it("inlineIcons reports a bare spec whose cached logo was fetched under a fuller spec", () => {
	const dir = mkdtempSync(join(work, "fetched-as-"));
	writeFileSync(join(dir, "list.svg"), "<svg/>");
	writeFileSync(join(dir, "neon.svg"), "<svg/>");
	writeFileSync(join(dir, "old.svg"), "<svg/>");
	writeFileSync(
		join(dir, "manifest.json"),
		JSON.stringify({
			list: {
				spec: "list:lucide/list-checks",
				source: "lucide",
				url: "u",
				file: "list.svg",
			},
			neon: { spec: "neon", source: "svgl", url: "u", file: "neon.svg" },
			old: { source: "svgl", url: "u", file: "old.svg" },
		}),
	);
	const bare = inlineIcons(
		'a@{ img: "icon:list" }\nb@{ img: "icon:neon" }\nc@{ img: "icon:old" }',
		[dir],
	);
	// With an empty cache, `icon:list` would fetch a brand logo named list, or nothing.
	assert.deepEqual(bare.incomplete, [
		{ spec: "list", fetchedAs: "list:lucide/list-checks" },
	]);
	assert.deepEqual(
		inlineIcons('a@{ img: "icon:list:lucide/list-checks" }', [dir]).incomplete,
		[],
	);
});

it("inlineIcons treats a full spec as missing when its cached logo was fetched under another spec", () => {
	const dir = mkdtempSync(join(work, "other-spec-"));
	writeFileSync(join(dir, "workers.svg"), "<svg/>");
	writeFileSync(
		join(dir, "manifest.json"),
		JSON.stringify({
			workers: {
				spec: "workers:cloudflare-workers",
				source: "svgl",
				url: "u",
				file: "workers.svg",
			},
		}),
	);
	// The repository's own file must be read, not the logo another diagram left under the same name.
	const { missing } = inlineIcons(
		'a@{ img: "icon:workers=../vendor/workers.svg" }',
		[dir],
	);
	assert.deepEqual(missing, ["workers=../vendor/workers.svg"]);
	assert.deepEqual(
		inlineIcons('a@{ img: "icon:workers:cloudflare-workers" }', [dir]).missing,
		[],
	);
});

it("inlineIcons puts every logo on the same square tile, centered in the same box whatever its shape", () => {
	const dir = mkdtempSync(join(work, "shapes-"));
	writeFileSync(
		join(dir, "wide.svg"),
		'<?xml version="1.0"?>\n<svg width="256" height="116" viewBox="0 0 256 116"><path/></svg>',
	);
	writeFileSync(
		join(dir, "sized.svg"),
		'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><path/></svg>',
	);
	const tiles = ["wide", "sized"].map((name) =>
		decodeTile(inlineIcons(`a@{ img: "icon:${name}" }`, [dir]).text),
	);
	for (const tile of tiles) {
		assert.match(
			tile,
			/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="60" height="60" viewBox="0 0 60 60">/,
		);
		assert.match(tile, /<rect [^>]*rx="10" fill="#ffffff" stroke="#d3dde9"/);
		assert.match(
			tile,
			/<svg [^>]*x="8" y="13" width="44" height="34" preserveAspectRatio="xMidYMid meet"/,
		);
		assert.doesNotMatch(tile, /<\?xml/);
	}
	assert.match(tiles[0] ?? "", /viewBox="0 0 256 116"/);
	assert.doesNotMatch(tiles[0] ?? "", /width="256"/);
	// A logo with only width and height keeps its drawing area as its viewBox.
	assert.match(tiles[1] ?? "", /viewBox="0 0 64 32"/);
});

it("inlineIcons finds the logo's root tag past comments and through quoted attribute values", () => {
	const dir = mkdtempSync(join(work, "root-"));
	writeFileSync(
		join(dir, "odd.svg"),
		"<!-- made with an <svg> tool -->\n<svg data-x='a>b' width='64' height='32'><path/></svg>",
	);
	writeFileSync(join(dir, "closed.svg"), '<svg viewBox="0 0 10 10"/>');
	const odd = decodeTile(inlineIcons('a@{ img: "icon:odd" }', [dir]).text);
	assert.match(
		odd,
		/<svg data-x='a>b' x="8" y="13" width="44" height="34" preserveAspectRatio="xMidYMid meet" viewBox="0 0 64 32"><path\/><\/svg><\/svg>$/,
	);
	assert.doesNotMatch(odd, /made with/);
	const closed = decodeTile(
		inlineIcons('a@{ img: "icon:closed" }', [dir]).text,
	);
	assert.match(closed, /viewBox="0 0 10 10"\/><\/svg>$/);
});

it("inlineIcons drops a logo's title and the space between its tags, and rounds its numbers to two decimals", () => {
	const dir = mkdtempSync(join(work, "compact-"));
	writeFileSync(
		join(dir, "aws.svg"),
		'<svg viewBox="0 0 80 80">\n  <title>Icon/64/Arch</title>\n  <path d="M28.7169966,43.6876756 L31.71,40.7"/>\n</svg>',
	);
	const logo = decodeTile(inlineIcons('a@{ img: "icon:aws" }', [dir]).text);
	assert.match(
		logo,
		/viewBox="0 0 80 80"><path d="M28\.72,43\.69 L31\.71,40\.7"\/><\/svg><\/svg>$/,
	);
});

it("inlineIcons keeps a logo's transforms at their own precision", () => {
	const dir = mkdtempSync(join(work, "transform-"));
	writeFileSync(
		join(dir, "t.svg"),
		'<svg viewBox="0 0 80 80"><g transform="matrix(0.0416667 0 0 0.0416667 1.12345 0)"/></svg>',
	);
	const logo = decodeTile(inlineIcons('a@{ img: "icon:t" }', [dir]).text);
	assert.ok(
		logo.includes('transform="matrix(0.0416667 0 0 0.0416667 1.12345 0)"'),
		logo,
	);
});

it("inlineIcons crops the 2-unit margin of 24-unit line icons, so they look as large as brand marks", () => {
	const dir = mkdtempSync(join(work, "line-"));
	writeFileSync(
		join(dir, "cli.svg"),
		'<svg viewBox="0 0 24 24" fill="none" stroke="#3d4660"><path/></svg>',
	);
	writeFileSync(
		join(dir, "mark.svg"),
		'<svg viewBox="0 0 24 24"><path fill="#000"/></svg>',
	);
	assert.match(
		decodeTile(inlineIcons('a@{ img: "icon:cli" }', [dir]).text),
		/viewBox="2 2 20 20"/,
	);
	assert.match(
		decodeTile(inlineIcons('a@{ img: "icon:mark" }', [dir]).text),
		/viewBox="0 0 24 24"/,
	);
});

it("inlineIcons draws an AWS service icon (spec aws/<name>) without the white tile, and other provider icons on it", () => {
	const dir = mkdtempSync(join(work, "aws-"));
	writeFileSync(
		join(dir, "fargate.svg"),
		'<svg width="80px" height="80px" viewBox="0 0 80 80"><path/></svg>',
	);
	const { text } = inlineIcons('a@{ img: "icon:fargate:aws/fargate" }', [dir]);
	const tile = decodeTile(text);
	assert.doesNotMatch(tile, /<rect/);
	writeFileSync(join(dir, "run.svg"), '<svg viewBox="0 0 24 24"><path/></svg>');
	assert.match(
		decodeTile(inlineIcons('a@{ img: "icon:run:gcp/cloud-run" }', [dir]).text),
		/<rect/,
	);
	assert.match(
		tile,
		/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="60" height="60" viewBox="0 0 60 60">/,
	);
	assert.match(
		tile,
		/<svg x="0" y="0" width="60" height="60" preserveAspectRatio="xMidYMid meet" viewBox="0 0 80 80">/,
	);
});

it("inlineIcons reports every missing spec once and leaves its placeholder", () => {
	const source =
		'a@{ img: "icon:gone" }\nb@{ img: "icon:gone" }\nc@{ img: "icon:other=https://x.test/o.svg" }';
	const { text, missing } = inlineIcons(source, [iconsDir()]);
	assert.deepEqual(missing, ["gone", "other=https://x.test/o.svg"]);
	assert.equal(text, source);
});

it("inlineIcons does not touch the word icon: outside a quoted value", () => {
	const source = "%% icon:neon is fetched by fetch-icons.mjs";
	assert.equal(inlineIcons(source, [iconsDir()]).text, source);
});

it("toDark switches a stock frontmatter theme to dark and swaps each palette color", () => {
	const source = [
		"---",
		"config:",
		"  theme: neutral",
		"---",
		"flowchart LR",
		"  linkStyle 0 stroke:#2861E6",
		"  linkStyle 1 stroke:#6b7c93",
		"  linkStyle 2 stroke:#a3b0c3",
		"  style g fill:#123456",
	].join("\n");
	const dark = toDark(source);
	assert.match(dark, /^ {2}theme: dark$/m);
	assert.match(dark, /linkStyle 0 stroke:#6e9bf0/);
	assert.match(dark, /linkStyle 1 stroke:#a3b0c3/);
	// Already the dark tone: a color outside the light palette stays as it is.
	assert.match(dark, /linkStyle 2 stroke:#a3b0c3/);
	assert.match(dark, /fill:#123456/);
});

it("toDark still swaps the palette diagrams were drawn in before the theme, each color once", () => {
	const dark = toDark(
		"flowchart LR\n  linkStyle 0 stroke:#2563EB\n  linkStyle 1 stroke:#64748b\n  linkStyle 2 stroke:#94a3b8\n  classDef dead fill:#fef2f2,stroke:#f87171",
	);
	assert.match(dark, /linkStyle 0 stroke:#60a5fa/);
	// #64748b becomes #94a3b8, which is itself a light color; it must not be swapped again.
	assert.match(dark, /linkStyle 1 stroke:#94a3b8/);
	assert.match(dark, /linkStyle 2 stroke:#64748b/);
	assert.match(dark, /classDef dead fill:#2a1416,stroke:#b91c1c$/);
});

it("toDark keeps the base theme, whose dark variables render.mjs adds", () => {
	assert.match(
		toDark("---\nconfig:\n  theme: base\n---\nflowchart LR\n  a"),
		/^ {2}theme: base$/m,
	);
});

it("toDark swaps the red node fill and keeps its status stroke", () => {
	const dark = toDark(
		"flowchart TD\n  classDef dead fill:#faebeb,stroke:#d03736,stroke-width:1px",
	);
	assert.match(dark, /classDef dead fill:#311a22,stroke:#d03736,/);
});

it("toDark swaps the failure edge color and keeps the waiting one, which reads on both pages", () => {
	const dark = toDark(
		"flowchart LR\n  linkStyle 0 stroke:#b91c1c\n  linkStyle 1 stroke:#c98500",
	);
	assert.match(dark, /linkStyle 0 stroke:#f47b7b\n/);
	assert.match(dark, /linkStyle 1 stroke:#c98500$/);
});

it("diagramThemeCss returns the frontmatter themeCSS, which the config file passed to mermaid-cli would replace", () => {
	const css = diagramThemeCss(
		[
			"---",
			"config:",
			"  theme: neutral",
			'  themeCSS: ".grid .tick line { stroke: #cbd5e1; }"',
			"---",
			"gantt",
		].join("\n"),
	);
	assert.equal(css, ".grid .tick line { stroke: #cbd5e1; }");
	assert.equal(
		diagramThemeCss("---\nconfig:\n  themeCSS: '.a { b: c; }'\n---\ngantt"),
		".a { b: c; }",
	);
});

it("diagramThemeCss ignores a themeCSS outside the frontmatter and returns an empty string without one", () => {
	assert.equal(
		diagramThemeCss(
			'---\nconfig:\n  theme: neutral\n---\nflowchart LR\n  %% themeCSS: "x"',
		),
		"",
	);
	assert.equal(diagramThemeCss("flowchart LR\n  a --> b"), "");
});

it("groupEdgeLabelCss puts the label of an edge inside a filled group on that group's fill", () => {
	const css = groupEdgeLabelCss(
		[
			"flowchart LR",
			'  subgraph cf["Cloudflare"]',
			'    ingest@{ img: "icon:workers", label: "ingest" }',
			"    queues[Queues]",
			"    r2",
			"  end",
			"  agent -->|OTLP| ingest",
			"  ingest -->|enqueue| queues",
			"  ingest -->|store| r2",
			'  r2 ---|"◀ read"| queues',
			"  ingest -->|again| queues",
			"  style cf fill:#2a1f12,stroke:#b45309",
		].join("\n"),
	);
	for (const id of [
		"L_ingest_queues_0",
		"L_ingest_r2_0",
		"L_r2_queues_0",
		"L_ingest_queues_2",
	]) {
		for (const part of [".labelBkg", ".edgeLabel", ".edgeLabel p"]) {
			assert.ok(
				css.includes(
					`[data-id="${id}"] ${part} { background-color: #2a1f12; }`,
				),
				`${id} ${part}\n${css}`,
			);
		}
	}
	assert.ok(!css.includes("L_agent_ingest"), css);
});

it("groupEdgeLabelCss keeps nesting through a subgraph without an id", () => {
	const css = groupEdgeLabelCss(
		[
			"flowchart LR",
			"  subgraph cf[Cloudflare]",
			'    subgraph "Workers"',
			"      a[A]",
			"    end",
			"    b[B]",
			"  end",
			"  a -->|x| b",
			"  style cf fill:#fff7ed",
		].join("\n"),
	);
	assert.ok(
		css.includes(
			'[data-id="L_a_b_0"] .labelBkg { background-color: #fff7ed; }',
		),
		css,
	);
});

it("groupEdgeLabelCss takes the innermost filled group holding both ends, past an unfilled one", () => {
	const css = groupEdgeLabelCss(
		[
			"flowchart LR",
			"  subgraph aws[AWS]",
			'    subgraph edge[" "]',
			"      cf[CloudFront]",
			"      s3[S3]",
			"    end",
			"    subgraph vpc[VPC]",
			"      app[App]",
			"    end",
			"  end",
			"  subgraph other[Other]",
			"    x[X]",
			"  end",
			"  cf -->|/*| s3",
			"  cf -->|/api| app",
			"  app -->|out| x",
			"  style aws fill:#f8fafc",
			"  style edge fill:none,stroke:none",
			"  style vpc fill:#f0fdf4",
		].join("\n"),
	);
	assert.ok(
		css.includes(
			'[data-id="L_cf_s3_0"] .labelBkg { background-color: #f8fafc; }',
		),
		css,
	);
	assert.ok(
		css.includes(
			'[data-id="L_cf_app_0"] .labelBkg { background-color: #f8fafc; }',
		),
		css,
	);
	assert.ok(!css.includes("L_app_x"), css);
});

it("alignImageNodes gives every image node's label the wrapping width, so tiles in one column line up", () => {
	const source = [
		"---",
		"config:",
		"  flowchart:",
		"    wrappingWidth: 180",
		"---",
		"flowchart LR",
		'  a@{ img: "icon:neon", label: "<b>Neon</b>", pos: "b" }',
		"  b@{ label: 'X', img: 'icon:x' }",
		'  c@{ shape: rect, label: "plain" } --> e@{ img: "icon:neon", label: "E" }',
		"  d[text]",
	].join("\n");
	const lines = alignImageNodes(source).split("\n");
	assert.equal(
		lines[6],
		`  a@{ img: "icon:neon", label: "<span style='display:inline-block;min-width:180px'><b>Neon</b></span>", pos: "b" }`,
	);
	assert.equal(
		lines[7],
		`  b@{ label: '<span style="display:inline-block;min-width:180px">X</span>', img: 'icon:x' }`,
	);
	assert.equal(
		lines[8],
		`  c@{ shape: rect, label: "plain" } --> e@{ img: "icon:neon", label: "<span style='display:inline-block;min-width:180px'>E</span>" }`,
	);
	assert.equal(lines[9], source.split("\n")[9]);
});

it("alignImageNodes uses mermaid's default wrapping width of 200 px when the diagram sets none", () => {
	assert.match(
		alignImageNodes('flowchart LR\n  a@{ img: "icon:neon", label: "A" }'),
		/min-width:200px'>A</,
	);
});

function mergedDiagram(...nodes: string[]) {
	return [
		"---",
		"config:",
		"  elk:",
		"    mergeEdges: true",
		"---",
		"flowchart LR",
		...nodes,
	].join("\n");
}

function tileOf(node: string) {
	return inlineIcons(node, [iconsDir()]).text;
}

it("alignImageNodes pads each tile on the side away from its label when the diagram merges edges", () => {
	const below = tileOf(
		'  a@{ img: "icon:neon", label: "<b>A</b><br/><small>a</small>", pos: "b", w: 72, h: 72, constraint: "on" }',
	);
	const above = tileOf(
		'  b@{ img: "icon:neon", label: "B", pos: "t", w: 60, h: 60, constraint: "on" }',
	);
	const bare = tileOf(
		'  c@{ img: "icon:neon", label: "C<br>c", pos: t, h: 72 }',
	);
	const [a, b, c] = alignImageNodes(mergedDiagram(below, above, bare))
		.split("\n")
		.slice(6);
	assert.match(a, /min-width:200px'><b>A<\/b>/);
	// Two lines of 27 px, the 4 px label box padding and the 8 px gap: 66 px over a 72 px tile is 55 tile units.
	assert.match(a, /, h: 138, /);
	assert.match(
		decodeTile(a),
		/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="60" height="115" viewBox="0 -55 60 115">/,
	);
	// One line: 39 px over a 60 px tile, below the tile because the label is on top.
	assert.match(b, /, h: 99, /);
	assert.match(
		decodeTile(b),
		/^<svg [^>]*width="60" height="99" viewBox="0 0 60 99">/,
	);
	// YAML lets pos go unquoted, and <br> counts as a line break as <br/> does.
	assert.match(c, /, h: 138 }/);
	assert.match(decodeTile(c), /viewBox="0 0 60 115"/);
});

it("alignImageNodes leaves tiles and heights alone without merged edges, without h:, or for images it did not make", () => {
	const plain = tileOf(
		'  a@{ img: "icon:neon", label: "A", w: 72, h: 72, constraint: "on" }',
	);
	assert.match(alignImageNodes(`flowchart LR\n${plain}`), /, h: 72, /);
	const noHeight = tileOf('  a@{ img: "icon:neon", label: "A" }');
	assert.match(
		decodeTile(alignImageNodes(mergedDiagram(noHeight))),
		/height="60" viewBox="0 0 60 60"/,
	);
	const foreign = `  a@{ img: "data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}", label: "A", h: 72 }`;
	assert.match(alignImageNodes(mergedDiagram(foreign)), /, h: 72 }/);
});

it.skipIf(process.platform === "win32")(
	"render.mjs --no-fetch names the missing icons, exits 1, and neither calls mermaid-cli nor writes a PNG",
	() => {
		const dir = mkdtempSync(join(work, "missing-"));
		const marker = join(dir, "mmdc-called");
		const stub = join(dir, "mmdc");
		writeFileSync(stub, `#!/bin/sh\ntouch "${marker}"\n`);
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(
			diagram,
			'flowchart LR\n  a@{ img: "icon:gone", label: "a" }\n',
		);
		const out = join(dir, "out");

		const result = spawnSync(
			"node",
			[RENDER, diagram, "--icons-dir", iconsDir(), "--no-fetch", "--out", out],
			{
				encoding: "utf8",
				env: { ...process.env, MMDC: stub },
			},
		);

		assert.equal(result.status, 1);
		assert.match(result.stderr, /icons not found in .*: gone$/m);
		assert.equal(existsSync(marker), false);
		assert.equal(
			existsSync(out) && readdirSync(out).some((f) => f.endsWith(".png")),
			false,
		);
	},
);

// SKILL.md "compatibility": on Windows the script does not start mermaid-cli. cmd.exe and Node.js look for a bare `npx`
// in the current directory first.
it.skipIf(process.platform === "win32")(
	"render.mjs does not start mermaid-cli on Windows",
	() => {
		const dir = mkdtempSync(join(work, "windows-"));
		const marker = join(dir, "mmdc-called");
		const stub = join(dir, "mmdc");
		writeFileSync(stub, `#!/bin/sh\ntouch "${marker}"\n`);
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(diagram, "flowchart LR\n  a --> b\n");
		const asWindows =
			'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})';

		const result = spawnSync(
			"node",
			["--import", asWindows, RENDER, diagram, "--out", join(dir, "out")],
			// os.tmpdir() reads TEMP on Windows.
			{ encoding: "utf8", env: { ...process.env, MMDC: stub, TEMP: dir } },
		);

		assert.equal(result.status, 1);
		assert.match(result.stderr, /does not start mermaid-cli on Windows/);
		assert.equal(existsSync(marker), false);
	},
);

it("render.mjs rejects an option without a value", () => {
	const result = spawnSync("node", [RENDER, "x.mmd", "--scale"], {
		encoding: "utf8",
	});
	assert.equal(result.status, 2);
	assert.match(result.stderr, /usage: render\.mjs/);
});

it.skipIf(process.platform === "win32")(
	"render.mjs runs mermaid-cli in UTC, so gantt times do not move with the renderer's time zone",
	() => {
		const dir = mkdtempSync(join(work, "tz-"));
		const stub = join(dir, "mmdc");
		writeFileSync(stub, '#!/bin/sh\n[ "$TZ" = "UTC" ]\n');
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(
			diagram,
			"gantt\n  dateFormat YYYY-MM-DD HH:mm\n  a :a1, 2026-03-08 01:00, 2026-03-08 04:00\n",
		);
		const result = spawnSync(
			"node",
			[RENDER, diagram, "--no-fetch", "--theme", "light"],
			{
				encoding: "utf8",
				env: { ...process.env, MMDC: stub, TZ: "America/New_York" },
			},
		);
		assert.equal(result.status, 0, result.stderr);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs asks mermaid-cli for each diagram at its natural width, not shrunk to fit 800 px",
	() => {
		const dir = mkdtempSync(join(work, "width-"));
		const stub = join(dir, "mmdc");
		writeFileSync(
			stub,
			[
				"#!/usr/bin/env node",
				'const { readFileSync } = require("node:fs");',
				'const config = JSON.parse(readFileSync(process.argv[process.argv.indexOf("-c") + 1], "utf8"));',
				'const types = ["flowchart", "sequence", "state", "er", "gantt"];',
				"process.exit(types.every((type) => config[type]?.useMaxWidth === false) ? 0 : 1);",
				"",
			].join("\n"),
		);
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(diagram, "sequenceDiagram\n  a->>b: hi\n");
		const result = spawnSync(
			"node",
			[RENDER, diagram, "--no-fetch", "--theme", "light"],
			{
				encoding: "utf8",
				env: { ...process.env, MMDC: stub },
			},
		);
		assert.equal(result.status, 0, result.stderr);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs puts edge labels on the dark page color in the dark render only",
	() => {
		const dir = mkdtempSync(join(work, "edge-labels-"));
		const stub = join(dir, "mmdc");
		writeFileSync(
			stub,
			[
				"#!/usr/bin/env node",
				'const { readFileSync } = require("node:fs");',
				"const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];",
				'const { themeCSS } = JSON.parse(readFileSync(arg("-c"), "utf8"));',
				'if (arg("-o").endsWith(".layout.svg")) { require("node:fs").writeFileSync(arg("-o"), "<svg/>"); process.exit(0); }',
				'const onPage = themeCSS.includes(".edgeLabel .labelBkg { background-color: #0e141d; }");',
				'process.exit(onPage === arg("-o").endsWith(".dark.png") ? 0 : 1);',
				"",
			].join("\n"),
		);
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(diagram, "flowchart LR\n  a -->|label| b\n");
		const result = spawnSync("node", [RENDER, diagram, "--no-fetch"], {
			encoding: "utf8",
			env: { ...process.env, MMDC: stub },
		});
		assert.equal(result.status, 0, result.stderr);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs puts labels inside a filled group on the group's dark fill, after the page-color rule",
	() => {
		const dir = mkdtempSync(join(work, "group-labels-"));
		const stub = join(dir, "mmdc");
		writeFileSync(
			stub,
			[
				"#!/usr/bin/env node",
				'const { readFileSync } = require("node:fs");',
				"const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];",
				'if (arg("-o").endsWith(".layout.svg")) return require("node:fs").writeFileSync(arg("-o"), "<svg/>");',
				'const { themeCSS } = JSON.parse(readFileSync(arg("-c"), "utf8"));',
				'const dark = arg("-o").endsWith(".dark.png");',
				'const fill = dark ? "#1a2436" : "#f2f6fe";',
				'const group = themeCSS.indexOf(\'[data-id="L_a_b_0"] .labelBkg { background-color: \' + fill + "; }");',
				'const page = themeCSS.indexOf(".edgeLabel .labelBkg { background-color: #0e141d; }");',
				"process.exit(group >= 0 && (!dark || page < group) ? 0 : 1);",
				"",
			].join("\n"),
		);
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(
			diagram,
			"flowchart LR\n  subgraph g[G]\n    a\n    b\n  end\n  a -->|x| b\n  style g fill:#f2f6fe\n",
		);
		const result = spawnSync("node", [RENDER, diagram, "--no-fetch"], {
			encoding: "utf8",
			env: { ...process.env, MMDC: stub },
		});
		assert.equal(result.status, 0, result.stderr);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs appends the diagram's own themeCSS, in dark colors for the dark render, after its own rules",
	() => {
		const dir = mkdtempSync(join(work, "diagram-css-"));
		const stub = join(dir, "mmdc");
		writeFileSync(
			stub,
			[
				"#!/usr/bin/env node",
				'const { readFileSync } = require("node:fs");',
				"const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];",
				'const { themeCSS } = JSON.parse(readFileSync(arg("-c"), "utf8"));',
				'const color = arg("-o").endsWith(".dark.png") ? "#3b4049" : "#d3dde9";',
				'const own = themeCSS.indexOf(".image-shape { background-color: transparent; }");',
				'const diagram = themeCSS.indexOf(".x { stroke: " + color + "; }");',
				"process.exit(own >= 0 && diagram > own ? 0 : 1);",
				"",
			].join("\n"),
		);
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(
			diagram,
			'---\nconfig:\n  theme: neutral\n  themeCSS: ".x { stroke: #d3dde9; }"\n---\ngantt\n  a :a1, 2026-01-01, 1d\n',
		);
		const result = spawnSync("node", [RENDER, diagram, "--no-fetch"], {
			encoding: "utf8",
			env: { ...process.env, MMDC: stub },
		});
		assert.equal(result.status, 0, result.stderr);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs widens image-node labels and clears their label boxes",
	() => {
		const dir = mkdtempSync(join(work, "theme-"));
		const stub = join(dir, "mmdc");
		writeFileSync(
			stub,
			[
				"#!/usr/bin/env node",
				'const { readFileSync } = require("node:fs");',
				"const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];",
				'const { themeCSS } = JSON.parse(readFileSync(arg("-c"), "utf8"));',
				'if (arg("-o").endsWith(".layout.svg")) { require("node:fs").writeFileSync(arg("-o"), "<svg/>"); process.exit(0); }',
				'const cleared = [".image-shape", ".image-shape p", ".image-shape .labelBkg"].every((selector) =>',
				'  themeCSS.includes(selector + " { background-color: transparent; }"));',
				'const widened = readFileSync(arg("-i"), "utf8").includes("min-width:200px");',
				"process.exit(cleared && widened ? 0 : 1);",
				"",
			].join("\n"),
		);
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(
			diagram,
			'flowchart LR\n  a@{ img: "icon:neon", label: "a" }\n',
		);
		const result = spawnSync(
			"node",
			[
				RENDER,
				diagram,
				"--icons-dir",
				iconsDir(),
				"--no-fetch",
				"--theme",
				"light",
			],
			{
				encoding: "utf8",
				env: { ...process.env, MMDC: stub },
			},
		);
		assert.equal(result.status, 0, result.stderr);
	},
);

const GROUPED = [
	"---",
	"config:",
	"  theme: neutral",
	'  themeCSS: ".grid .tick line { stroke: #e2e8f0; }"',
	"---",
	"flowchart LR",
	"  subgraph vercel[Vercel]",
	'    next@{ img: "data:image/svg+xml;base64,AAAA", label: "Next.js" }',
	'    hono@{ img: "data:image/svg+xml;base64,AAAA", label: "Hono" }',
	"  end",
	'  neon@{ img: "data:image/svg+xml;base64,AAAA", label: "Neon" }',
	"  next -->|RPC| hono",
	"  hono -->|SQL| neon",
	"  style vercel fill:#f5f8ff,stroke:#93b4f5",
	"",
].join("\n");

function themeCssOf(markdown: string | undefined) {
	const value = markdown?.match(/^ {2}themeCSS: "([^"]*)"$/m);
	assert.ok(value, String(markdown));
	return value[1] ?? "";
}

it("portableMarkdown wraps the diagram in one mermaid block with every label rule in its frontmatter themeCSS", () => {
	const markdown = portableMarkdown(GROUPED, "x") ?? "";
	assert.match(markdown, /^<!-- x: [^\n]*-->\n\n```mermaid\n---\nconfig:\n/);
	assert.ok(markdown.endsWith("\n```\n"));
	assert.equal(markdown.match(/themeCSS:/g)?.length, 1);
	const css = themeCssOf(markdown);
	assert.ok(
		css.includes(".grid .tick line { stroke: #e2e8f0; }"),
		"keeps the diagram's own themeCSS",
	);
	assert.ok(
		css.includes(
			"[data-id='L_next_hono_0'] .labelBkg { background-color: #f5f8ff; }",
		),
		css,
	);
	assert.ok(
		!css.includes("L_hono_neon_0"),
		"an edge leaving the group keeps its label box",
	);
	assert.ok(css.includes(`.flowchartTitleText { fill: ${PAGE_TEXT}; }`), css);
});

it("portableMarkdown clears the label boxes of names inside a filled group only", () => {
	const css = themeCssOf(portableMarkdown(GROUPED, "x"));
	for (const id of ["next", "hono"]) {
		for (const part of ["", " p", " .labelBkg"]) {
			assert.ok(
				css.includes(
					`[id*='flowchart-${id}-']${part} { background-color: transparent; }`,
				),
				`${id}${part}`,
			);
		}
	}
	assert.ok(
		!css.includes("flowchart-neon-"),
		"a name outside the groups keeps its box, to read on a dark page",
	);
});

it("portableMarkdown adds a frontmatter to a diagram without one", () => {
	const markdown = portableMarkdown("flowchart LR\n  a --> b\n", "x") ?? "";
	assert.match(
		markdown,
		/```mermaid\n---\nconfig:\n {2}themeCSS: "[^"\n]+"\n {2}fontFamily: [^\n]+\n {2}theme: base\n {2}themeVariables:\n(?: {4}.+\n)+---\nflowchart LR\n/,
	);
});

it("portableMarkdown takes a block of exactly 50,000 characters and refuses one more", () => {
	const diagram = (label: string) => `flowchart LR\n  a["${label}"]\n`;
	// The block is what the fence holds, with the newline that ends the diagram.
	const empty = portableMarkdown(diagram(""), "x")?.match(
		/```mermaid\n([\s\S]*)\n```\n$/,
	)?.[1];
	assert.ok(empty);
	const fill = (length: number) =>
		diagram("x".repeat(length - empty.length - 1));
	assert.ok(portableMarkdown(fill(50_000), "x"));
	assert.equal(portableMarkdown(fill(50_001), "x"), undefined);
});

it("portableMarkdown adds config to a frontmatter that has only a title", () => {
	const markdown =
		portableMarkdown("---\ntitle: T\n---\nflowchart LR\n  a --> b\n", "x") ??
		"";
	assert.match(
		markdown,
		/```mermaid\n---\ntitle: T\nconfig:\n {2}themeCSS: "[^"\n]+"\n {2}fontFamily: [^\n]+\n {2}theme: base\n {2}themeVariables:\n(?: {4}.+\n)+---\nflowchart LR\n/,
	);
});

it("portableMarkdown sets the font the labels were measured in, so a page's default font does not wrap them", () => {
	assert.ok(
		portableMarkdown(GROUPED, "x")?.includes(
			`\n  fontFamily: '${FONT_FAMILY}'\n`,
		),
	);
});

it("portableMarkdown writes <small> as a span of the same size, since GitHub's mermaid drops <small> and keeps span", () => {
	const diagram =
		'flowchart LR\n  a@{ label: "<b>Vercel</b><br/><small>apps/web</small>" }\n  b["<small class=x>b</small>"]\n';
	const markdown = portableMarkdown(diagram, "x") ?? "";
	assert.ok(
		markdown.includes(
			'label: "<b>Vercel</b><br/><span style=font-size:smaller>apps/web</span>"',
		),
		markdown,
	);
	assert.ok(
		markdown.includes('b["<span style=font-size:smaller>b</span>"]'),
		markdown,
	);
	assert.ok(!/<\/?small/.test(markdown), markdown);
});

it("portableMarkdown keeps a font the diagram sets itself", () => {
	const diagram =
		"---\nconfig:\n  fontFamily: Inter\n---\nflowchart LR\n  a --> b\n";
	const markdown = portableMarkdown(diagram, "x") ?? "";
	assert.equal(markdown.match(/fontFamily:/g)?.length, 1);
	assert.ok(markdown.includes("  fontFamily: Inter\n"));
});

function themeVariablesOf(markdown: string | undefined) {
	const frontmatter = markdown?.match(
		/```mermaid\n---\n([\s\S]*?)\n---\n/,
	)?.[1];
	assert.ok(frontmatter, String(markdown));
	const block = frontmatter.match(
		/^ {2}themeVariables:\n((?: {4}.*(?:\n|$))*)/m,
	)?.[1];
	return Object.fromEntries(
		[...(block ?? "").matchAll(/^ {4}(\w+): "?([^"\n]*)"?$/gm)].map(
			([, key, value]) => [key, value],
		),
	);
}

// The block keeps its light theme on GitHub's dark page: text straight on the page needs the gray that reads on both.
const PAGE_TEXT = "#6b7c93";

it("portableMarkdown colors the text a sequence diagram draws on the page gray, through themeVariables", () => {
	const diagram =
		"---\ntitle: T\nconfig:\n  theme: neutral\n---\nsequenceDiagram\n  box Platform\n    participant a\n  end\n  actor u\n  a->>u: hi\n  loop every minute\n    u-->>a: ok\n  end\n  Note over a: n\n";
	const variables = themeVariablesOf(portableMarkdown(diagram, "x"));
	assert.deepEqual(variables, {
		textColor: PAGE_TEXT,
		actorTextColor: PAGE_TEXT,
		signalTextColor: PAGE_TEXT,
		loopTextColor: PAGE_TEXT,
	});
});

it("portableMarkdown colors the titles of ER and state diagrams gray", () => {
	for (const type of ["erDiagram", "stateDiagram-v2", "stateDiagram"]) {
		const diagram = `---\ntitle: T\nconfig:\n  theme: neutral\n---\n%% source.prisma:1\n${type}\n`;
		assert.deepEqual(
			themeVariablesOf(portableMarkdown(diagram, "x")),
			{ textColor: PAGE_TEXT },
			type,
		);
	}
});

it("portableMarkdown colors a gantt chart's title, sections, axis and labels beside their bars gray", () => {
	assert.deepEqual(
		themeVariablesOf(
			portableMarkdown(
				"---\nconfig:\n  theme: neutral\n---\ngantt\n  section A\n  t :t1, 2026-01-01, 1d\n",
				"x",
			),
		),
		{
			textColor: PAGE_TEXT,
			titleColor: PAGE_TEXT,
			taskTextOutsideColor: PAGE_TEXT,
		},
	);
});

it("portableMarkdown replaces the diagram's own colors for text on the page and keeps its other theme variables", () => {
	const diagram =
		'---\nconfig:\n  theme: neutral\n  themeVariables:\n    noteTextColor: "#1e293b"\n    signalTextColor: "#1e293b"\n    signalColor: "#64748b"\n  sequence:\n    mirrorActors: false\n---\nsequenceDiagram\n  a->>b: hi\n';
	const markdown = portableMarkdown(diagram, "x") ?? "";
	assert.equal(markdown.match(/themeVariables:/g)?.length, 1, markdown);
	assert.deepEqual(themeVariablesOf(markdown), {
		noteTextColor: "#1e293b",
		signalColor: "#64748b",
		textColor: PAGE_TEXT,
		actorTextColor: PAGE_TEXT,
		signalTextColor: PAGE_TEXT,
		loopTextColor: PAGE_TEXT,
	});
	assert.ok(
		markdown.includes("  sequence:\n    mirrorActors: false\n"),
		markdown,
	);
});

it("portableMarkdown merges into a themeVariables block that ends the frontmatter or holds blank lines, comments and quoted keys", () => {
	const layouts = [
		'---\nconfig:\n  theme: neutral\n  themeVariables:\n    noteTextColor: "#1e293b"\n    signalTextColor: "#1e293b"\n---\nsequenceDiagram\n  a->>b: hi\n',
		'---\nconfig:\n  themeVariables: # palette\n    noteTextColor: "#1e293b"\n\n    # messages\n    "signalTextColor": "#1e293b"\n  theme: neutral\n---\nsequenceDiagram\n  a->>b: hi\n',
	];
	for (const diagram of layouts) {
		const markdown = portableMarkdown(diagram, "x") ?? "";
		assert.equal(markdown.match(/themeVariables:/g)?.length, 1, markdown);
		assert.equal(markdown.match(/signalTextColor/g)?.length, 1, markdown);
		assert.equal(
			markdown.match(/noteTextColor: "#1e293b"/g)?.length,
			1,
			markdown,
		);
		assert.ok(
			markdown.includes(`    signalTextColor: "${PAGE_TEXT}"\n`),
			markdown,
		);
	}
});

it("portableMarkdown leaves a flowchart's theme variables alone, since its themeCSS reaches GitHub", () => {
	assert.deepEqual(themeVariablesOf(portableMarkdown(GROUPED, "x")), {});
});

it("portableMarkdown refuses theme variables written on one line, which it cannot merge into", () => {
	const diagram =
		'---\nconfig:\n  themeVariables: { textColor: "#000" }\n---\nerDiagram\n';
	assert.throws(() => portableMarkdown(diagram, "x"), /themeVariables/);
});

it("portableMarkdown refuses a block-style themeCSS, whose rules it cannot carry over", () => {
	const diagram =
		"---\nconfig:\n  themeCSS: |\n    .a { fill: red; }\n  theme: neutral\n---\nflowchart LR\n  a\n";
	assert.throws(() => portableMarkdown(diagram, "x"), /one quoted line/);
});

it("the palette gives every role a hex color in light and dark", () => {
	assert.deepEqual(
		Object.keys(PALETTE.dark).sort(),
		Object.keys(PALETTE.light).sort(),
	);
	for (const mode of ["light", "dark"] as const) {
		for (const [role, color] of Object.entries(PALETTE[mode])) {
			assert.match(color, /^#[0-9a-f]{6}$/, `${mode} ${role}`);
		}
	}
});

it("themeCss finishes every diagram type in both modes with CSS that mermaid keeps from a diagram", () => {
	for (const type of ["flowchart", "sequence", "state", "er", "gantt"]) {
		for (const mode of ["light", "dark"] as const) {
			const css = themeCss(type, mode);
			assert.ok(css.length > 0, `${type} ${mode}`);
			// Only the app defines var(); mermaid empties a diagram's whole themeCSS that holds the others.
			for (const refused of ["var(", "<", ">", "url(data:"]) {
				assert.ok(!css.includes(refused), `${type} ${mode}: ${refused}`);
			}
		}
	}
	assert.equal(themeCss("pie", "light"), "");
});

it("withTheme draws a diagram without a theme in the harnessforce palette, light or dark", () => {
	const light = withTheme("---\ntitle: T\n---\nerDiagram\n", "light");
	assert.match(
		light,
		/^---\ntitle: T\nconfig:\n {2}theme: base\n {2}themeVariables:\n {4}darkMode: false\n/,
	);
	assert.ok(light.includes(`    background: "${PALETTE.light.page}"\n`), light);
	const dark = withTheme("erDiagram\n", "dark");
	assert.match(
		dark,
		/^---\nconfig:\n {2}theme: base\n {2}themeVariables:\n {4}darkMode: true\n/,
	);
	assert.ok(dark.includes(`    background: "${PALETTE.dark.page}"\n`), dark);
});

it("withTheme keeps the variables a diagram sets itself and leaves another stock theme alone", () => {
	const own = withTheme(
		'---\nconfig:\n  themeVariables:\n    noteBkgColor: "#123456"\n---\nsequenceDiagram\n  a->>b: hi\n',
		"light",
	);
	assert.equal(own.match(/noteBkgColor/g)?.length, 1, own);
	assert.ok(own.includes('noteBkgColor: "#123456"'), own);
	const neutral = "---\nconfig:\n  theme: neutral\n---\nflowchart LR\n  a\n";
	assert.equal(withTheme(neutral, "dark"), neutral);
});

it("portableMarkdown carries the harnessforce theme and the type's finish in the frontmatter, with no var()", () => {
	const markdown =
		portableMarkdown("gantt\n  section A\n  t :ag1, 2026-01-01, 1d\n", "x") ??
		"";
	assert.match(markdown, /^ {2}theme: base$/m);
	const css = themeCssOf(markdown);
	assert.ok(
		css.includes(
			`rect[id$='-ag1'] { fill: ${PALETTE.light.chart1}; stroke: none; }`,
		),
		css,
	);
	assert.ok(!css.includes("var("), css);
	const variables = themeVariablesOf(markdown);
	// A bar without a stage id or done, active or crit is planned work, tinted apart from the active bar.
	assert.equal(variables.taskBkgColor, PALETTE.light.primaryTint);
	assert.equal(variables.activeTaskBkgColor, PALETTE.light.chart1);
	// Text straight on the page stays gray, which reads on GitHub's dark page as well.
	assert.equal(variables.titleColor, PAGE_TEXT);
});

it("colors and hides only gantt ids of the stage form, not ids that merely contain a prefix", () => {
	const chart = [
		"gantt",
		"  dateFormat YYYY-MM-DD HH:mm",
		"  section #12",
		"  20h :ag1, 2026-03-02 09:00, 20h",
		"  2h :wr1, after ag1, 2h",
		"  1h :ag2b, after wr1, 1h",
		"  Merged :milestone, mg1, 2026-03-03 10:00, 0m",
		"  %% 3h :ci9, 2026-03-02 09:00, 3h",
		"  section Items",
		"  Fix CI flake :done, fix-ci, 2026-03-02 09:00, 2h",
		"  Agent work :active, agent, 2026-03-02 09:00, 2h",
		"  Before launch :pre-launch, 2026-03-02 09:00, 2h",
		"  API management :api-mgmt, 2026-03-02 09:00, 2h",
		"  Issue 12 :i12, 2026-03-02 09:00, 2h",
		"",
	].join("\n");
	const stageIds = ganttStageIds(chart);
	assert.deepEqual(stageIds, ["ag1", "wr1", "ag2b", "mg1"]);
	const css = themeCss("gantt", "light", { stageIds });
	assert.ok(!css.includes("[id*="), css);
	for (const id of ["fix-ci", "agent", "pre-launch", "api-mgmt", "i12", "ci9"])
		assert.ok(!css.includes(`-${id}`), id);
	assert.ok(css.includes("rect[id$='-ag1'], rect[id$='-ag2b'] {"), css);
	assert.ok(css.includes("text[id$='-wr1-text'].taskTextOutsideRight"), css);
	// mermaid colors an active bar's name with !important; the white for dark bars has to match it.
	assert.match(
		css,
		/text\.taskText\[class\*=' activeText'\][^{]*\{ fill: #ffffff !important; \}/,
	);
	// Without stage ids no stage rule is written.
	assert.ok(!themeCss("gantt", "light").includes("[id$="));
});

it("leaves the variables mermaid derives from a seed color the diagram sets to mermaid", () => {
	const variables = themeVariables("light", new Set(["primaryColor"]));
	for (const derived of [
		"primaryColor",
		"mainBkg",
		"actorBkg",
		"stateBkg",
		"taskBkgColor",
		"clusterBkg",
	])
		assert.ok(!(derived in variables), derived);
	assert.equal(variables.noteTextColor, PALETTE.light.ink);
	assert.equal(variables.background, PALETTE.light.page);
	const themed = withTheme(
		'---\nconfig:\n  theme: base\n  themeVariables:\n    primaryColor: "#ffe8cc"\n    lineColor: "#c2410c"\n---\nflowchart LR\n  a --> b\n',
		"light",
	);
	assert.ok(
		!/^ {4}(mainBkg|nodeBorder|transitionColor|sequenceNumberColor):/m.test(
			themed,
		),
		themed,
	);
	assert.match(themed, /^ {4}primaryColor: "#ffe8cc"$/m);
	assert.match(themed, /^ {4}noteBkgColor: /m);
});

it("leaves a diagram that names a stock theme in an init directive as it is", () => {
	const diagram =
		'%%{init: {"theme": "neutral"}}%%\nsequenceDiagram\n  a->>b: hi\n';
	assert.equal(withTheme(diagram, "light"), diagram);
	const markdown = portableMarkdown(diagram, "x") ?? "";
	assert.doesNotMatch(markdown, /theme: base/);
	assert.ok(!themeCssOf(markdown).includes(".sequenceNumber"), markdown);
	const single =
		"%%{ init: { 'theme': 'forest' } }%%\nflowchart LR\n  a --> b\n";
	assert.equal(withTheme(single, "dark"), single);
});

it("gives a stock-theme diagram no theme variables or finish in its portable block", () => {
	const markdown =
		portableMarkdown(
			"---\nconfig:\n  theme: neutral\n---\nsequenceDiagram\n  a->>b: hi\n",
			"x",
		) ?? "";
	assert.ok(!themeCssOf(markdown).includes(".sequenceNumber"), markdown);
	assert.equal(themeVariablesOf(markdown).background, undefined);
});

it("colors the page text of a sequence and an ER diagram in the default theme gray in the portable block", () => {
	const sequence = themeVariablesOf(
		portableMarkdown("sequenceDiagram\n  a->>b: hi\n", "x"),
	);
	for (const key of [
		"textColor",
		"actorTextColor",
		"signalTextColor",
		"loopTextColor",
	])
		assert.equal(sequence[key], PAGE_TEXT, key);
	assert.equal(sequence.background, PALETTE.light.page);
	const er = themeVariablesOf(
		portableMarkdown("erDiagram\n  A ||--o{ B : has\n", "x"),
	);
	assert.equal(er.textColor, PAGE_TEXT);
	assert.equal(er.primaryColor, PALETTE.light.panel);
});

it("drops the sequence condition halo on a dark page in the portable block, which keeps its light colors", () => {
	const css = themeCssOf(
		portableMarkdown("sequenceDiagram\n  alt ok\n    a->>b: hi\n  end\n", "x"),
	);
	assert.ok(
		css.includes(
			"@media (prefers-color-scheme: dark) { text.loopText, .loopText tspan { stroke: none; } }",
		),
		css,
	);
});

it("writes the theme in the indent the diagram's config uses, after a comment on config:", () => {
	const themed = withTheme(
		"---\nconfig: # layout\n    flowchart:\n        curve: linear\n---\nflowchart LR\n  a --> b\n",
		"light",
	);
	assert.match(
		themed,
		/^config: # layout\n {4}theme: base\n {4}themeVariables:\n {8}darkMode: false$/m,
	);
	assert.match(themed, /^ {4}flowchart:\n {8}curve: linear$/m);
	assert.equal(themed.match(/^config:/gm)?.length, 1);
	assert.throws(
		() =>
			withTheme(
				"---\nconfig: { flowchart: { curve: linear } }\n---\nflowchart LR\n",
				"light",
			),
		/config as a block/,
	);
});

it("toDark switches only the frontmatter's theme, not a line of the diagram that starts with theme:", () => {
	const dark = toDark(
		"---\nconfig:\n  theme: base\n---\nstateDiagram-v2\n  theme: light or dark\n",
	);
	assert.match(dark, /^ {2}theme: base$/m);
	assert.match(dark, /^ {2}theme: light or dark$/m);
});

it.skipIf(process.platform === "win32")(
	"render.mjs draws a diagram without a theme in the harnessforce palette, dark in the dark render",
	() => {
		const dir = mkdtempSync(join(work, "harnessforce-theme-"));
		const stub = join(dir, "mmdc");
		writeFileSync(
			stub,
			[
				"#!/usr/bin/env node",
				'const { readFileSync, writeFileSync } = require("node:fs");',
				"const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];",
				'if (arg("-o").endsWith(".layout.svg")) { writeFileSync(arg("-o"), "<svg/>"); process.exit(0); }',
				'const { themeCSS } = JSON.parse(readFileSync(arg("-c"), "utf8"));',
				'const input = readFileSync(arg("-i"), "utf8");',
				'const dark = arg("-o").endsWith(".dark.png");',
				`const page = dark ? "${PALETTE.dark.page}" : "${PALETTE.light.page}";`,
				'const themed = input.includes("\\n  theme: base\\n") && input.includes("    darkMode: " + dark + "\\n") && input.includes(\'    background: "\' + page + \'"\');',
				`const finished = themeCSS.includes("[id$='-sequencenumber'] { fill: " + (dark ? "${PALETTE.dark.primary}" : "${PALETTE.light.primary}") + "; }");`,
				"process.exit(themed && finished ? 0 : 1);",
				"",
			].join("\n"),
		);
		chmodSync(stub, 0o755);
		const diagram = join(dir, "x.mmd");
		writeFileSync(diagram, "sequenceDiagram\n  autonumber\n  a->>b: hi\n");
		const result = spawnSync("node", [RENDER, diagram, "--no-fetch"], {
			encoding: "utf8",
			env: { ...process.env, MMDC: stub },
		});
		assert.equal(result.status, 0, result.stderr);
	},
);

// A stub mermaid-cli that writes what it was asked for, so a test can list the files a render leaves.
function writingStub(dir: string) {
	const stub = join(dir, "mmdc");
	writeFileSync(
		stub,
		[
			"#!/usr/bin/env node",
			'const { readFileSync, writeFileSync } = require("node:fs");',
			"const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];",
			'const { fontFamily, themeCSS } = JSON.parse(readFileSync(arg("-c"), "utf8"));',
			`if (fontFamily !== ${JSON.stringify(FONT_FAMILY)}) process.exit(1);`,
			'if (!themeCSS.includes(".label [height], .cluster-label [height] { overflow: visible; }")) process.exit(1);',
			'const theme = arg("-b") === "#0e141d" ? "dark" : "light";',
			"writeFileSync(arg('-o'), '<svg id=\"my-svg\" data-theme=\"' + theme + '\"><g/></svg>');",
			"",
		].join("\n"),
	);
	chmodSync(stub, 0o755);
	return stub;
}

function renderWithStub(dir: string, args: string[]) {
	const diagram = join(dir, "x.mmd");
	writeFileSync(diagram, "flowchart LR\n  a --> b\n");
	const result = spawnSync("node", [RENDER, diagram, "--no-fetch", ...args], {
		encoding: "utf8",
		env: { ...process.env, MMDC: writingStub(dir) },
	});
	assert.equal(result.status, 0, result.stderr);
	return result.stdout;
}

const filesOf = (dir: string) =>
	readdirSync(dir)
		.filter((name) => name.startsWith("x."))
		.sort();

it.skipIf(process.platform === "win32")(
	"render.mjs without a delivery option writes the light and dark PNGs into the cache, not next to the diagram",
	() => {
		const dir = mkdtempSync(join(work, "check-"));
		const stdout = renderWithStub(dir, []);
		assert.deepEqual(filesOf(dir), ["x.mmd"]);
		const written = [...stdout.matchAll(/^ok {3}(.+)$/gm)].map(
			(m) => m[1] ?? "",
		);
		assert.equal(written.length, 2, stdout);
		for (const file of written) {
			assert.ok(
				file.startsWith(join(work, "cache", "harnessforce-diagram")),
				file,
			);
			assert.ok(existsSync(file), file);
		}
		assert.deepEqual(written.map((file) => basename(file)).sort(), [
			"x.dark.png",
			"x.png",
		]);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs --portable delivers one file next to the diagram and renders no picture",
	() => {
		const dir = mkdtempSync(join(work, "portable-only-"));
		const stdout = renderWithStub(dir, ["--portable"]);
		assert.deepEqual(filesOf(dir), ["x.mmd", "x.portable.md"]);
		assert.deepEqual(
			[...stdout.matchAll(/^ok {3}(.+)$/gm)].map((m) => m[1]),
			[join(dir, "x.portable.md")],
		);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs --png and --svg each deliver one light picture, with no dark copy, and --theme dark makes it dark",
	() => {
		const light = mkdtempSync(join(work, "png-svg-"));
		renderWithStub(light, ["--png", "--svg"]);
		assert.deepEqual(filesOf(light), ["x.mmd", "x.png", "x.svg"]);
		assert.equal(
			readFileSync(join(light, "x.svg"), "utf8"),
			'<svg id="my-svg" data-theme="light"><g/></svg>',
			"no font is embedded",
		);
		const dark = mkdtempSync(join(work, "svg-dark-"));
		renderWithStub(dark, ["--svg", "--theme", "dark"]);
		assert.deepEqual(filesOf(dark), ["x.mmd", "x.svg"]);
		assert.match(
			readFileSync(join(dark, "x.svg"), "utf8"),
			/data-theme="dark"/,
		);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs --source takes the Mermaid back out of a delivered file, and the source renders to the same file",
	() => {
		const dir = mkdtempSync(join(work, "source-"));
		renderWithStub(dir, ["--portable"]);
		const delivered = readFileSync(join(dir, "x.portable.md"), "utf8");
		const page = join(dir, "page.md");
		writeFileSync(page, `# Page\n\n${delivered}\nMore text.\n`);
		const back = join(dir, "back");

		const result = spawnSync(
			"node",
			[RENDER, "--source", page, "--out", back],
			{ encoding: "utf8" },
		);

		assert.equal(result.status, 0, result.stderr);
		assert.equal(
			readFileSync(join(back, "x.mmd"), "utf8"),
			"flowchart LR\n  a --> b\n",
		);
		const again = join(back, "again");
		const rerender = spawnSync(
			"node",
			[RENDER, join(back, "x.mmd"), "--no-fetch", "--portable", "--out", again],
			{ encoding: "utf8", env: { ...process.env, MMDC: writingStub(dir) } },
		);
		assert.equal(rerender.status, 0, rerender.stderr);
		assert.equal(readFileSync(join(again, "x.portable.md"), "utf8"), delivered);
	},
);

it("render.mjs --source writes each diagram a page carries into --out only, whatever its name says", () => {
	const dir = mkdtempSync(join(work, "source-names-"));
	const page = join(dir, "page.md");
	const comment = (name: string, source: string) =>
		`<!-- render.mjs source ${name}: ${Buffer.from(source).toString("base64")} -->`;
	writeFileSync(
		page,
		`${comment("my diagram", "flowchart LR\n  a --> b\n")}\n${comment("../escape", "x")}\n`,
	);
	const out = join(dir, "out");
	const result = spawnSync("node", [RENDER, "--source", page, "--out", out], {
		encoding: "utf8",
	});
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(readdirSync(out).sort(), ["escape.mmd", "my diagram.mmd"]);
	assert.equal(existsSync(join(dir, "escape.mmd")), false);
});

const sourceComment = (name: string, source: string) =>
	`<!-- render.mjs source ${name}: ${Buffer.from(source).toString("base64")} -->`;

it("render.mjs --source keeps the diagrams of two pages apart in its default directory, even under one name", () => {
	const dir = mkdtempSync(join(work, "source-pages-"));
	const pages = ["a", "b"].map((page) => {
		mkdirSync(join(dir, page));
		const file = join(dir, page, "README.md");
		writeFileSync(file, `${sourceComment("x", `flowchart LR\n  ${page}\n`)}\n`);
		return file;
	});
	const result = spawnSync("node", [RENDER, "--source", ...pages], {
		encoding: "utf8",
	});
	assert.equal(result.status, 0, result.stderr);
	const written = [...result.stdout.matchAll(/^ok {3}(.+)$/gm)].map(
		(m) => m[1] ?? "",
	);
	assert.equal(new Set(written).size, 2, result.stdout);
	assert.deepEqual(
		written.map((file) => readFileSync(file, "utf8")),
		["flowchart LR\n  a\n", "flowchart LR\n  b\n"],
	);
});

it("render.mjs --source fails on a page with two diagrams of one name instead of keeping one", () => {
	const dir = mkdtempSync(join(work, "source-twice-"));
	const page = join(dir, "page.md");
	writeFileSync(
		page,
		`${sourceComment("x", "a")}\n${sourceComment("x", "b")}\n`,
	);
	const result = spawnSync(
		"node",
		[RENDER, "--source", page, "--out", join(dir, "out")],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /two diagrams are named x/);
});

it("render.mjs --source fails on a file that holds no diagram source", () => {
	const dir = mkdtempSync(join(work, "no-source-"));
	const page = join(dir, "page.md");
	writeFileSync(page, "```mermaid\nflowchart LR\n  a --> b\n```\n");
	const result = spawnSync(
		"node",
		[RENDER, "--source", page, "--out", join(dir, "out")],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /no diagram source/);
});

it("portableMarkdown carries the source after the block, which sourcesOfMarkdown reads back whole", () => {
	const source =
		'flowchart LR\n  %% src/a.ts:1\n  a@{ img: "icon:neon" } --> b\n  b -.-> c\n';
	const markdown = portableMarkdown(
		"flowchart LR\n  a --> b\n",
		"x",
		"",
		source,
	);
	assert.ok(markdown);
	const [block, after] = markdown.split("\n```\n");
	assert.ok(block?.includes("```mermaid\n"));
	assert.doesNotMatch(block ?? "", /icon:neon/);
	assert.match(after ?? "", /^\n<!-- /);
	assert.doesNotMatch(
		after?.slice(5) ?? "",
		/-->(?!\n$)/,
		"the comment holding the source does not end early",
	);
	assert.deepEqual(
		sourcesOfMarkdown(
			`${markdown}\n${markdown.replace(/source x/, "source y")}`,
		),
		[
			{ name: "x", source },
			{ name: "y", source },
		],
	);
});

it("portableMarkdown boxes the title of an unfilled group in the nearest filled group's color, or white", () => {
	const diagram = [
		"flowchart LR",
		"  subgraph cloud[Cloud]",
		"    subgraph vpc[VPC]",
		"      a",
		"    end",
		"  end",
		"  subgraph team[Team]",
		"    subgraph sub[Sub]",
		"      b",
		"    end",
		"  end",
		"  style cloud fill:none,stroke:#1e293b",
		"  style team fill:#f5f8ff",
		"",
	].join("\n");
	const css = themeCssOf(portableMarkdown(diagram, "x"));
	for (const id of [
		"[id='cloud']",
		"[id$='-cloud']",
		"[id='vpc']",
		"[id$='-vpc']",
	]) {
		assert.ok(
			css.includes(
				`.cluster${id} .cluster-label p { background-color: #ffffff; }`,
			),
			id,
		);
	}
	assert.ok(
		css.includes(
			".cluster[id$='-sub'] .cluster-label p { background-color: #f5f8ff; }",
		),
		css,
	);
	assert.ok(
		!css.includes("-team'] .cluster-label"),
		"a filled group's title stands on its fill",
	);
});

it("liftTitleLogos takes each group title's logo out of the title, keeps its data URI and size, and lists the groups", () => {
	const uri = "data:image/svg+xml;base64,PHN2Zy8+";
	const diagram = [
		"flowchart LR",
		`  subgraph vercel["<img src='${uri}' width='26' height='26' style='vertical-align:middle'/> <b>Vercel</b>"]`,
		"    a",
		"  end",
		"  subgraph data[Data stores]",
		"    b",
		"  end",
		`  c@{ img: "${uri}" }`,
		"",
	].join("\n");
	const { text, logos, groups } = liftTitleLogos(diagram);
	assert.ok(text.includes('  subgraph vercel["<b>Vercel</b>"]\n'), text);
	assert.ok(text.includes("  subgraph data[Data stores]\n"));
	assert.ok(text.includes(`c@{ img: "${uri}" }`), "node images stay");
	assert.deepEqual([...logos], [["vercel", { uri, size: 26 }]]);
	assert.deepEqual(groups, ["vercel", "data"]);
});

it("titleLogoCss draws each logo in front of its title's name, and no logo in a group whose id ends like it", () => {
	const uri = "data:image/svg+xml;base64,PHN2Zy8+";
	const css = titleLogoCss(
		["edge-vpc", "vpc"],
		new Map([["vpc", { uri, size: 26 }]]),
	);
	assert.match(
		css,
		/\.cluster\[id\$='-vpc'\] \.nodeLabel::before \{ content: ''; display: inline-block; width: 26px; height: 26px; [^}]*background: url\('data:image\/svg\+xml;base64,PHN2Zy8\+'\)/,
	);
	assert.ok(
		css.includes(".cluster[id$='-vpc'] .nodeLabel p { display: inline; }"),
		"the name stays on the logo's line",
	);
	const own = css.indexOf(".cluster[id$='-vpc'] .nodeLabel::before");
	const none = css.indexOf(
		".cluster[id$='-edge-vpc'] .nodeLabel::before { content: none; }",
	);
	assert.ok(
		own >= 0 && none > own,
		"the longer id's rule comes later and wins for edge-vpc",
	);
});

const CLUSTERS = [
	'<svg id="my-svg"><g class="clusters">',
	'<g class="cluster" id="my-svg-vercel" data-look="neo"><rect style="fill:#f5f8ff" x="318.5" y="12" width="212" height="305"/>',
	'<g class="cluster-label" transform="translate(385.75, 12)"><foreignObject width="77.6" height="26"></foreignObject></g></g>',
	'<g class="cluster" id="my-svg-edge-vercel"><rect x="600" y="40" width="300" height="200"/>',
	'<g class="cluster-label" transform="translate(700, 40)"><foreignObject width="100" height="24"></foreignObject></g></g>',
	"</g></svg>",
].join("");

it("groupLayoutCss moves each group title's box to the group's top left and names the groups it found", () => {
	const { css, found } = groupLayoutCss(CLUSTERS);
	const vercel =
		".cluster[id$='-vercel'] .cluster-label [height] { transform: translate(-55.25px, 6px); }";
	const edge =
		".cluster[id$='-edge-vercel'] .cluster-label [height] { transform: translate(-88px, 6px); }";
	assert.ok(css.includes(vercel) && css.includes(edge), css);
	assert.ok(
		css.indexOf(edge) > css.indexOf(vercel),
		"the longer id's rule comes later and wins for edge-vercel",
	);
	assert.deepEqual([...found].sort(), ["edge-vercel", "vercel"]);
});

function titleStub(dir: string, layout: string, check: string) {
	const stub = join(dir, "mmdc");
	writeFileSync(
		stub,
		[
			"#!/usr/bin/env node",
			'const { readFileSync, writeFileSync } = require("node:fs");',
			"const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];",
			'const { themeCSS } = JSON.parse(readFileSync(arg("-c"), "utf8"));',
			`if (arg("-o").endsWith(".layout.svg")) { ${layout} }`,
			check,
			"",
		].join("\n"),
	);
	chmodSync(stub, 0o755);
	return stub;
}

const TITLE_DIAGRAM =
	"flowchart LR\n  subgraph vercel[\"<img src='data:image/svg+xml;base64,PHN2Zy8+' width='26'/> <b>Vercel</b>\"]\n    a\n  end\n";

it.skipIf(process.platform === "win32")(
	"render.mjs measures the titles with their logos in a first render and moves them in every output",
	() => {
		const dir = mkdtempSync(join(work, "titles-"));
		const layout = `if (!themeCSS.includes("::before { content: ''")) process.exit(1); writeFileSync(arg("-o"), ${JSON.stringify(CLUSTERS)}); process.exit(0);`;
		const rule =
			".cluster[id$='-vercel'] .cluster-label [height] { transform: translate(-55.25px, 6px); }";
		const stub = titleStub(
			dir,
			layout,
			`process.exit(themeCSS.includes(${JSON.stringify(rule)}) ? 0 : 1);`,
		);
		const diagram = join(dir, "x.mmd");
		writeFileSync(diagram, TITLE_DIAGRAM);
		const result = spawnSync(
			"node",
			[RENDER, diagram, "--no-fetch", "--portable"],
			{
				encoding: "utf8",
				env: { ...process.env, MMDC: stub },
			},
		);
		assert.equal(result.status, 0, result.stderr);
		assert.ok(
			readFileSync(join(dir, "x.portable.md"), "utf8").includes(
				"translate(-55.25px, 6px)",
			),
		);
	},
);

it.skipIf(process.platform === "win32")(
	"render.mjs fails a diagram whose first render fails, and one whose title logo has no title to go to",
	() => {
		const failures: [string, RegExp][] = [
			["process.exit(1);", /\(layout\)/],
			[
				'writeFileSync(arg("-o"), "<svg/>"); process.exit(0);',
				/no group title for vercel/,
			],
		];
		for (const [layout, message] of failures) {
			const dir = mkdtempSync(join(work, "titles-fail-"));
			const stub = titleStub(dir, layout, "process.exit(0);");
			const diagram = join(dir, "x.mmd");
			writeFileSync(diagram, TITLE_DIAGRAM);
			const result = spawnSync(
				"node",
				[RENDER, diagram, "--no-fetch", "--portable"],
				{
					encoding: "utf8",
					env: { ...process.env, MMDC: stub },
				},
			);
			assert.equal(result.status, 1);
			assert.match(result.stderr, message);
			assert.equal(
				existsSync(join(dir, "x.png")) ||
					existsSync(join(dir, "x.portable.md")),
				false,
			);
		}
	},
);

it("portableMarkdown writes a themeCSS that mermaid accepts from a diagram: no <, > or url(data:", () => {
	const logos = new Map([
		["vercel", { uri: "data:image/svg+xml;base64,PHN2Zy8+", size: 26 }],
	]);
	const titleCss = `${titleLogoCss(["vercel"], logos)}\n${groupLayoutCss(CLUSTERS).css}`;
	const diagram =
		"flowchart LR\n  subgraph vercel[Vercel]\n    a\n  end\n  style vercel fill:#f5f8ff\n";
	const css = themeCssOf(portableMarkdown(diagram, "x", titleCss));
	assert.ok(css.includes("translate(") && css.includes("::before"), css);
	// mermaid empties a diagram's themeCSS that holds any of these, and the diagram then loses every rule.
	assert.doesNotMatch(css, /[<>]|url\(data:/);
});

it("render.mjs stops with the fix when %% comments come before the frontmatter, which mermaid then fails to parse", () => {
	const dir = mkdtempSync(join(work, "frontmatter-"));
	const diagram = join(dir, "x.mmd");
	writeFileSync(
		diagram,
		"%% Source: a description\n---\ntitle: x\n---\nflowchart LR\n  a --> b\n",
	);
	const result = spawnSync("node", [RENDER, diagram, "--no-fetch"], {
		encoding: "utf8",
		env: { ...process.env, MMDC: join(dir, "missing-mmdc") },
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /frontmatter .*first line/);
	assert.match(result.stderr, /below the diagram type line/);
});

const b64 = (text: string) => Buffer.from(text).toString("base64");
const PADDED_TILE = b64(
	'<svg xmlns="http://www.w3.org/2000/svg" width="60" height="115" viewBox="0 -55 60 115"></svg>',
);
const imageNode = (id: string, x: number, y: number) =>
	`<g class="image-shape default" id="my-svg-flowchart-${id}-0" transform="translate(${x}, ${y})">` +
	`<g class="label" style="" transform="translate(-82,44)"><rect/><foreignObject width="164" height="54"></foreignObject></g>` +
	`<image href="data:image/svg+xml;base64,${PADDED_TILE}" width="72" height="138" preserveAspectRatio="none" transform="translate(-36,-102)"/></g>`;
const FRAMED = [
	'<svg id="my-svg"><g class="clusters">',
	'<g class="cluster" id="my-svg-vercel"><rect style="" x="318" y="12" width="212" height="279"/>',
	'<g class="cluster-label" transform="translate(384, 12)"><foreignObject width="80" height="26"></foreignObject></g></g>',
	'<g class="cluster" id="my-svg-other"><rect style="" x="600" y="12" width="200" height="279"/>',
	'<g class="cluster-label" transform="translate(650, 12)"><foreignObject width="80" height="26"></foreignObject></g></g>',
	'</g><g class="nodes">',
	imageNode("app", 424, 165),
	imageNode("neon", 700, 165),
	'</g><text x="400" y="-25" class="flowchartTitleText">t</text></svg>',
].join("");

it("groupLayoutCss cuts a frame back to its title and 24 px above its topmost tile, moving the title along", () => {
	const { css } = groupLayoutCss(FRAMED);
	// The tile starts 55/115 of the way down its 138 px image, at 63 + 66 = 129; the title box is 26 px tall, 6 px down.
	assert.ok(
		css.includes(
			".cluster[id$='-vercel'] rect[x] { transform-box: fill-box; transform-origin: 0 0; transform: translateY(61px) scaleY(0.767); vector-effect: non-scaling-stroke; }",
		),
		css,
	);
	assert.ok(
		css.includes(
			".cluster[id$='-vercel'] .cluster-label [height] { transform: translate(-54px, 67px); }",
		),
		css,
	);
	assert.ok(
		css.includes(".flowchartTitleText { transform: translateY(61px); }"),
		css,
	);
});

it("groupLayoutCss leaves the frame of a group holding a node it cannot measure, and the diagram title", () => {
	const plain = FRAMED.replace(
		imageNode("app", 424, 165),
		'<g class="node default" id="my-svg-flowchart-app-0" transform="translate(424, 165)"></g>',
	);
	const { css } = groupLayoutCss(plain);
	assert.ok(
		css.includes(".cluster[id$='-vercel'] rect[x] { transform: none; }"),
		css,
	);
	assert.ok(!css.includes("flowchartTitleText"), css);
});

const edgePath = (id: string, points: number[][]) =>
	`<path d="M0,0" id="my-svg-${id}" class="flowchart-link" data-id="${id}" data-points="${b64(JSON.stringify(points.map(([x, y]) => ({ x, y }))))}"/>`;

it("countCrossings counts a crossing once, with merged edges on one line, and not where edges only meet", () => {
	const svg = [
		"<svg>",
		edgePath("L_a_c_0", [
			[0, 50],
			[100, 50],
			[200, 50],
		]),
		edgePath("L_b_c_0", [
			[0, 80],
			[80, 80],
			[80, 50],
			[100, 50],
			[200, 50],
		]),
		edgePath("L_d_e_0", [
			[150, 0],
			[150, 100],
		]),
		edgePath("L_f_g_0", [
			[50, 0],
			[50, 50],
		]),
		"</svg>",
	].join("");
	const crossings = countCrossings(svg);
	assert.deepEqual(crossings, [
		{ x: 150, y: 50, lines: [["L_a_c_0", "L_b_c_0"], ["L_d_e_0"]] },
	]);
	assert.equal(
		crossingReport(
			"x.mmd",
			crossings,
			"flowchart LR\n  a --> c\n  b --> c\n  d --> e\n",
		),
		"     x.mmd: 1 edge crossing: a → c + b → c × d → e",
	);
	assert.equal(crossingReport("x.mmd", [], ""), "     x.mmd: 0 edge crossings");
});

it("portableMarkdown inverts labels on the page in a dark color scheme, and not those on a filled group", () => {
	const css = themeCssOf(portableMarkdown(`${GROUPED}  neon --> other\n`, "x"));
	const dark = css.slice(css.indexOf("@media (prefers-color-scheme: dark) {"));
	assert.ok(
		dark.includes(
			".edgeLabel .labelBkg, .image-shape .labelBkg { filter: invert(0.94) hue-rotate(180deg); }",
		),
		dark,
	);
	assert.ok(
		dark.includes(
			".image-shape[id*='flowchart-next-'] .labelBkg { filter: none; }",
		),
		dark,
	);
	assert.ok(
		dark.includes(
			".edgeLabel [data-id='L_next_hono_0'] .labelBkg { filter: none; }",
		),
		dark,
	);
	assert.ok(!dark.includes("L_hono_neon_0"), dark);
});

it("countCrossings skips an overlap within 3 px of a bend, and crossingReport names state and ER edges", () => {
	const start = [
		"<svg>",
		edgePath("edge0", [
			[914, 140],
			[914, 225],
			[490, 225],
		]),
		edgePath("edge1", [
			[912, 140],
			[912, 185],
			[1284, 185],
		]),
		"</svg>",
	].join("");
	assert.deepEqual(countCrossings(start), []);
	const crossings = [
		{ lines: [["edge1"], ["id_entity-users-0_entity-likes-3_3"]] },
	];
	const state =
		"stateDiagram-v2\n  [*] --> active : verified\n  [*] --> pending : requested\n";
	assert.equal(
		crossingReport("x.mmd", crossings, state),
		"     x.mmd: 1 edge crossing: [*] → pending × users — likes",
	);
});

it("groupLayoutCss cuts inner groups first and keeps an outer frame above the inner titles", () => {
	const nested = FRAMED.replace(
		'<g class="cluster" id="my-svg-other"><rect style="" x="600" y="12" width="200" height="279"/>',
		'<g class="cluster" id="my-svg-other"><rect style="" x="300" y="-40" width="260" height="340"/>',
	).replace(
		'<g class="cluster-label" transform="translate(650, 12)">',
		'<g class="cluster-label" transform="translate(350, -40)">',
	);
	const { css } = groupLayoutCss(nested);
	// vercel's frame moves to 12 + 61 = 73; other's goes 24 + 26 + 6 px above that, to 17, from -40.
	assert.ok(
		css.includes(
			".cluster[id$='-other'] rect[x] { transform-box: fill-box; transform-origin: 0 0; transform: translateY(57px)",
		),
		css,
	);
});

it("groupLayoutCss keeps a frame's top where an edge passes through it between two points outside", () => {
	const crossed = FRAMED.replace(
		"</g><text",
		`${edgePath("L_x_y_0", [
			[200, 90],
			[560, 90],
		])}</g><text`,
	);
	const { css } = groupLayoutCss(crossed);
	// The edge runs at y = 90 across the frame, so the frame keeps 24 + 26 + 6 px above it: 90 - 56 = 34.
	assert.ok(
		css.includes(
			".cluster[id$='-vercel'] rect[x] { transform-box: fill-box; transform-origin: 0 0; transform: translateY(22px)",
		),
		css,
	);
});

it("countCrossings counts a crossing at a point mermaid lists on a straight run", () => {
	const svg = [
		"<svg>",
		edgePath("L_a_b_0", [
			[0, 165],
			[176, 165],
			[300, 165],
		]),
		edgePath("L_c_d_0", [
			[176, 100],
			[176, 200],
		]),
		edgePath("L_e_f_0", [
			[178, 100],
			[178, 200],
		]),
		"</svg>",
	].join("");
	assert.equal(countCrossings(svg).length, 2);
});

it("groupLayoutCss leaves a frame whose title mermaid drew without a box, whose height it cannot read", () => {
	const unboxed = FRAMED.replace(
		'<g class="cluster-label" transform="translate(384, 12)"><foreignObject width="80" height="26"></foreignObject></g>',
		'<g class="cluster-label" transform="translate(384, 12)"><text>Vercel</text></g>',
	);
	assert.ok(
		groupLayoutCss(unboxed).css.includes(
			".cluster[id$='-vercel'] rect[x] { transform: none; }",
		),
	);
});
