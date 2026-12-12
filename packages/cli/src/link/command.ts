import { readManagedEnv } from "@harnessforce/agent-core/managed";
import { countHeldItems } from "../allow/attribution.js";
import { repositoryNameOf } from "../allow/choices.js";
import { EXIT_NOT_ALLOWED } from "../allow/command.js";
import type { Decision } from "../allow/decide.js";
import { type AllowDeps, reapplyHeld } from "../allow/engine.js";
import { explain } from "../allow/messages.js";
import { refreshCopies } from "../allow/refresh.js";
import {
	decideRepository,
	type Identified,
	identifyRepository,
	loggedInWorkspaceIds,
	readAllowState,
} from "../allow/state.js";
import { pinnedWorkspaceOf, readManagedFile } from "../config/managed-file.js";
import { fetchOnboarding, type Onboarding } from "../import/read-api.js";
import type { Ask } from "../login/choices.js";
import { localeOf } from "../shared/locale.js";
import { runUntilStop, stopWith } from "../shared/stop.js";
import { printable } from "../shared/terminal.js";
import { workspaceCall } from "./api-session.js";
import {
	createProject,
	type LinkOutcome,
	listProjects,
	type ProjectRef,
	type RepositoryStatus,
	readRepositoryStatus,
	requestAssignment,
	setRepositoryProject,
} from "./read-api.js";
import { type LinkWrite, recordLink, removeLink } from "./records.js";

// client-collection-control.md「repositoryの紐付け」: 今いるrepositoryを送れる状態にするまでの、serverと端末の設定を
// CLIから1回で終える。Webの画面へ行くのは、GitHubでの承認が要る場合の1回だけとする。

export type LinkArgs = {
	project: string | undefined;
	workspace: string | undefined;
	yes: boolean;
	createProject: string | undefined;
	// 正規化した名前（`github.com/<owner>/<name>`）。
	repository: string | undefined;
	remove: boolean;
};

const VALUE_FLAGS = {
	"--project": "project",
	"--workspace": "workspace",
	"--create-project": "createProject",
	"--repository": "repository",
} as const;

export function parseLinkArgs(
	args: readonly string[],
): LinkArgs | { error: string } {
	const parsed: LinkArgs = {
		project: undefined,
		workspace: undefined,
		yes: false,
		createProject: undefined,
		repository: undefined,
		remove: false,
	};
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--yes" || arg === "--remove") {
			const key = arg === "--yes" ? "yes" : "remove";
			if (parsed[key]) return { error: `"${arg}" was given more than once` };
			parsed[key] = true;
			continue;
		}
		if (!Object.hasOwn(VALUE_FLAGS, arg))
			return {
				error: arg.startsWith("-")
					? `unknown option "${arg}"`
					: `unexpected argument "${arg}"`,
			};
		const key = VALUE_FLAGS[arg as keyof typeof VALUE_FLAGS];
		const value = args[i + 1];
		if (value === undefined || value.startsWith("--"))
			return { error: `"${arg}" needs a value` };
		if (parsed[key] !== undefined)
			return { error: `"${arg}" was given more than once` };
		parsed[key] = value;
		i += 1;
	}
	if (parsed.remove) {
		const extra = [
			parsed.project && "--project",
			parsed.workspace && "--workspace",
			parsed.createProject && "--create-project",
			parsed.yes && "--yes",
		].find(Boolean);
		if (extra) return { error: `"--remove" does not take "${extra}"` };
	}
	if (parsed.createProject !== undefined && parsed.createProject.trim() === "")
		return { error: '"--create-project" needs a name' };
	if (parsed.repository === undefined) return parsed;
	// `--repository`はGitHubのrepositoryを指す引数である。他の値は引数の誤りとして、何も読まずに止める。
	const repository = repositoryNameOf(parsed.repository);
	if (repository === undefined || !repository.startsWith("github.com/"))
		return {
			error: `"--repository" needs a GitHub repository as <owner>/<name>, not "${printable(parsed.repository)}"`,
		};
	return { ...parsed, repository };
}

export type LinkDeps = AllowDeps & {
	cwd: string;
	managedDir: string;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	ask: Ask | undefined;
	openBrowser: (url: string) => Promise<boolean>;
	// `harnessforce login`の認証を行う。終了コードを返す。
	login: () => Promise<number>;
};

// 「repositoryの紐付け」: 待つ間の上限。超えたら送らずに終え、同じcommandを示す。
export const LINK_WAIT_LIMIT_MS = 10 * 60 * 1000;
// 取り込みの完了を確かめる間隔。4本の要求はRead APIの書き込みの枠（1分に60）で数えるため、1分に12回に抑える。
export const LINK_POLL_MS = 5_000;

const MESSAGES = {
	notLoggedIn:
		"You are not logged in to Harnessforce. Run `harnessforce login`, then `harnessforce link`",
	expired: "Your login has expired. Run `harnessforce login`",
	failed:
		"Could not reach Harnessforce. Check the connection and run `harnessforce link` again",
	organizationManaged:
		"This machine sends with a Workspace key your organization distributed, so the repositories it sends are decided by your organization, not by `harnessforce link`",
	unreadableConfig:
		"Could not record the link because ~/.harnessforce/config.json cannot be read or its links are not in the expected form. Fix or remove the file, then run `harnessforce link` again",
	busyConfig:
		"Could not record the link because another Harnessforce command is writing ~/.harnessforce/config.json. Run `harnessforce link` again",
	writeFailed:
		"Could not record the link in ~/.harnessforce/config.json. Run `harnessforce link` again",
	viewer:
		"The Viewer role cannot send sessions, so this repository cannot be linked. Ask an Owner or Admin to change your role",
	chooseWorkspace:
		"More than one Workspace you are logged in to could own this repository. Choose one with `--workspace <id>`",
	chooseProject:
		"Choose a Project with `--project <key>`, or create one with `--create-project <name>`",
	invalidProjectKey:
		"The Project key could not be made from the name. Give the key with `--project <KEY>` (2 to 10 capital letters and digits, starting with a letter)",
	projectExists:
		"A Project with that key already exists. Give another key with `--project <KEY>`, or choose the existing Project with `--project`",
	projectForbidden:
		"Your role cannot create a Project in this Workspace. Choose an existing Project with `--project <key>`",
	assignForbidden:
		"Your role cannot assign this repository. Run `harnessforce link` again to send a request to an Owner or Admin",
	requestForbidden:
		"Your role cannot request an assignment in this Workspace. Ask an Owner or Admin",
	changedMeanwhile:
		"The repository changed in Harnessforce while linking. Run `harnessforce link` again",
	chooseFork:
		"Run `harnessforce link --yes` to assign this fork, or point `origin` at the upstream repository and run `harnessforce link` again",
} as const;

type WorkspaceApi = {
	workspaceId: string;
	call: <T>(
		request: (base: URL, accessToken: string) => Promise<LinkOutcome<T>>,
	) => Promise<LinkOutcome<T>>;
	onboarding: () => Promise<Onboarding | undefined>;
};

// Workspaceの`harnessforce login`のApiTokenで呼ぶ。ApiTokenが無い、期限切れならloginを求めて止める。
async function workspaceApi(
	workspaceId: string,
	deps: LinkDeps,
): Promise<WorkspaceApi | undefined> {
	const base = await workspaceCall(workspaceId, deps);
	if (!base) return undefined;
	const call: WorkspaceApi["call"] = async (request) => {
		const outcome = await base(request);
		if (outcome.kind === "missing") return stopWith(MESSAGES.notLoggedIn);
		if (outcome.kind === "expired") return stopWith(MESSAGES.expired);
		return outcome;
	};
	return {
		workspaceId,
		call,
		onboarding: async () => {
			const outcome = await call(async (base, accessToken) => {
				const read = await fetchOnboarding(base, accessToken, deps.fetch);
				return read.kind === "ok"
					? read
					: { kind: read.kind === "unauthorized" ? "unauthorized" : "failed" };
			});
			return outcome.kind === "ok" ? outcome.value : undefined;
		},
	};
}

// `github.com/<owner>/<name>`の`<owner>/<name>`。
const shortName = (repository: string) =>
	repository.split("/").slice(1).join("/");

type Target = { repository: string; identified: Identified; isHere: boolean };

async function targetOf(
	args: LinkArgs,
	deps: LinkDeps,
): Promise<Target | Decision> {
	if (args.repository !== undefined) {
		const { repository } = args;
		return {
			repository,
			identified: { repository, upstream: undefined },
			isHere: false,
		};
	}
	const identified = await identifyRepository(deps.cwd, deps.git);
	const { repository } = identified;
	if (repository === undefined || !repository.startsWith("github.com/"))
		return {
			result: "unidentified",
			workspaceId: undefined,
			project: undefined,
			repository,
		};
	return { repository, identified, isHere: true };
}

// 判定の表のとおりの1行（`harnessforce check`と同じ関数）。
// client-collection-control.md「sessionの単位」「Claude Code」: 判定はsessionとagentのprocessの開始時に1回だけ行う。
// 紐付けたrepositoryだけを送る端末では、紐付けの前に始めたsessionとagentのprocessは紐付けた後も送らない。
const RESTART_LINE =
	"Sessions and agent processes that started before this link are not sent. Restart Claude Code and Codex in this repository to send from it";

async function checkLines(
	target: Target,
	deps: LinkDeps,
	isLinked: boolean,
): Promise<string[]> {
	const state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	const decision = decideRepository(state, target.identified, {
		agent: undefined,
		isClientUnsupported: deps.isClientUnsupported,
		nowMs: deps.now(),
	});
	const { reason, nextCommand } = explain(decision);
	const next = nextCommand ? ` Run \`${nextCommand}\`` : "";
	return [
		`harnessforce check: ${decision.result}: ${reason}.${next}`,
		...(isLinked && decision.result === "send" && state.choices.requireLink
			? [RESTART_LINE]
			: []),
	];
}

function writeFailure(write: LinkWrite): never {
	if (write === "busy") return stopWith(MESSAGES.busyConfig);
	if (write === "writeFailed") return stopWith(MESSAGES.writeFailed);
	return stopWith(MESSAGES.unreadableConfig);
}

async function remove(target: Target, deps: LinkDeps): Promise<number> {
	const removed = await removeLink(deps.homeDir, target.repository);
	if (removed === "absent")
		deps.stdout(`${shortName(target.repository)} was not linked\n`);
	else if (removed !== "ok") writeFailure(removed);
	else deps.stdout(`Removed the link of ${shortName(target.repository)}\n`);
	deps.stdout(`${(await checkLines(target, deps, false)).join("\n")}\n`);
	return 0;
}

type Candidate = {
	api: WorkspaceApi;
	status: LinkOutcome<RepositoryStatus>;
	onboarding: Onboarding | undefined;
};

async function readCandidate(
	workspaceId: string,
	repository: string,
	deps: LinkDeps,
): Promise<Candidate | undefined> {
	const api = await workspaceApi(workspaceId, deps);
	if (!api) return undefined;
	const status = await api.call((base, accessToken) =>
		readRepositoryStatus(base, shortName(repository), accessToken, deps.fetch),
	);
	return { api, status, onboarding: await api.onboarding() };
}

const workspaceLabel = (candidate: Candidate) =>
	candidate.onboarding
		? `${printable(candidate.onboarding.workspace_name)} (${printable(candidate.api.workspaceId)})`
		: printable(candidate.api.workspaceId);

const ASK_LIMIT = 3;

async function askUntil<T>(
	ask: Ask,
	question: string,
	answerOf: (answer: string) => T | undefined,
): Promise<T | undefined> {
	for (let i = 0; i < ASK_LIMIT; i += 1) {
		const answer = await ask(question);
		if (answer === undefined) return undefined;
		const chosen = answerOf(answer.trim());
		if (chosen !== undefined) return chosen;
	}
	return undefined;
}

// login済みのWorkspaceが2つ以上あり、そのrepositoryを持つWorkspaceが1つに決まらなければ、一覧から選ばせる。
async function chooseWorkspace(
	candidates: readonly Candidate[],
	// 問い合わせたすべてのWorkspaceを読めたか。読めなかったWorkspaceを持っていないとは言えないため、自動では選ばない。
	isEveryRead: boolean,
	deps: LinkDeps,
): Promise<Candidate> {
	const [only] = candidates;
	if (isEveryRead && candidates.length === 1 && only) return only;
	const imported = candidates.filter(
		(c) => c.status.kind === "ok" && c.status.value.isImported,
	);
	const [importedOnly] = imported;
	if (isEveryRead && imported.length === 1 && importedOnly) return importedOnly;
	const choices = imported.length > 1 ? imported : candidates;
	const list = choices
		.map((c, i) => `  ${i + 1}. ${workspaceLabel(c)}`)
		.join("\n");
	if (deps.ask === undefined)
		return stopWith(`${MESSAGES.chooseWorkspace}:\n${list}`);
	const chosen = await askUntil(
		deps.ask,
		`Which Workspace should this repository send to?\n${list}\nWorkspace (number): `,
		(answer) => choices[Number(answer) - 1],
	);
	return chosen ?? stopWith(MESSAGES.chooseWorkspace);
}

// 名前からProjectのkeyを作る（`^[A-Z][A-Z0-9]{1,9}$`）。作れなければundefined。
export function projectKeyOf(name: string): string | undefined {
	const key = name
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "")
		.replace(/^[0-9]+/, "")
		.slice(0, 10);
	return key.length >= 2 ? key : undefined;
}

const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,9}$/;

type ProjectPick =
	| { kind: "existing"; project: ProjectRef }
	| { kind: "create"; key: string; name: string };

function failed(outcome: LinkOutcome<unknown>): never {
	if (outcome.kind === "forbidden") return stopWith(MESSAGES.viewer);
	return stopWith(MESSAGES.failed);
}

// Projectを`--project`、`--create-project`、または一覧から選ぶ。Projectを作るのは、利用者が作ると選んだ場合だけである。
async function pickProject(
	args: LinkArgs,
	api: WorkspaceApi,
	status: RepositoryStatus,
	deps: LinkDeps,
	canCreate: boolean,
): Promise<ProjectPick> {
	if (args.createProject !== undefined) {
		const name = args.createProject.trim();
		const key = args.project ?? projectKeyOf(name);
		if (key === undefined || !PROJECT_KEY.test(key))
			return stopWith(MESSAGES.invalidProjectKey);
		return { kind: "create", key, name };
	}
	const listed = await api.call((base, accessToken) =>
		listProjects(base, accessToken, deps.fetch),
	);
	if (listed.kind !== "ok") return failed(listed);
	const projects = listed.value;
	if (args.project !== undefined) {
		const found = projects.find((p) => p.key === args.project);
		return found
			? { kind: "existing", project: found }
			: stopWith(
					`There is no Project "${printable(args.project)}" in this Workspace. ${MESSAGES.chooseProject}`,
				);
	}
	const defaultName = status.repository.split("/").at(-1) ?? "";
	const list = [
		...projects.map((p) => `  ${printable(p.key)}  ${printable(p.name)}`),
		...(canCreate ? [`  new  Create a new Project`] : []),
	].join("\n");
	if (deps.ask === undefined)
		return stopWith(
			`${MESSAGES.chooseProject}. Projects:\n${list || "  (none)"}`,
		);
	const waiting = status.pendingRequest
		? `A request to add it to Project ${printable(status.pendingRequest.project.key)} is waiting.\n`
		: "";
	const picked = await askUntil<ProjectPick | "new">(
		deps.ask,
		`${waiting}Which Project should ${shortName(status.repository)} belong to?\n${list}\nProject (key${canCreate ? ' or "new"' : ""}): `,
		(answer) => {
			if (canCreate && answer === "new") return "new";
			const found = projects.find((p) => p.key === answer);
			return found ? { kind: "existing", project: found } : undefined;
		},
	);
	if (picked === undefined) return stopWith(MESSAGES.chooseProject);
	if (picked !== "new") return picked;
	const name =
		(await deps.ask(`Name of the new Project [${defaultName}]: `))?.trim() ||
		defaultName;
	const suggested = projectKeyOf(name);
	const key =
		(
			await deps.ask(
				`Key of the new Project${suggested ? ` [${suggested}]` : ""}: `,
			)
		)?.trim() || suggested;
	if (key === undefined || !PROJECT_KEY.test(key))
		return stopWith(MESSAGES.invalidProjectKey);
	return { kind: "create", key, name };
}

async function resolveProject(
	pick: ProjectPick,
	api: WorkspaceApi,
	deps: LinkDeps,
): Promise<ProjectRef> {
	if (pick.kind === "existing") return pick.project;
	const created = await api.call((base, accessToken) =>
		createProject(
			base,
			{ key: pick.key, name: pick.name },
			accessToken,
			deps.fetch,
		),
	);
	if (created.kind === "ok") {
		deps.stdout(
			`Created Project ${printable(created.value.key)} (${printable(created.value.name)})\n`,
		);
		return created.value;
	}
	if (created.kind === "conflict") return stopWith(MESSAGES.projectExists);
	if (created.kind === "forbidden") return stopWith(MESSAGES.projectForbidden);
	return stopWith(MESSAGES.failed);
}

// 取り込まれていないrepository: 導入の画面を開き、取り込みの完了を待つ。上限を超えたらundefined。
async function waitForImport(
	api: WorkspaceApi,
	status: RepositoryStatus,
	deps: LinkDeps,
): Promise<RepositoryStatus | undefined> {
	const name = shortName(status.repository);
	deps.stdout(
		`${name} is not in this Workspace yet: the Harnessforce GitHub App has not imported it.\n`,
	);
	if (status.installUrl !== undefined) {
		const opened = await deps.openBrowser(status.installUrl).catch(() => false);
		deps.stdout(
			`${opened ? "Opened" : "Open"} this page to add it on GitHub (an organization owner may need to approve): ${status.installUrl}\n`,
		);
	}
	deps.stdout(
		"Waiting for the import (up to 10 minutes). Nothing is sent until it is done.\n",
	);
	const deadline = deps.now() + LINK_WAIT_LIMIT_MS;
	while (deps.now() < deadline) {
		await deps.sleep(LINK_POLL_MS);
		const read = await api.call((base, accessToken) =>
			readRepositoryStatus(base, name, accessToken, deps.fetch),
		);
		// 一時の失敗（rate limit、通信）は待ち続ける。
		if (read.kind === "ok" && read.value.isImported) return read.value;
		if (read.kind === "forbidden") return failed(read);
	}
	return undefined;
}

type Assigned = { projectId: string; requestId?: string; isConsented: boolean };

async function assignOrRequest(
	args: LinkArgs,
	candidate: Candidate,
	status: RepositoryStatus,
	deps: LinkDeps,
): Promise<Assigned> {
	const { api } = candidate;
	const { repositoryId } = status;
	const role = candidate.onboarding?.role;
	// ロールが読めなければ、割り当てるか依頼するかを決められない。
	if (repositoryId === undefined || role === undefined)
		return stopWith(MESSAGES.failed);
	const isAdmin = role === "owner" || role === "admin";
	const project = await resolveProject(
		await pickProject(args, api, status, deps, isAdmin),
		api,
		deps,
	);
	if (isAdmin) {
		const set = await api.call((base, accessToken) =>
			setRepositoryProject(
				base,
				repositoryId,
				project.id,
				accessToken,
				deps.fetch,
			),
		);
		if (set.kind === "forbidden") return stopWith(MESSAGES.assignForbidden);
		if (set.kind === "not_found") return stopWith(MESSAGES.changedMeanwhile);
		if (set.kind !== "ok") return stopWith(MESSAGES.failed);
		deps.stdout(
			`Assigned ${shortName(status.repository)} to Project ${printable(project.key)}\n`,
		);
		return { projectId: project.id, isConsented: true };
	}
	const requested = await api.call((base, accessToken) =>
		requestAssignment(base, repositoryId, project.id, accessToken, deps.fetch),
	);
	if (requested.kind === "conflict" || requested.kind === "not_found")
		return stopWith(MESSAGES.changedMeanwhile);
	if (requested.kind === "forbidden")
		return stopWith(MESSAGES.requestForbidden);
	if (requested.kind !== "ok") return stopWith(MESSAGES.failed);
	// 同じrepositoryで待っている依頼にまとめられた場合、依頼したProjectは指したものと違いうる。
	// 利用者が選んでいないProjectへは同意を記録せず、割り当てられても送らない。
	const requestedProject = requested.value.projectId;
	const isConsented = requestedProject === project.id;
	deps.stdout(
		isConsented
			? `Asked the Owners and Admins to add ${shortName(status.repository)} to Project ${printable(project.key)}. It is sent once they do; you do not need to run anything again\n`
			: `A request to add ${shortName(status.repository)} to another Project is already waiting, so no new request was made. This machine does not send it to that Project unless you agree: run \`harnessforce link\` again once it is assigned\n`,
	);
	return {
		projectId: requestedProject,
		requestId: requested.value.id,
		isConsented,
	};
}

// forkの`origin`で、`upstream`が割り当て済み。forkを割り当てるか、`origin`を本体にするかを選ばせる。
async function confirmFork(
	args: LinkArgs,
	candidate: Candidate,
	target: Target,
	deps: LinkDeps,
): Promise<boolean> {
	const { upstream } = target.identified;
	if (!target.isHere || upstream === undefined) return true;
	const read = await candidate.api.call((base, accessToken) =>
		readRepositoryStatus(base, shortName(upstream), accessToken, deps.fetch),
	);
	if (read.kind !== "ok") return failed(read);
	if (read.value.project === undefined) return true;
	deps.stdout(
		`${shortName(target.repository)} is a fork: its upstream ${shortName(upstream)} is assigned to Project ${printable(read.value.project.key)}, but the fork is not.\n`,
	);
	if (args.yes) return true;
	if (deps.ask === undefined) return stopWith(MESSAGES.chooseFork);
	const choice = await askUntil(
		deps.ask,
		`  1. Assign this fork to a Project\n  2. Make origin the upstream repository instead\nChoice (1 or 2): `,
		(answer) => (answer === "1" || answer === "2" ? answer : undefined),
	);
	if (choice === "1") return true;
	if (choice === undefined) return stopWith(MESSAGES.chooseFork);
	deps.stdout(
		`Point origin at ${shortName(upstream)} (for example, \`git remote rename origin fork\` and \`git remote rename upstream origin\`), then run \`harnessforce link\` again\n`,
	);
	return false;
}

async function linkRepository(
	args: LinkArgs,
	target: Target,
	deps: LinkDeps,
): Promise<number> {
	let ids = await loggedInWorkspaceIds(deps.env, deps.homeDir);
	if (ids.length === 0) {
		const code = await deps.login();
		if (code !== 0) return code;
		ids = await loggedInWorkspaceIds(deps.env, deps.homeDir);
		if (ids.length === 0) return stopWith(MESSAGES.notLoggedIn);
	}
	// 組織がownerにWorkspaceを配ったrepositoryは、そのWorkspaceだけを使い、Workspaceを聞かない。
	const pinned = pinnedWorkspaceOf(
		await readManagedFile(deps.managedFile),
		target.repository,
	);
	const wanted = pinned ?? args.workspace;
	if (
		pinned !== undefined &&
		args.workspace !== undefined &&
		args.workspace !== pinned
	)
		return stopWith(
			`Your organization sends the repositories of this owner to Workspace ${printable(pinned)} only (/etc/harnessforce/managed.json)`,
		);
	if (wanted !== undefined && !ids.includes(wanted))
		return stopWith(
			`You are not logged in to Workspace ${printable(wanted)}. Run \`harnessforce login\` for it, then \`harnessforce link\``,
		);
	const read = await Promise.all(
		(wanted === undefined ? ids : [wanted]).map((id) =>
			readCandidate(id, target.repository, deps),
		),
	);
	const candidates = read.filter((c): c is Candidate => c !== undefined);
	if (candidates.length === 0) return stopWith(MESSAGES.notLoggedIn);
	const isEveryRead = read.every(
		(c) =>
			c !== undefined &&
			(c.status.kind === "ok" || c.status.kind === "forbidden") &&
			c.onboarding !== undefined,
	);
	const candidate = await chooseWorkspace(candidates, isEveryRead, deps);
	const { api } = candidate;
	// Viewerは利用者用のIngestKeyを持てないため、`not_logged_in`と同じ扱いとする。
	if (
		candidate.onboarding?.role === "viewer" ||
		candidate.status.kind === "forbidden"
	) {
		deps.stdout(`not_logged_in: ${MESSAGES.viewer}\n`);
		return EXIT_NOT_ALLOWED;
	}
	if (candidate.status.kind !== "ok") return failed(candidate.status);
	let status = candidate.status.value;
	if (
		status.project === undefined &&
		!(await confirmFork(args, candidate, target, deps))
	)
		return EXIT_NOT_ALLOWED;
	if (!status.isImported) {
		const imported = await waitForImport(api, status, deps);
		if (imported === undefined) {
			deps.stdout(
				"not_in_workspace: the repository was not imported within 10 minutes, so nothing is sent. Run `harnessforce link` again once it is added on GitHub\n",
			);
			return EXIT_NOT_ALLOWED;
		}
		status = imported;
	}
	let assigned: Assigned;
	if (status.project !== undefined) {
		if (args.createProject !== undefined)
			return stopWith(
				`${shortName(status.repository)} is already assigned to Project ${printable(status.project.key)}, so no Project is created. Run \`harnessforce link\` without \`--create-project\``,
			);
		if (args.project !== undefined && args.project !== status.project.key)
			return stopWith(
				`${shortName(status.repository)} is assigned to Project ${printable(status.project.key)}, not ${printable(args.project)}. Change the assignment in Harnessforce, or run \`harnessforce link\` without \`--project\``,
			);
		deps.stdout(
			`${shortName(status.repository)} is assigned to Project ${printable(status.project.key)} (${printable(status.project.name)})\n`,
		);
		assigned = { projectId: status.project.id, isConsented: true };
	} else assigned = await assignOrRequest(args, candidate, status, deps);
	const recorded = await recordLink(
		deps.homeDir,
		target.repository,
		{
			workspaceId: api.workspaceId,
			projectId: assigned.projectId,
			...(assigned.requestId === undefined
				? {}
				: { assignmentRequestId: assigned.requestId }),
		},
		assigned.isConsented,
	);
	if (recorded.write !== "ok") writeFailure(recorded.write);
	if (recorded.replacedWorkspaceId !== undefined)
		deps.stdout(
			`Replaced the link to Workspace ${printable(recorded.replacedWorkspaceId)} with Workspace ${printable(api.workspaceId)}\n`,
		);
	// `require_link`の端末で、写しの次の更新を待たずに送れるよう、許可の写しを取り直す。
	await refreshCopies([api.workspaceId], deps);
	deps.stdout(`${(await checkLines(target, deps, true)).join("\n")}\n`);
	deps.stdout(`${(await heldLines(target, deps)).join("\n")}\n`);
	return 0;
}

const items = (count: number) => `${count} item${count === 1 ? "" : "s"}`;

/**
 * session-scope.md「端末での保留」: 取り直した写しで保留に判定を当て直し、このrepositoryの保留から送った件数を示す。
 * 保留の期限より前の作業は、`harnessforce import`で取り込めることも示す。
 */
async function heldLines(target: Target, deps: LinkDeps): Promise<string[]> {
	const reapplied = await reapplyHeld(deps).catch(() => undefined);
	const sent = (reapplied?.sent ?? [])
		.filter((entry) => entry.repository === target.repository)
		.reduce((sum, entry) => sum + entry.items, 0);
	const stillHeld = await countHeldItems(deps.homeDir, target.repository).catch(
		() => 0,
	);
	const name = shortName(target.repository);
	const hasHeld = sent + stillHeld > 0;
	if (localeOf(deps.env) === "ja")
		return [
			...(hasHeld
				? [
						`この端末で保留していた${name}の作業を${sent}件送りました${stillHeld > 0 ? `。${stillHeld}件はまだ保留しています` : ""}`,
					]
				: []),
			`\`harnessforce import\`を実行すると、記録が端末に残る期間の${name}の作業を、保留から送ったsessionの費用も含めて取り込めます`,
		];
	return [
		...(hasHeld
			? [
					`Sent ${items(sent)} of work held on this machine for ${name}${stillHeld > 0 ? `; ${items(stillHeld)} still held` : ""}`,
				]
			: []),
		`Run \`harnessforce import\` to bring in work of ${name} whose records remain on this machine, including the cost of sessions sent from holds`,
	];
}

// Workspace用のkeyはmanaged settingsのfileからだけ読む（hookと同じ）。
async function isOrganizationManaged(managedDir: string): Promise<boolean> {
	const managed = await readManagedEnv(managedDir, ["HARNESSFORCE_INGEST_KEY"]);
	return Boolean(managed.HARNESSFORCE_INGEST_KEY);
}

/** `harnessforce link`。紐付けを記録したら0、送れない理由で終えたら6、失敗は1。 */
export function linkCommand(args: LinkArgs, deps: LinkDeps): Promise<number> {
	return runUntilStop(async () => {
		if (await isOrganizationManaged(deps.managedDir))
			return stopWith(MESSAGES.organizationManaged);
		const target = await targetOf(args, deps);
		if (!("identified" in target)) {
			const { reason } = explain(target);
			deps.stdout(`unidentified: ${reason}.\n`);
			return EXIT_NOT_ALLOWED;
		}
		if (args.remove) return remove(target, deps);
		return linkRepository(args, target, deps);
	}, deps.stderr);
}
