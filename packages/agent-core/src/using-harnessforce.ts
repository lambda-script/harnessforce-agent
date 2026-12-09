/// <reference path="./raw.d.ts" />
// 正本はpluginのSKILL.mdとlinking.md。buildでhookのbundleとCLIのbundleの両方へ同じ本文を埋め込み、実行時にfileを読まない。
// 同じfileを別のpackageへ複製しないため、pluginのskillの正本を相対pathで読む。
// biome-ignore lint/style/noRestrictedImports: linking.mdはpluginのskillの正本である。
import linking from "../../../plugins/harnessforce/skills/using-harnessforce/linking.md?raw";
// biome-ignore lint/style/noRestrictedImports: SKILL.mdはpluginのskillの正本である。
import skill from "../../../plugins/harnessforce/skills/using-harnessforce/SKILL.md?raw";

// checkoutの改行（Windowsの CRLF）によらず、同じ本文にする。
const normalized = (text: string) => text.replace(/\r\n/g, "\n");

// frontmatterを除いた本文。
export const usingHarnessforceBody = normalized(skill)
	.replace(/^---\n[\s\S]*?\n---\n+/, "")
	.trimEnd();

// client-collection-control.md「session contextの量」: `minimal`が注入するIssueへの紐付けの道案内。
export const linkingGuide = normalized(linking).trimEnd();
