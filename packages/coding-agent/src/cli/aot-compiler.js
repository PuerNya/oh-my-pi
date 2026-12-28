// Run as a standalone file under the input's Bun, not the CLI's potentially trimmed AOT runtime.
import * as path from "node:path";

const { graph, tracker, external, outfile, bunSeries } = await Bun.stdin.json();
if (!Bun.version.startsWith(`${bunSeries}.`))
	throw new Error(`Unsupported embedded compiler: Bun ${Bun.version} (expected ${bunSeries}.x)`);
const { start, length, table, count, main, version } = graph;
const data = Buffer.from(
	await Bun.file(process.execPath)
		.slice(start, start + length)
		.arrayBuffer(),
);
if (data.length !== length) throw new Error("Truncated Bun module graph");

function slice(at) {
	const offset = data.readUInt32LE(at);
	const size = data.readUInt32LE(at + 4);
	if (offset + size > length) throw new Error("Invalid Bun module range");
	return data.subarray(offset, offset + size);
}

const entry = "./omp-main.js";
const root = process.platform === "win32" ? "B:/~BUN/root/" : "/$bunfs/root/";
const files = Object.create(null);
const assets = new Map();
const modules = new Map();
for (let i = 0; i < count; i++) {
	// Bun 1.5 CompiledModuleGraphFile: six offset/length pairs and four u8 tags.
	const at = table + i * 52;
	const key = slice(at).toString();
	const bytes = slice(at + 8);
	const encoding = data[at + 48];
	const loader = data[at + 49];
	const format = data[at + 50];
	if (!key.startsWith(root) || key.includes("..") || /[\\\0]/.test(key) || assets.has(key) || modules.has(key)) {
		throw new Error(`Invalid or duplicate embedded path at module ${i}`);
	}
	if (encoding > 2 || (encoding === 2 && bytes.length % 2)) throw new Error(`Unsupported encoding for ${key}`);
	const content = encoding === 0 ? bytes : bytes.toString(encoding === 1 ? "latin1" : "utf16le");
	if (format === 1 && loader === 1 && encoding !== 0 && bytes.length) {
		modules.set(key, { name: i === main ? entry : key, content });
		continue;
	}
	const text = loader === 13 && encoding !== 0;
	if (format !== 0 || (!text && !(loader === 5 && encoding === 0))) throw new Error(`Unsupported module: ${key}`);
	const name = path
		.resolve("resources", String(i), text ? "text.txt" : path.posix.basename(key))
		.replaceAll("\\", "/");
	assets.set(key, { name, text });
	// Only upgrade the known pre-AOT tracker; unrelated or locally changed hooks belong to the input.
	const oldTracker =
		text &&
		/\/_omp_touch-[\w-]+\.cjs$/.test(key) &&
		new Bun.CryptoHasher("sha256").update(content.replaceAll("\r\n", "\n")).digest("hex") ===
			"ca3129aec0c826a82a5ee7cb601efb1bf1e71ad4584c474164a30734759c5253";
	files[name] = oldTracker ? tracker : content;
}

// Bun lowers text imports to a require helper and file imports to path literals. Restore the
// loader, not just the bytes: the original virtual filesystem goes away with the bytecode graph.
const binding = /^var ([$\w]+) = ([$\w]+\()?"([^"\r\n]+)"(\))?;/gm;
const used = new Set();
for (const { name, content } of modules.values()) {
	files[name] = content.replace(binding, (line, id, helper, key, close) => {
		const asset = assets.get(key);
		if (!asset) return line;
		if (asset.text !== Boolean(helper) || Boolean(helper) !== Boolean(close))
			throw new Error(`Wrong loader for ${key}`);
		used.add(key);
		return `import ${id} from ${JSON.stringify(asset.name)} with { type: "${asset.text ? "text" : "file"}" };`;
	});
}
if (!files[entry] || !assets.size || used.size !== assets.size) {
	throw new Error(`Incomplete module graph: restored ${used.size} of ${assets.size} assets`);
}

const build = await Bun.build({
	entrypoints: [entry],
	root: process.cwd(),
	files,
	external,
	define: { __OMP_AOT__: "true" },
	compile: {
		outfile,
		aot: true,
		aotAllowCodeFromDisk: true,
		trim: {
			allow: ["interpreter", "node-vm", "worker", "spawn", "ipc", "native-code", "run", "install"],
			remove: ["aot"],
		},
		execArgv: [`--user-agent=omp/${version}`],
		autoloadBunfig: false,
		autoloadDotenv: false,
		autoloadTsconfig: false,
		autoloadPackageJson: false,
		...(process.platform === "win32"
			? { windows: { title: "omp", description: "omp coding agent (AOT)", version } }
			: {}),
	},
	throw: false,
});
if (!build.success) {
	const errors = build.logs.filter(log => log.level === "error").map(log => log.message);
	throw new Error(errors.join("\n") || "AOT compilation failed");
}
const warnings = build.logs.filter(log => log.level === "warning");
if (warnings.length)
	process.stderr.write(`Bun reported ${warnings.length} compiler warnings. First: ${warnings[0].message}\n`);
