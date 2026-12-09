// client-collection-control.md「転送口が送る属性」: 転送口は、この一覧にある属性だけをHarnessforceへ送る。
// 一覧に無い属性は捨て、一覧に無いlogsのevent、tracesのspanとspan event、metricsのmetricはrecordごと捨てる。
// このfileが正であり、転送口、送信の回帰test、npm package（本体repositoryの契約testが読む）が同じ値を使う。
//
// 一覧に置くのは、serverがCodexのrecordから読む属性だけである。足すときは、serverのどの読み取りが使うかを
// 下の根拠に書き、本文を含みうる属性は「本文」か「値を置き換える」にする。識別子とpath（`user.email`、
// `user.account_id`、`host.name`、spanの`cwd`など）は置かない。

/** その端末が送る本文の区分。 */
export type ContentChoice = { prompts: boolean; modelAndTools: boolean };

export const REPLACED_VALUE = "[removed]";

/**
 * `send`は値をそのまま送る。`replace`は値を`REPLACED_VALUE`に置き換えて欄を残す。
 * `content`はその区分を送る端末でだけ値をそのまま送り、そうでなければ属性ごと捨てる。
 */
export type AttributeHandling =
	| "send"
	| "replace"
	| { content: keyof ContentChoice };

export type AttributeRules = { [attribute: string]: AttributeHandling };

/** 名前が決まらないspanを、属性を持つことで選ぶ規則。`required`の属性をすべて持つspanに当たる。 */
type SpanAttributeMatch = {
	required: string[];
	attributes: AttributeRules;
};

export type ForwardAttributes = {
	logs: {
		resource: AttributeRules;
		/** 鍵は属性`event.name`の値。 */
		events: { [eventName: string]: AttributeRules };
	};
	traces: {
		resource: AttributeRules;
		/** 鍵はspan名。`spansByAttributes`より先に当てる。 */
		spans: { [spanName: string]: AttributeRules };
		spansByAttributes: SpanAttributeMatch[];
		/** 鍵はspan eventの名前（空なら属性`event.name`の値）。 */
		spanEvents: { [eventName: string]: AttributeRules };
	};
	metrics: {
		resource: AttributeRules;
		/** 鍵はmetric名。属性はdata pointの属性。 */
		metrics: { [metricName: string]: AttributeRules };
	};
};

// telemetry-store.md「`logs`の`service`」「Session」: `service.name`はCodexのmapperの選択と`service`の列、
// `service.version`は`service_version`の列とSessionの`agent_version`が読む。`env`、`host.name`、`os`、`os_version`は
// 読む所が無い。
const RESOURCE: AttributeRules = {
	"service.name": "send",
	"service.version": "send",
};

// telemetry-store.md「Session」: `event.name`は`logs`の`event_name`の列、`conversation.id`はsession IDになる。
const LOG_EVENT: AttributeRules = {
	"event.name": "send",
	"conversation.id": "send",
};

export const FORWARD_ATTRIBUTES: ForwardAttributes = {
	logs: {
		resource: RESOURCE,
		events: {
			// telemetry-pipeline.md「本文データとして保存するもの」: `prompt`は指示本文。
			// telemetry-store.md「`logs`の属性の列」: `prompt_length`、`model`。
			"codex.user_prompt": {
				...LOG_EVENT,
				model: "send",
				prompt_length: "send",
				prompt: { content: "prompts" },
			},
			// telemetry-pipeline.md「本文データ」: `response`はモデルとツールの本文。web-procedures.mdの`session.timeline`が会話に並べる。
			"codex.agent_response": {
				...LOG_EVENT,
				model: "send",
				response: { content: "modelAndTools" },
			},
			// telemetry-pipeline.md「本文データ」: `rationale`はモデルとツールの本文。
			"codex.guardian_assessment": {
				...LOG_EVENT,
				rationale: { content: "modelAndTools" },
			},
			// telemetry-store.md「Session」のAPIリクエスト数とAPIエラー数、「`logs`の属性の列」の`is_api_error`、`model`、
			// `duration_ms`、`attempt`。`error.message`はAPIのerrorの文で本文を含みうるため、空でないことだけを残す。
			"codex.api_request": {
				...LOG_EVENT,
				model: "send",
				duration_ms: "send",
				attempt: "send",
				"http.response.status_code": "send",
				"error.message": "replace",
			},
			// telemetry-store.md「Session」: `success`が`"false"`の行をAPIエラーに数える。APIエラーの判定はこのeventでは
			// `success`だけを読むため、`error.message`は置かない。
			"codex.websocket_request": {
				...LOG_EVENT,
				model: "send",
				duration_ms: "send",
				success: "send",
			},
			// telemetry-store.md「Session」のmodel、token数、costの推定: `event.kind`が`response.completed`の行の
			// `model`、`input_token_count`、`cached_token_count`、`output_token_count`を読む。
			// `cache_write_token_count`と`reasoning_token_count`は数えないと決めているため置かない。
			"codex.sse_event": {
				...LOG_EVENT,
				model: "send",
				"event.kind": "send",
				duration_ms: "send",
				input_token_count: "send",
				cached_token_count: "send",
				output_token_count: "send",
			},
			// telemetry-store.md「Session」のtool呼び出し数と失敗数、「Harnessの集計」の`mcp_server`、
			// 「`logs`の属性の列」の`tool_name`、`success`、`duration_ms`。`arguments`と`output`はCodexの設定で
			// 止められない本文であり、本文の扱いにして、送らない端末からもtool名、時間、成否を送れるようにする。
			"codex.tool_result": {
				...LOG_EVENT,
				model: "send",
				tool_name: "send",
				duration_ms: "send",
				success: "send",
				mcp_server: "send",
				arguments: { content: "modelAndTools" },
				output: { content: "modelAndTools" },
			},
			// telemetry-store.md「`logs`の属性の列」の`tool_name`、`decision`、`source`（許可の判定と出どころ）。
			"codex.tool_decision": {
				...LOG_EVENT,
				model: "send",
				tool_name: "send",
				decision: "send",
				source: "send",
			},
			// telemetry-store.md「Session」: costは`usage.estimated_usd`の合計。
			"codex.turn_cost": {
				...LOG_EVENT,
				"usage.estimated_usd": "send",
			},
			// telemetry-store.md「Harnessの集計」、operations.md「構成の棚卸し」: `turn.id`、`skill.name`、`skill.plugin_id`の
			// 組で重複を除いて数える。
			"codex.skill_invocation": {
				...LOG_EVENT,
				"turn.id": "send",
				"skill.name": "send",
				"skill.scope": "send",
				"skill.plugin_id": "send",
				"skill.invocation_type": "send",
				// Sessionの会話の読み取りは全eventの行から`model`を読み、Codexはこのeventに`model`を付ける
				// （agent-telemetry.md「event」の`codex.skill_invocation`）。
				model: "send",
			},
			// telemetry-store.md「Session」: serverは属性を読まないeventもSessionを構成する行として読み、開始の時刻を取る。
			// 会話の開始の設定（`mcp_servers`、`sandbox_policy`など）は読む所が無いため置かない。
			"codex.conversation_starts": LOG_EVENT,
		},
	},
	traces: {
		resource: RESOURCE,
		// telemetry-pipeline.md「Codexのspanの絞り込み」でingestが残すspanと、その規則が読むspanだけを置く。
		// ingestが除くspan（fileの読み取りなどの内訳）は、端末からも送らない。
		spans: {
			// telemetry-store.md「spanの種類」: Interactionの行。modelは属性`model`。
			"session_task.turn": { model: "send" },
			"codex.sampling": { "conversation.id": "send" },
			"codex.tool_blocking": { "conversation.id": "send" },
			"codex.compaction": { "conversation.id": "send" },
			// 残すかどうかの判定（`SessionEnd`でないこと）とHookの行の名前が`hook.event_name`を読む。
			"codex.hooks.command": { "hook.event_name": "send" },
			// token数のspanは`model`を持たず、ingestが同じexportの祖先を`parentSpanId`で辿って最も近い`model`を写す。
			// agent-telemetry.md「traces」の親子の順（`try_run_sampling_request`、`receiving_stream`、`handle_responses`）で
			// 辿れるように、間のspanを属性なしで送る。`cwd`を持つ`run_sampling_request`は置かない。
			try_run_sampling_request: { model: "send" },
			receiving_stream: {},
		},
		// 次の2つは、ingestが名前でなく属性で選ぶ。toolの実行のspanの名前はtool名で、一覧に並べきれない。
		spansByAttributes: [
			// modelの1回の応答のtoken数（Codexでは`handle_responses`）。telemetry-store.md「spanの種類」のLLMの行。
			{
				required: ["gen_ai.usage.input_tokens"],
				attributes: {
					"gen_ai.usage.input_tokens": "send",
					"gen_ai.usage.cache_read.input_tokens": "send",
					"gen_ai.usage.output_tokens": "send",
					model: "send",
					"conversation.id": "send",
				},
			},
			// 1回のtoolの実行。telemetry-store.md「spanの種類」のToolの行で、名前は`tool_name`。
			{
				required: ["tool_name", "codex.tool.phase"],
				attributes: {
					tool_name: "send",
					"codex.tool.phase": "send",
					"conversation.id": "send",
				},
			},
		],
		// telemetry-store.md「spanの種類」: Codexのspan eventはlogsのeventの写しで、Sessionの指標もHarnessの集計も
		// logsの行だけを数える。serverが属性を読むspan eventが無いため、どれも送らない。
		spanEvents: {},
	},
	metrics: {
		resource: RESOURCE,
		metrics: {
			// telemetry-store.md「Session」: session IDを持つ行としてSessionを導出するのは`codex.turn.cost_microusd`の点だけ。
			// `turn.id`は、ターンごとの点を同じ系列（「`metric_points`の系列とtemporality」の`attributes_hash`）へ
			// 畳ませないために残す。
			"codex.turn.cost_microusd": {
				"conversation.id": "send",
				"turn.id": "send",
			},
		},
	},
};
