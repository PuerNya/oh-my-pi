import { compareVersions, isRecord, TempDir } from "@oh-my-pi/pi-utils";
import { github } from "../utils/github";
import { MAX_BUILD_MANIFEST_BYTES } from "./build-manifest";
import { type BuildAnswer, currentBuildHost, isBuildVersion, OMP_BUILD, type UpdateChannel } from "./build-service";

/** GitHub repository for both release downloads and provenance verification. */
export const FORK_REPO = "PuerNya/oh-my-pi";
const SUMS = "SHA256SUMS.txt";
const PAGE_SIZE = 100;

/** Published release metadata, not yet trusted for installation. */
export interface ForkRelease {
	readonly version: string;
	readonly size: number;
	readonly checksumSize: number;
}

function releaseVersion(value: unknown, channel: UpdateChannel): string | undefined {
	if (!isRecord(value) || value.draft !== false || typeof value.prerelease !== "boolean") return;
	if (typeof value.tag_name !== "string" || !value.tag_name.startsWith("v")) return;
	const version = value.tag_name.slice(1);
	if (!isBuildVersion(version)) return;
	if (channel === "stable" && (value.prerelease || version.includes("-"))) return;
	// Numeric identifiers cannot have leading zeros; hyphens within prerelease identifiers are literal.
	if (
		version
			.replace("-", ".")
			.split(".")
			.some(id => /^0\d+$/.test(id))
	)
		return;
	return version;
}

function assetSize(assets: unknown[], name: string): number {
	const matches = assets.filter(asset => isRecord(asset) && asset.name === name);
	const asset = matches[0];
	if (matches.length !== 1 || !isRecord(asset) || asset.state !== "uploaded") {
		throw new Error(`Expected one uploaded ${name} in the GitHub release.`);
	}
	const size = asset.size;
	if (
		typeof size !== "number" ||
		!Number.isSafeInteger(size) ||
		size <= 0 ||
		(name === SUMS && size > MAX_BUILD_MANIFEST_BYTES)
	) {
		throw new Error(`Invalid release asset size for ${name}.`);
	}
	return size;
}

/** Check metadata only, sharing one timeout in milliseconds across all GitHub pages. */
export async function getForkRelease(channel: UpdateChannel, timeoutMs: number): Promise<ForkRelease> {
	const signal = AbortSignal.timeout(timeoutMs);
	const temp = await TempDir.create("omp-release-");
	try {
		let version: string | undefined;
		let assets: unknown;
		for (let page = 1; ; page++) {
			const suffix = channel === "stable" ? "/latest" : `?per_page=${PAGE_SIZE}&page=${page}`;
			const data = await github.json<unknown>(
				temp.path(),
				["api", "--hostname", "github.com", `repos/${FORK_REPO}/releases${suffix}`],
				signal,
			);
			const releases: unknown = channel === "stable" ? [data] : data;
			if (!Array.isArray(releases)) throw new Error("Invalid GitHub releases response.");
			for (const release of releases) {
				const candidate = releaseVersion(release, channel);
				if (candidate && (!version || compareVersions(candidate, version) > 0)) {
					version = candidate;
					assets = release.assets;
				}
			}
			if (releases.length < PAGE_SIZE) break;
		}
		if (!version || !Array.isArray(assets)) throw new Error(`No valid ${channel} release from ${FORK_REPO}.`);
		const name = OMP_BUILD.fileName(await currentBuildHost(), version);
		signal.throwIfAborted();
		return { version, size: assetSize(assets, name), checksumSize: assetSize(assets, SUMS) };
	} finally {
		await temp.remove();
	}
}

function checksum(text: string, name: string): string {
	const entries = new Map<string, string>();
	for (const line of text.replace(/\r?\n$/, "").split(/\r?\n/)) {
		const match = /^([a-f0-9]{64})  ([\w.-]+)$/.exec(line);
		if (!match || entries.has(match[2])) throw new Error(`Invalid or duplicate entry in ${SUMS}.`);
		entries.set(match[2], match[1]);
	}
	const digest = entries.get(name);
	if (!digest) throw new Error(`Missing ${name} in ${SUMS}.`);
	return digest;
}

/** Bind the host binary's checksum to the tag commit and the fork's release workflow. */
export async function verifyForkRelease(release: ForkRelease): Promise<BuildAnswer> {
	const { version, size, checksumSize } = release;
	if (!isBuildVersion(version)) throw new Error("Invalid GitHub release version.");
	const name = OMP_BUILD.fileName(await currentBuildHost(), version);
	const tag = `v${version}`;
	const temp = await TempDir.create("omp-verify-");
	try {
		const cwd = temp.path();
		const commit = await github.text(cwd, [
			"api",
			"--hostname",
			"github.com",
			`repos/${FORK_REPO}/commits/tags/${tag}`,
			"--jq",
			".sha",
		]);
		if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Invalid commit for ${tag}.`);
		const path = temp.join(SUMS);
		await github.text(cwd, [
			"release",
			"download",
			tag,
			"--repo",
			`github.com/${FORK_REPO}`,
			"--pattern",
			SUMS,
			"--output",
			path,
		]);
		const file = Bun.file(path);
		if (file.size !== checksumSize) throw new Error(`Unexpected size for ${SUMS}.`);
		await github.text(cwd, [
			"attestation",
			"verify",
			path,
			"--hostname",
			"github.com",
			"--repo",
			FORK_REPO,
			"--signer-workflow",
			`${FORK_REPO}/.github/workflows/fork-compile.yml`,
			"--source-ref",
			`refs/tags/${tag}`,
			"--source-digest",
			commit,
		]);
		return {
			version,
			file: { name, size, sha256: checksum(await file.text(), name) },
			download: `https://github.com/${FORK_REPO}/releases/download/${tag}/${name}`,
		};
	} finally {
		await temp.remove();
	}
}
