import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";

// OpenAIのplugin directoryへuploadするZIPを作る。端末の`harnessforce` pluginはlifecycle hookを持ち、OpenAIは
// hookを含むpackageを受け付けないため、remoteのMCP serverだけの別のpackageにする（docs/runbooks/codex-directory-submission.md）。
// 接続先はdirectory/codex/mcp.jsonの本番の固定値であり、`HARNESSFORCE_BUILD_URL`に従わない。

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));

function packageFiles() {
	const { version } = JSON.parse(read("plugins/harnessforce-mcp/package.json"));
	const { $schema, name, ...manifest } = JSON.parse(
		read("directory/codex/plugin.json"),
	);
	return [
		[
			"plugin.json",
			Buffer.from(
				`${JSON.stringify({ $schema, name, version, ...manifest }, null, "\t")}\n`,
			),
		],
		["mcp.json", read("directory/codex/mcp.json")],
		[
			"assets/logo.png",
			read("plugins/harnessforce-mcp/.claude-plugin/icon.png"),
		],
		["LICENSE", read("LICENSE")],
	];
}

/**
 * 無圧縮（stored）のZIP。依存を増やさず、Windowsでも`zip` commandなしで作る。日時は1980-01-01に固定し、
 * 同じ中身から同じbyte列を作る。
 */
function zip(files) {
	const DOS_DATE_1980_01_01 = 0x21;
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const [path, body] of files) {
		const name = Buffer.from(path);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(DOS_DATE_1980_01_01, 12);
		local.writeUInt32LE(crc32(body), 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(body.length, 22);
		local.writeUInt16LE(name.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		// version needed以降はlocal headerと同じ並びである。
		local.copy(central, 6, 4, 30);
		central.writeUInt32LE(offset, 42);
		locals.push(local, name, body);
		centrals.push(central, name);
		offset += local.length + name.length + body.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

/** ZIPを`outDir`に書き、そのpathを返す。 */
export function buildCodexDirectory(outDir) {
	mkdirSync(outDir, { recursive: true });
	const path = join(outDir, "harnessforce-mcp.zip");
	writeFileSync(path, zip(packageFiles()));
	return path;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
	console.log(
		buildCodexDirectory(fileURLToPath(new URL("dist/codex-directory/", root))),
	);
