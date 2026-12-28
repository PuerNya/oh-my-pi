import { afterEach, expect, test, vi } from "bun:test";
import { currentBuildHost, OMP_BUILD } from "../../src/cli/build-service";
import { getForkRelease, verifyForkRelease } from "../../src/cli/fork-release";
import { github } from "../../src/utils/github";

const repo = "PuerNya/oh-my-pi";
const name = OMP_BUILD.fileName(await currentBuildHost(), "2.0.0");
const digest = "a".repeat(64);
const commit = "b".repeat(40);
const sums = `${digest}  ${name}\n`;
const binary = { name, state: "uploaded", size: 234, browser_download_url: "https://example.org/untrusted" };
const manifest = { name: "SHA256SUMS.txt", state: "uploaded", size: sums.length };
const stable = { tag_name: "v2.0.0", draft: false, prerelease: false, assets: [binary, manifest] };
const candidate = { ...stable, tag_name: "v2.0.0-rc.10", prerelease: true };

function success(stdout: string) {
	return { stdout, stderr: "", exitCode: 0 };
}

afterEach(() => vi.restoreAllMocks());

test("stable rejects drafts, prereleases and malformed or unprefixed tags returned by latest", async () => {
	const gh = vi.spyOn(github, "run");
	for (const changes of [
		{ draft: true },
		{ prerelease: true },
		{ tag_name: candidate.tag_name },
		{ tag_name: "2.0.0" },
		{ tag_name: "v02.0.0" },
		{ tag_name: "v2.0.0/other" },
	]) {
		gh.mockResolvedValue(success(JSON.stringify({ ...stable, ...changes })));
		await expect(getForkRelease("stable", 5000)).rejects.toThrow("No valid stable release");
	}
});

test("canary compares numeric prereleases across pages and promotes a newer stable version", async () => {
	const firstPage = [
		{ ...candidate, tag_name: "v2.0.0-rc.9" },
		{ ...stable, tag_name: "v9.0.0", draft: true },
		...Array.from({ length: 98 }, (_, i) => ({ ...stable, tag_name: `v1.0.${i}` })),
	];
	const gh = vi.spyOn(github, "run");
	for (const lastPage of [[candidate], [stable, candidate]]) {
		let deadline: AbortSignal | undefined;
		gh.mockImplementation(async (_cwd, args, signal) => {
			expect(signal).toBeDefined();
			deadline ??= signal;
			expect(signal).toBe(deadline);
			const base = `repos/${repo}/releases?per_page=100&page=`;
			if (args.includes(`${base}1`)) return success(JSON.stringify(firstPage));
			expect(args).toContain(`${base}2`);
			return success(JSON.stringify(lastPage));
		});
		const result = await getForkRelease("canary", 5000);
		expect(result.version).toBe(lastPage.length === 1 ? "2.0.0-rc.10" : "2.0.0");
	}
});

test("a missing, ambiguous, unfinished or incorrectly sized release asset prevents an update", async () => {
	const gh = vi.spyOn(github, "run");
	for (const assets of [
		[manifest],
		[binary],
		[binary, binary, manifest],
		[binary, { ...manifest, state: "starter" }],
		[{ ...binary, size: 0 }, manifest],
		[binary, { ...manifest, size: 1024 * 1024 }],
	]) {
		gh.mockResolvedValue(success(JSON.stringify({ ...stable, assets })));
		await expect(getForkRelease("stable", 5000)).rejects.toThrow(/uploaded|size/);
	}
});

function stubInstall(text: string, sha = commit, trusted = true) {
	let downloaded = "";
	vi.spyOn(github, "run").mockImplementation(async (cwd, args) => {
		expect(cwd).not.toBe(process.cwd());
		if (args[0] === "api") {
			expect(args.slice(1, 3)).toEqual(["--hostname", "github.com"]);
			if (args[3] === `repos/${repo}/releases/latest`) {
				return success(JSON.stringify({ ...stable, assets: [binary, { ...manifest, size: text.length }] }));
			}
			expect(args[3]).toBe(`repos/${repo}/commits/tags/v2.0.0`);
			return success(sha);
		}
		if (args[0] === "release") {
			expect(args.slice(1, 7)).toEqual([
				"download",
				"v2.0.0",
				"--repo",
				`github.com/${repo}`,
				"--pattern",
				manifest.name,
			]);
			downloaded = args[args.indexOf("--output") + 1];
			await Bun.write(downloaded, text);
			return success("");
		}
		expect(args).toEqual([
			"attestation",
			"verify",
			downloaded,
			"--hostname",
			"github.com",
			"--repo",
			repo,
			"--signer-workflow",
			`${repo}/.github/workflows/fork-compile.yml`,
			"--source-ref",
			"refs/tags/v2.0.0",
			"--source-digest",
			commit,
		]);
		return trusted ? success("") : { exitCode: 1, stdout: "", stderr: "untrusted signer" };
	});
	return () => downloaded;
}

test("only the attested host digest and canonical public download URL reach the downloader", async () => {
	const path = stubInstall(`${"c".repeat(64)}  LICENSE\n${sums}`);
	const release = await getForkRelease("stable", 5000);
	expect(path()).toBe("");
	expect(await verifyForkRelease(release)).toEqual({
		version: "2.0.0",
		file: { name, size: binary.size, sha256: digest },
		download: `https://github.com/${repo}/releases/download/v2.0.0/${name}`,
	});
	expect(await Bun.file(path()).exists()).toBe(false);
});

test("an unresolved tag or failed attestation cannot authorize even a matching checksum", async () => {
	const path = stubInstall(sums, "short");
	await expect(verifyForkRelease(await getForkRelease("stable", 5000))).rejects.toThrow("Invalid commit");
	expect(path()).toBe("");
	const rejected = stubInstall(sums, commit, false);
	await expect(verifyForkRelease(await getForkRelease("stable", 5000))).rejects.toThrow("untrusted signer");
	expect(await Bun.file(rejected()).exists()).toBe(false);
});

test("the attested list must identify the host binary exactly once with a full SHA-256", async () => {
	for (const text of [`${sums}${sums}`, `invalid  ${name}\n`, `${digest}  ${name}.other\n`]) {
		stubInstall(text);
		await expect(verifyForkRelease(await getForkRelease("stable", 5000))).rejects.toThrow(manifest.name);
	}
});
