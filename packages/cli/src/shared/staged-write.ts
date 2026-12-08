import { randomUUID } from "node:crypto";
import {
	chmod,
	mkdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";

// client-collection-control.md「loginが聞くこと、書くもの」: agentの設定のfileは、すべての書き込みを検証してから書き、
// 1つでも書けない場合はどれも書かない。

export type StagedFile = {
	path: string;
	content: string;
	mode: number;
	// 親のdirectoryを作るときのmode。undefinedはumaskに任せる。
	dirMode?: number;
	// 内容を求めたときに読んだfileの内容（無かったfileはnull）。書く前に読み直して違えば、どれも書かない。
	// 内容を求めてから書くまでの間に、他のprocessが書いた値を古い内容で戻さないためである。
	readContent?: string | null;
};

// 内容を求めてから書くまでの間に、他のprocessがfileを書き換えた。
export class ChangedMeanwhile extends Error {
	constructor(readonly path: string) {
		super("changed while preparing the write");
	}
}

/** fileの今の内容。無ければnull。 */
export async function readContent(path: string): Promise<string | null> {
	const original = await readOriginal(path);
	return original === undefined ? null : original.toString("utf8");
}

const isMissing = (error: unknown) =>
	(error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

async function readOriginal(path: string): Promise<Buffer | undefined> {
	try {
		return await readFile(path);
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
}

/**
 * どのfileも、同じdirectoryの一時fileへ書き終えてから置き換える。一時fileを1つでも書けなければ、どれも置き換えない。
 * 置き換えの途中で失敗したら、置き換えたfileを元の内容へ戻してから失敗する。
 */
export async function writeAllOrNothing(
	files: readonly StagedFile[],
): Promise<void> {
	const originals = await Promise.all(
		files.map((file) => readOriginal(file.path)),
	);
	for (const [index, file] of files.entries()) {
		if (file.readContent === undefined) continue;
		const now = originals[index]?.toString("utf8") ?? null;
		if (now !== file.readContent) throw new ChangedMeanwhile(file.path);
	}
	const temporaries = files.map((file) => `${file.path}.${randomUUID()}.tmp`);
	try {
		for (const [index, file] of files.entries()) {
			const directory = dirname(file.path);
			await mkdir(directory, {
				recursive: true,
				...(file.dirMode === undefined ? {} : { mode: file.dirMode }),
			});
			const temporary = temporaries[index] as string;
			await writeFile(temporary, file.content, {
				mode: file.mode,
				flag: "wx",
			});
			// umaskの影響を受けないよう、作った後に揃える。
			await chmod(temporary, file.mode);
		}
		const replaced: number[] = [];
		try {
			for (const [index, file] of files.entries()) {
				await rename(temporaries[index] as string, file.path);
				replaced.push(index);
			}
		} catch (error) {
			await Promise.all(
				replaced.map((index) =>
					restore(files[index] as StagedFile, originals[index]),
				),
			);
			throw error;
		}
	} finally {
		await Promise.all(
			temporaries.map((temporary) => rm(temporary, { force: true })),
		);
	}
}

async function restore(
	file: StagedFile,
	original: Buffer | undefined,
): Promise<void> {
	if (original === undefined) {
		await rm(file.path, { force: true }).catch(() => undefined);
		return;
	}
	await writeFile(file.path, original, { mode: file.mode }).catch(
		() => undefined,
	);
}
