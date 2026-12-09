// client-collection-control.md「送信の実物の回帰test」の組み合わせ。CIのtestと、実物のagentで回すscriptが同じ一覧を使う。
// 後の単位（転送口、構成、plugin）は、ここへ行を足し、`expects`へ検査する送信の種類を足す。

export type ScenarioContext = {
	workspaceId: string;
	// 許可したrepositoryのProjectのid。
	projectId: string;
	// 許可したrepository（正規化した名前）。
	repository: string;
};

export type EgressScenario = {
	name: string;
	// `~/.harnessforce/config.json`の内容。
	config(context: ScenarioContext): Record<string, unknown>;
	// sessionを起動するrepository。`disallowed`はProjectに割り当てていないrepository。
	location: "allowed" | "disallowed";
	// `harnessforce login`は構成を選ばない端末へ何も書かない。trueの組み合わせは`preset: "team"`を足してloginし、agentの設定と鍵まで
	// 書かせた後、loginが書いた`config.json`から`preset`と`preset_version`だけを消す。ほかの値（`mcp`を含む）は`config`のままである。
	dropsPresetAfterLogin?: true;
	expects: {
		// hookのHTTP（session registration、作業位置）とテレメトリのkeyが出るか。
		isSessionSent: boolean;
		// config snapshotと利用の要約が出るか。
		isConfigAndUsageSent: boolean;
	};
};

const chosen = (context: ScenarioContext, extra: Record<string, unknown>) => ({
	format_version: 1,
	agents: ["claude_code", "codex"],
	include_projects: { [context.workspaceId]: [context.projectId] },
	// 構成が決めるMCP server（client-collection-control.md「構成」）。
	mcp: extra.preset === "team",
	...extra,
});

export const EGRESS_SCENARIOS: readonly EgressScenario[] = [
	{
		name: "metadata",
		config: (context) =>
			chosen(context, {
				preset: "metadata",
				send_content: false,
				require_link: true,
				omit_config_and_usage: true,
				links: {
					[context.repository]: {
						workspace_id: context.workspaceId,
						project_id: context.projectId,
					},
				},
			}),
		location: "allowed",
		expects: { isSessionSent: true, isConfigAndUsageSent: false },
	},
	{
		name: "team",
		config: (context) =>
			chosen(context, {
				preset: "team",
				send_content: true,
				require_link: false,
				omit_config_and_usage: false,
			}),
		location: "allowed",
		expects: { isSessionSent: true, isConfigAndUsageSent: true },
	},
	{
		name: "repository that is not allowed",
		config: (context) =>
			chosen(context, {
				preset: "team",
				send_content: true,
				require_link: false,
				omit_config_and_usage: false,
			}),
		location: "disallowed",
		expects: { isSessionSent: false, isConfigAndUsageSent: false },
	},
	{
		name: "send_content off",
		config: (context) =>
			chosen(context, {
				preset: "team",
				send_content: false,
				require_link: false,
				omit_config_and_usage: false,
			}),
		location: "allowed",
		expects: { isSessionSent: true, isConfigAndUsageSent: true },
	},
	{
		name: "require_link without a link",
		config: (context) =>
			chosen(context, {
				preset: "team",
				send_content: true,
				require_link: true,
				omit_config_and_usage: false,
			}),
		location: "allowed",
		expects: { isSessionSent: false, isConfigAndUsageSent: false },
	},
	{
		name: "omit_config_and_usage on",
		config: (context) =>
			chosen(context, {
				preset: "team",
				send_content: true,
				require_link: false,
				omit_config_and_usage: true,
			}),
		location: "allowed",
		expects: { isSessionSent: true, isConfigAndUsageSent: false },
	},
	{
		// 構成を選んでいない端末は何も送らない。ほかの選択はすべて送る側にして、構成の有無だけで止まることを確かめる。
		name: "device that has not chosen a preset",
		config: (context) =>
			chosen(context, {
				send_content: true,
				require_link: false,
				omit_config_and_usage: false,
			}),
		location: "allowed",
		dropsPresetAfterLogin: true,
		expects: { isSessionSent: false, isConfigAndUsageSent: false },
	},
	{
		// この仕様より前のloginをした端末を更新した後の`config.json`（CLIの移行が書く形）。
		name: "device from before this spec, after the update",
		config: (context) => ({
			format_version: 1,
			send_content: true,
			agents: ["claude_code", "codex"],
			include_projects: { [context.workspaceId]: "all" },
			require_link: false,
			omit_config_and_usage: false,
			session_context: "full",
			mcp: true,
			legacy_defaults: [
				"send_content",
				"agents",
				"include_projects",
				"require_link",
				"omit_config_and_usage",
				"session_context",
				"mcp",
			],
		}),
		location: "allowed",
		expects: { isSessionSent: true, isConfigAndUsageSent: true },
	},
];
