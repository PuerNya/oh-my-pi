import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { $ } from "bun";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { ptree, removeWithRetries, setAgentDir, setProjectDir } from "@oh-my-pi/pi-utils";
import { currentBuildHost, OMP_BUILD } from "../../src/cli/build-service";
import { fixedNpmRegistry } from "../../src/cli/npm-registry";
import { getLatestRelease, runUpdateCommand } from "../../src/cli/update-cli";
import { cfgUpdateChannel } from "../../src/modes/settings";
import { AgentStorage } from "../../src/session/agent-storage";
import { github } from "../../src/utils/github";
import { asGlobalFetch } from "../helpers/fetch-mock";
import { beginSettingsTest, restoreSettingsTestState, type SettingsTestState } from "../helpers/settings-test-state";

const npmjs = fixedNpmRegistry();
const NOT_FOUND = () => new Response(null, { status: 404, statusText: "Not Found" });

interface RecordedRequest {
	url: string;
	authorization: string | null;
	signal?: AbortSignal | null;
}

/** Routes global fetch through `respond`, recording each request. */
function stubFetch(respond: (url: string) => Response | Promise<Response>): RecordedRequest[] {
	const requests: RecordedRequest[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(
		asGlobalFetch((input, init) => {
			const url = String(input);
			requests.push({ url, authorization: new Headers(init?.headers).get("authorization"), signal: init?.signal });
			return respond(url);
		}),
	);
	return requests;
}

const urlsOf = (requests: RecordedRequest[]) => requests.map(request => request.url);

afterEach(() => {
	vi.restoreAllMocks();
});

describe("runUpdateCommand version source", () => {
	const dirs: string[] = [];
	let settingsState: SettingsTestState | undefined;

	// `runUpdateCommand` initializes the Settings singleton from project/agent dirs; keep the host config out.
	beforeEach(async () => {
		settingsState = beginSettingsTest();
		const scratch = await makeDir("omp-update-settings-");
		setProjectDir(scratch);
		setAgentDir(path.join(scratch, "agent"));
	});

	afterEach(async () => {
		AgentStorage.close();
		restoreSettingsTestState(settingsState);
		await Promise.all(dirs.splice(0).map(dir => removeWithRetries(dir)));
	});

	async function makeDir(prefix: string): Promise<string> {
		const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
		dirs.push(dir);
		return dir;
	}

	/** PATH holds only what the test puts there, so no host brew/mise/bun/npm/omp joins target resolution. */
	async function isolatePath(): Promise<string> {
		const dir = await makeDir("omp-update-path-");
		process.env.PATH = dir;
		process.env.PI_BUILD_URL = "https://build.test";
		return dir;
	}

	function quiet(): string[] {
		const logs: string[] = [];
		const record = (...args: unknown[]) => {
			logs.push(args.join(" "));
		};
		vi.spyOn(console, "log").mockImplementation(record);
		vi.spyOn(console, "error").mockImplementation(record);
		vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
			throw new Error(`process.exit(${code}): ${logs.join("\n")}`);
		}) as typeof process.exit);
		vi.spyOn(cfgUpdateChannel, "get").mockReturnValue("stable");
		return logs;
	}

	it("checks npm, with a timeout, when no standalone binary is on PATH", async () => {
		await isolatePath();
		quiet();
		const requests = stubFetch(() => Response.json({ version: "999.0.0" }));

		await runUpdateCommand({ force: false, check: true });

		expect(requests.length).toBeGreaterThan(0);
		expect(requests.some(request => request.url.startsWith("https://build.test/"))).toBe(false);
		for (const request of requests) expect(request.signal).toBeInstanceOf(AbortSignal);
	});

	async function standalone(version: string, trusted = true) {
		const host = await currentBuildHost();
		const ompPath = path.join(await isolatePath(), host.windows ? "omp.exe" : "omp");
		const installed = "#!/bin/sh\necho omp/1.0.0\n";
		await Bun.write(ompPath, installed);
		await fs.chmod(ompPath, 0o755);
		const next = `#!/bin/sh\necho omp/${version}\n`;
		const name = OMP_BUILD.fileName(host, version);
		const sums = `${Bun.SHA256.hash(next, "hex")}  ${name}\n`;
		const release = {
			tag_name: `v${version}`,
			draft: false,
			prerelease: version.includes("-"),
			assets: [
				{ name, state: "uploaded", size: next.length },
				{ name: "SHA256SUMS.txt", state: "uploaded", size: sums.length },
			],
		};
		const repo = "PuerNya/oh-my-pi";
		const download = `https://github.com/${repo}/releases/download/v${version}/${name}`;
		const logs = quiet();
		const requests = stubFetch(url => (url === download ? new Response(next) : NOT_FOUND()));
		const gh = vi.spyOn(github, "run").mockImplementation(async (_cwd, args) => {
			let stdout = "";
			if (args.includes(`repos/${repo}/releases/latest`)) stdout = JSON.stringify(release);
			else if (args.includes(`repos/${repo}/releases?per_page=100&page=1`)) stdout = JSON.stringify([release]);
			else if (args.includes(`repos/${repo}/commits/tags/v${version}`)) stdout = "a".repeat(40);
			else if (args[0] === "release") await Bun.write(args[args.indexOf("--output") + 1], sums);
			else if (args[0] !== "attestation") throw new Error(`Unexpected gh request: ${args.join(" ")}`);
			else if (!trusted) return { exitCode: 1, stdout, stderr: "untrusted release" };
			return { exitCode: 0, stdout, stderr: "" };
		});
		return { ompPath, installed, next, logs, requests, gh, download };
	}

	it.skipIf(process.platform === "win32")("installs the fork release without querying npm or Stencil", async () => {
		const run = await standalone("999.0.0");
		await Bun.write(run.ompPath, "\x7fELF-old-launcher");
		using probe = vi.spyOn(ptree, "exec").mockResolvedValueOnce({
			stdout: JSON.stringify({ name: "omp", version: "1.0.0", buildMode: "bytecode" }),
			stderr: "",
			exitCode: 0,
			ok: true,
		});
		const outcome = await runUpdateCommand({ force: false, check: false });
		expect(probe.mock.calls[0]?.[0]).toEqual([run.ompPath, "--version", "--json"]);
		expect(outcome).toEqual({ kind: "installed", version: "999.0.0" });
		expect(urlsOf(run.requests)).toEqual([run.download]);
		expect(await Bun.file(run.ompPath).text()).toBe(run.next);
		expect(run.logs.some(line => line.includes("Updated to 999.0.0"))).toBe(true);
	});

	it("checks the canary feed without downloading, verifying or installing an asset", async () => {
		const run = await standalone("999.0.0-rc.1");
		const outcome = await runUpdateCommand({ force: false, check: true, channel: "canary" });
		expect(outcome).toEqual({ kind: "available", version: "999.0.0-rc.1" });
		expect(run.gh).toHaveBeenCalledTimes(1);
		expect(run.requests).toEqual([]);
		expect(await Bun.file(run.ompPath).text()).toBe(run.installed);
	});

	it("never downgrades on --force, even to a published older release", async () => {
		const run = await standalone("0.0.1");
		expect(await runUpdateCommand({ force: true, check: false })).toEqual({ kind: "current" });
		expect(run.requests).toEqual([]);
		expect(await Bun.file(run.ompPath).text()).toBe(run.installed);
		expect(run.logs.some(line => line.includes("Not downgrading to 0.0.1"))).toBe(true);
	});

	it("does not download a binary or fall back upstream after a failed attestation", async () => {
		const run = await standalone("999.0.0", false);
		await expect(runUpdateCommand({ force: false, check: false })).rejects.toThrow("untrusted release");
		expect(run.requests).toEqual([]);
		expect(await Bun.file(run.ompPath).text()).toBe(run.installed);
	});

	it("a standalone worker refuses to update a different launcher on PATH", async () => {
		const run = await standalone("999.0.0");
		const result = await runUpdateCommand({ force: false, check: false, standaloneChannel: "stable" });
		expect(result.kind).toBe("unsupported");
		expect(run.requests).toEqual([]);
		expect(await Bun.file(run.ompPath).text()).toBe(run.installed);
	});

	// `active` is the tool `mise which omp --plugin` reports. A direct install on PATH
	// can belong to another tool than the active one; a shim always runs the active one.
	it.skipIf(process.platform === "win32").each([
		["installs/oh-my-pi/latest", "oh-my-pi", "github:can1357/oh-my-pi"],
		["installs/github-can1357-oh-my-pi/latest", "github:can1357/oh-my-pi", "oh-my-pi"],
		[
			"installs/npm-oh-my-pi-pi-coding-agent/latest",
			"npm:@oh-my-pi/pi-coding-agent",
			"npm:@oh-my-pi/pi-coding-agent",
		],
		["shims", "oh-my-pi", "oh-my-pi"],
		["shims", "github:can1357/oh-my-pi", "github:can1357/oh-my-pi"],
		["shims", "npm:@oh-my-pi/pi-coding-agent", "npm:@oh-my-pi/pi-coding-agent"],
	])("updates %s/omp through mise using %s (active: %s)", async (dir, tool, active) => {
		const root = await isolatePath();
		const bin = path.join(root, dir);
		const omp = path.join(bin, "omp");
		const mise = path.join(root, "mise");
		await Bun.write(omp, "#!/bin/sh\necho omp/1.0.0\n");
		await fs.chmod(omp, 0o755);
		await Bun.write(
			mise,
			`#!/bin/sh
case "$*" in
	"bin-paths oh-my-pi") echo "${root}/installs/oh-my-pi/latest" ;;
	"bin-paths github:can1357/oh-my-pi") echo "${root}/installs/github-can1357-oh-my-pi/latest" ;;
	"bin-paths npm:@oh-my-pi/pi-coding-agent") echo "${root}/installs/npm-oh-my-pi-pi-coding-agent/latest" ;;
	"which omp --plugin") echo "${active}" ;;
	"upgrade --help") echo --before ;;
	"upgrade ${tool} --bump --before 0s") ;;
	"install --force ${tool}@999.0.0") printf '#!/bin/sh\\necho omp/999.0.0\\n' > "${omp}" ;;
	*) exit 1 ;;
esac
`,
		);
		await fs.chmod(mise, 0o755);
		process.env.MISE_DATA_DIR = root;
		delete process.env.MISE_INSTALLS_DIR;
		process.env.PATH = `${bin}${path.delimiter}${root}`;
		quiet();
		const requests = stubFetch(() => Response.json({ version: "999.0.0" }));

		const outcome = await runUpdateCommand({ force: true, check: false });

		expect(outcome).toEqual({ kind: "installed", version: "999.0.0" });
		expect((await $`${omp} --version`.quiet()).text().trim()).toBe("omp/999.0.0");
		expect(requests.some(request => request.url.startsWith("https://build.test/"))).toBe(false);
	});

	// mise reports its `node` tool as the provider of every global package npm puts in that Node.
	it.skipIf(process.platform === "win32").each(["installs/node/lts/bin", "shims"])(
		"updates a global npm install under mise's Node through npm with %s on PATH",
		async dir => {
			const root = await isolatePath();
			const prefix = path.join(root, "installs/node/26.15.1");
			const cli = path.join(prefix, "lib/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js");
			const mise = path.join(root, "mise");
			const npm = path.join(prefix, "bin/npm");
			const calls = path.join(root, "calls");
			await Bun.write(cli, "#!/bin/sh\necho omp/1.0.0\n");
			await Bun.write(
				npm,
				`#!/bin/sh
case "$1" in
	prefix) echo "${prefix}" ;;
	install) echo "npm $*" >> "${calls}"; printf '#!/bin/sh\\necho omp/999.0.0\\n' > "${cli}" ;;
esac
`,
			);
			await Bun.write(
				mise,
				`#!/bin/sh
case "$*" in
	"which omp") echo "${root}/installs/node/lts/bin/omp" ;;
	"which omp --plugin") echo node ;;
	"bin-paths node") echo "${root}/installs/node/lts/bin" ;;
	upgrade*|install*) echo "mise $*" >> "${calls}" ;;
	*) exit 1 ;;
esac
`,
			);
			await Promise.all([cli, npm, mise].map(file => fs.chmod(file, 0o755)));
			await fs.symlink("26.15.1", path.join(root, "installs/node/lts"));
			await fs.symlink("../lib/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js", path.join(prefix, "bin/omp"));
			await fs.mkdir(path.join(root, "shims"));
			await fs.symlink(mise, path.join(root, "shims/omp"));
			await fs.symlink(npm, path.join(root, "shims/npm"));
			process.env.MISE_DATA_DIR = root;
			delete process.env.MISE_INSTALLS_DIR;
			process.env.PATH = [path.join(root, dir), root].join(path.delimiter);
			const logs = quiet();
			stubFetch(() => Response.json({ version: "999.0.0", omp: { dist: "npm" } }));

			const outcome = await runUpdateCommand({ force: false, check: false });

			expect(outcome).toEqual({ kind: "installed", version: "999.0.0" });
			const ran = (await Bun.file(calls).text()).trim().split("\n");
			expect(ran).toHaveLength(1);
			expect(ran[0]).toStartWith("npm install -g");
			expect(ran[0]).toContain("@oh-my-pi/pi-coding-agent@999.0.0");
			expect(logs.some(line => line.includes(`Updated to 999.0.0 at ${cli}`))).toBe(true);
		},
	);
});

describe("getLatestRelease on the public registry", () => {
	/** Serves the manifest of the first package name the decoded URL contains. */
	function stubRegistry(manifests: Record<string, unknown>): RecordedRequest[] {
		return stubFetch(url => {
			const decoded = decodeURIComponent(url);
			for (const pkg in manifests) if (decoded.includes(pkg)) return Response.json(manifests[pkg]);
			return NOT_FOUND();
		});
	}

	it("follows omp.rename to the new package and resolves version, dist, and names from its manifest", async () => {
		const requests = stubRegistry({
			"@new/omp": { version: "999.1.0", omp: { dist: "npm" } },
			"@oh-my-pi/pi-coding-agent": {
				version: "999.0.0",
				omp: { dist: "binary", rename: { package: "@new/omp", natives: "@new/natives" } },
			},
		});

		const release = await getLatestRelease({ registries: npmjs });

		expect(release).toMatchObject({
			version: "999.1.0",
			dist: "npm",
			packages: { pkg: "@new/omp", natives: "@new/natives" },
		});
		expect(urlsOf(requests)).toEqual([
			"https://registry.npmjs.org/@oh-my-pi%2fpi-coding-agent/latest",
			"https://registry.npmjs.org/@new%2fomp/latest",
		]);
	});

	it("fetches the canary dist-tag when checking the canary channel", async () => {
		const requests = stubRegistry({ "@oh-my-pi/pi-coding-agent": { version: "999.0.0-canary.1" } });
		await getLatestRelease({ channel: "canary", registries: npmjs });
		expect(urlsOf(requests)).toEqual(["https://registry.npmjs.org/@oh-my-pi%2fpi-coding-agent/canary"]);
	});

	it("ignores a rename pointer that cycles back to an already-visited package", async () => {
		const requests = stubRegistry({
			"@oh-my-pi/pi-coding-agent": { version: "999.0.0", omp: { rename: { package: "@oh-my-pi/pi-coding-agent" } } },
		});

		const release = await getLatestRelease({ registries: npmjs });

		expect(requests).toHaveLength(1);
		expect(release).toMatchObject({
			version: "999.0.0",
			packages: { pkg: "@oh-my-pi/pi-coding-agent", natives: "@oh-my-pi/pi-natives" },
		});
	});

	it("translates Bun's UnsupportedProxyProtocol fetch failure into an actionable CLI message", async () => {
		stubFetch(() => {
			throw new Error(
				'UnsupportedProxyProtocol fetching "https://registry.npmjs.org/@oh-my-pi/pi-coding-agent/latest". ' +
					"For more information, pass `verbose: true` in the second argument to fetch()",
			);
		});

		const message = await getLatestRelease({ timeoutMs: 5000, registries: npmjs }).then(
			() => "",
			(e: unknown) => (e as Error).message,
		);

		// The raw fetch() instruction the CLI user cannot act on must not leak; supported schemes are named instead.
		expect(message).not.toContain("verbose: true");
		expect(message).not.toContain("fetch()");
		expect(message).toMatch(/SOCKS/i);
		expect(message).toMatch(/https?:\/\//i);
	});
});

describe("getLatestRelease configured registry", () => {
	const FEED = "https://npm.corp.example/api/npm/feed/";
	const SHORTCUT = `${FEED}@oh-my-pi%2fpi-coding-agent/latest`;
	const PACKUMENT = `${FEED}@oh-my-pi%2fpi-coding-agent`;
	const feed = () => ({ url: FEED, source: "/home/u/.npmrc", authorization: "Bearer s3cret" });
	const packument = (version: string) => ({
		"dist-tags": { latest: version },
		versions: { [version]: { version, omp: { dist: "binary" } } },
	});

	it("queries the configured feed with its credentials and reports it for the install pin", async () => {
		const requests = stubFetch(() => Response.json({ version: "999.0.0" }));

		const release = await getLatestRelease({ registries: feed });

		expect(requests).toMatchObject([{ url: SHORTCUT, authorization: "Bearer s3cret" }]);
		expect(release.registry).toBe(FEED);
	});

	it.each([
		["the feed does not serve the dist-tag shortcut", NOT_FOUND],
		// A curated tag's empty packument fields must not shadow the real packument.
		[
			"a tagged manifest has empty packument fields",
			() => Response.json({ version: "999.9.0", "dist-tags": {}, versions: {}, time: {} }),
		],
		["the shortcut returns 200 without a version", () => Response.json({ success: false, error: "not found" })],
		["the shortcut returns 200 with a non-JSON body", () => new Response("<html>Nexus</html>", { status: 200 })],
	])("falls back to the full packument when %s", async (_label, shortcut) => {
		const requests = stubFetch(url => (url.endsWith("/latest") ? shortcut() : Response.json(packument("999.2.0"))));

		const release = await getLatestRelease({ registries: feed });

		expect(urlsOf(requests)).toEqual([SHORTCUT, PACKUMENT]);
		expect(release).toMatchObject({ version: "999.2.0", dist: "binary" });
	});

	it("resolves the tagged version when the feed answers the dist-tag shortcut with the full packument", async () => {
		const requests = stubFetch(() => Response.json(packument("999.3.0")));

		const release = await getLatestRelease({ registries: feed });

		expect(urlsOf(requests)).toEqual([SHORTCUT]);
		expect(release).toMatchObject({ version: "999.3.0", dist: "binary" });
	});

	it("surfaces a body-read failure on the shortcut instead of retrying the packument", async () => {
		const requests = stubFetch(
			() =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.error(new Error("connection reset mid-body"));
						},
					}),
					{ status: 200 },
				),
		);

		await expect(getLatestRelease({ registries: feed })).rejects.toThrow("connection reset mid-body");
		expect(requests).toHaveLength(1);
	});

	it("reports a missing canary dist-tag on the feed as no canary release", async () => {
		stubFetch(url => (url.endsWith("/canary") ? NOT_FOUND() : Response.json(packument("1.0.0"))));

		await expect(getLatestRelease({ channel: "canary", registries: feed })).rejects.toThrow(
			"No canary release has been published",
		);
	});
});
