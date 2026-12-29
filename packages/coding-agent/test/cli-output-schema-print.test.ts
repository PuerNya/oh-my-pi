import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { encodePcm16Wav } from "@oh-my-pi/pi-coding-agent/stt/wav";
import { TempDir } from "@oh-my-pi/pi-utils";

const cliEntry = path.resolve(import.meta.dir, "../src/cli.ts");
const SCHEMA = JSON.stringify({ type: "object", properties: { answer: { type: "string" } }, required: ["answer"] });

/** A loopback OpenAI-compatible provider whose only turn sends prose, which must not reach stdout, and calls `yield`. */
function yieldingProvider(data: unknown) {
	const requests: string[] = [];
	const call = {
		index: 0,
		id: "call_1",
		type: "function",
		function: { name: "yield", arguments: JSON.stringify({ data }) },
	};
	const chunk = {
		id: "chunk",
		object: "chat.completion.chunk",
		created: 1,
		model: "loopback-model",
		choices: [
			{ index: 0, delta: { role: "assistant", content: "prose", tool_calls: [call] }, finish_reason: "tool_calls" },
		],
	};
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			requests.push(await request.text());
			return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
				headers: { "content-type": "text/event-stream" },
			});
		},
	});
	return { server, requests };
}

/** A loopback provider whose only turn is plain text and no tool call. */
function textProvider(text: string) {
	const requests: string[] = [];
	const chunk = {
		id: "chunk",
		object: "chat.completion.chunk",
		created: 1,
		model: "loopback-model",
		choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: "stop" }],
	};
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			requests.push(await request.text());
			return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
				headers: { "content-type": "text/event-stream" },
			});
		},
	});
	return { server, requests };
}

/** Runs the CLI (under `--no-tools` unless `withTools`) in a clean home whose one model is served at `baseUrl` (a closed port without it). */
async function runCli(
	temp: TempDir,
	args: string[],
	launch: { baseUrl?: URL; stdin?: string; withTools?: boolean; codex?: boolean } = {},
) {
	const home = temp.join("home");
	const loopback = {
		baseUrl: `${launch.baseUrl?.origin ?? "http://127.0.0.1:9"}/v1`,
		api: launch.codex ? "codex-compatible-responses" : "openai-completions",
		auth: "none",
		models: launch.codex
			? [{ id: "gpt-6.3-astra", reasoning: true, preferWebsockets: false }]
			: [{ id: "loopback-model", reasoning: false }],
	};
	await Bun.write(path.join(home, ".omp", "agent", "models.yml"), JSON.stringify({ providers: { loopback } }));
	const proc = Bun.spawn(
		[
			process.execPath,
			"--no-install",
			"--no-env-file",
			cliEntry,
			"--no-title",
			"--no-lsp",
			"--no-extensions",
			...(launch.withTools ? [] : ["--no-tools"]),
			...args,
		],
		{
			cwd: temp.path(),
			env: {
				PATH: Bun.env.PATH,
				HOME: home,
				USERPROFILE: home,
				TMPDIR: Bun.env.TMPDIR,
				OMP_DAEMON_DIR: temp.join("daemon"),
				NO_COLOR: "1",
				PI_TEST_RUNTIME: "1",
				PI_NATIVES_DIR: Bun.env.PI_NATIVES_DIR,
				BUN_INSTALL_AUTO: "disable",
			},
			stdin: launch.stdin === undefined ? "ignore" : new Blob([launch.stdin]),
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [exitCode, stdout, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { exitCode, stdout, stderr };
}

describe("omp --output-schema", () => {
	test("prints a native Astra schema result without unwrapping data or asking for a second turn", async () => {
		using temp = TempDir.createSync("omp-codex-output-");
		const schema = {
			type: "object",
			properties: { data: { type: "string" } },
			required: ["data"],
			additionalProperties: false,
		};
		const text = '{"data":"answer"}';
		const requests: unknown[] = [];
		using server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(req) {
				requests.push(await req.json());
				const id = `resp_${requests.length.toString(16).padStart(32, "0")}`;
				const item = { type: "message", id: "msg_reply", role: "assistant" };
				const part = { type: "output_text", text: "" };
				const done = { ...item, status: "completed", content: [{ ...part, text }] };
				const events = [
					{ type: "response.created", response: { id } },
					{ type: "response.output_item.added", item: { ...item, status: "in_progress", content: [] } },
					{ type: "response.content_part.added", part },
					{ type: "response.output_text.delta", delta: text },
					{ type: "response.output_item.done", output_index: 0, item: done },
					{ type: "response.completed", response: { id, status: "completed", output: [done] } },
				];
				return new Response(
					events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
					{ headers: { "content-type": "text/event-stream" } },
				);
			},
		});
		await Bun.write(temp.join("notes.txt"), "notes before image");
		await Bun.write(temp.join("broken.wav"), new Uint8Array(0));
		await Bun.write(temp.join("clip.wav"), encodePcm16Wav([new Int16Array(1600)]));
		await Bun.write(
			temp.join("pixel.png"),
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
				"base64",
			),
		);
		await Bun.write(temp.join("broken.png"), "not an image");
		const result = await runCli(
			temp,
			[
				"-p",
				"--model",
				"6.3-astra:low",
				"--output-schema",
				JSON.stringify(schema),
				"@notes.txt",
				"@broken.wav",
				"@pixel.png",
				"@clip.wav",
				"@broken.png",
				"answer",
			],
			{ baseUrl: server.url, codex: true },
		);
		expect(result, result.stderr).toMatchObject({ exitCode: 0, stdout: `${text}\n` });
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			model: "gpt-6.3-astra",
			reasoning: { effort: "low" },
			text: { verbosity: "low", format: { type: "json_schema", name: "codex_output_schema", strict: true, schema } },
		});
		const { input } = requests[0] as { input: { role?: string; content?: { type: string; text?: string }[] }[] };
		const parts = input.findLast(item => item.role === "user")!.content!;
		expect(parts.slice(-10).map(part => part.text ?? part.type)).toEqual([
			expect.stringContaining("notes before image"),
			"Codex cannot attach local audio.",
			"<image>",
			"input_image",
			"</image>",
			"<audio>",
			"input_audio",
			"</audio>",
			"Codex cannot attach local image.",
			"answer",
		]);
		expect(JSON.stringify(input)).not.toMatch(/broken\.(wav|png)|pixel\.png|clip\.wav/);
	}, 60_000);

	test("exits 4 with the notice on stderr and nothing on stdout when --resume finds no session", async () => {
		using temp = TempDir.createSync("omp-output-schema-resume-");
		const { exitCode, stdout, stderr } = await runCli(temp, [
			"-p",
			"--output-schema",
			SCHEMA,
			"--session-dir",
			temp.join("sessions"),
			"--resume",
		]);
		expect(stderr).toContain("No sessions found");
		expect(stdout).toBe("");
		expect(exitCode).toBe(4);
	});

	test("prints only the schema-validated JSON for a piped launch with a schema path relative to --cwd", async () => {
		using temp = TempDir.createSync("omp-output-schema-e2e-");
		await Bun.write(temp.join("work", "schema.json"), SCHEMA);
		const { server, requests } = yieldingProvider({ answer: "42" });
		try {
			// Piped stdin makes the run headless without -p.
			const result = await runCli(temp, ["--cwd", temp.join("work"), "--output-schema", "schema.json"], {
				baseUrl: server.url,
				stdin: "Answer in JSON.",
			});
			expect(result, result.stderr).toMatchObject({ exitCode: 0, stdout: '{"answer":"42"}\n' });
			// `--no-tools` leaves the model exactly one tool: the one that returns the result.
			const sent: { tools?: { function: { name: string } }[] } = JSON.parse(requests[0]);
			expect(sent.tools?.map(tool => tool.function.name)).toEqual(["yield"]);
		} finally {
			server.stop(true);
		}
	}, 60_000);

	test("refuses --mode acp with exit status 2", async () => {
		using temp = TempDir.createSync("omp-output-schema-e2e-acp-");
		const result = await runCli(temp, ["--mode", "acp", "--output-schema", SCHEMA]);
		expect(result.exitCode).toBe(2);
		expect(result.stderr).toContain("--output-schema requires a headless run");
		expect(result.stdout).toBe("");
	}, 60_000);

	test("rejects a bad schema with a fork argument before the fork writes a session", async () => {
		using temp = TempDir.createSync("omp-output-schema-e2e-fork-");
		const sessions = temp.join("sessions");
		const source = path.join(sessions, "src.jsonl");
		const header = {
			type: "session",
			version: 3,
			id: "schema-src",
			cwd: temp.path(),
			timestamp: new Date().toISOString(),
		};
		await Bun.write(source, `${JSON.stringify(header)}\n`);
		const result = await runCli(temp, [
			"--session-dir",
			sessions,
			"--fork",
			source,
			"-p",
			"--output-schema",
			'{"type":"nonsense"}',
			"hi",
		]);
		expect(result.exitCode, result.stderr).toBe(2);
		expect(result.stderr).toContain("--output-schema: invalid output schema");
		expect(fs.readdirSync(sessions)).toEqual(["src.jsonl"]);
	}, 60_000);

	/** An extension that registers a string flag `name` and records its value at session start. */
	async function writeFlagOwner(temp: TempDir, name: string) {
		const seen = temp.join("seen.txt");
		const extension = temp.join("owner.ts");
		await Bun.write(
			extension,
			`import * as fs from "node:fs";
export default function (pi) {
	pi.registerFlag(${JSON.stringify(name)}, { type: "string" });
	pi.on("session_start", () => {
		fs.writeFileSync(${JSON.stringify(seen)}, String(pi.getFlag(${JSON.stringify(name)})));
	});
}
`,
		);
		return { seen, extension };
	}

	test("an extension owning --output-schema takes the run out of schema mode", async () => {
		using temp = TempDir.createSync("omp-output-schema-e2e-owned-schema-");
		const { seen, extension } = await writeFlagOwner(temp, "output-schema");
		const { server, requests } = textProvider("plain text");
		try {
			const result = await runCli(temp, ["-p", "-e", extension, "--output-schema", SCHEMA, "Say hi."], {
				baseUrl: server.url,
				withTools: true,
			});
			expect(result, result.stderr).toMatchObject({ exitCode: 0, stdout: "plain text\n" });
			const sent: { tools?: { function: { name: string } }[] } = JSON.parse(requests[0]);
			expect(sent.tools?.some(tool => tool.function.name === "yield")).toBe(false);
			expect(fs.readFileSync(seen, "utf8")).toBe(SCHEMA);
		} finally {
			server.stop(true);
		}
	}, 60_000);

	test("an extension owning only --output-schema-mode leaves the built-in schema in its default strict mode", async () => {
		using temp = TempDir.createSync("omp-output-schema-e2e-owned-mode-");
		const { seen, extension } = await writeFlagOwner(temp, "output-schema-mode");
		const { server } = yieldingProvider({ other: true });
		try {
			const result = await runCli(
				temp,
				["-p", "-e", extension, "--output-schema", SCHEMA, "--output-schema-mode", "permissive", "Say hi."],
				{ baseUrl: server.url, withTools: true },
			);
			// Permissive would warn and exit 0 with the invalid data; the built-in mode fell back to strict.
			expect(result.exitCode, result.stderr).toBe(4);
			expect(result.stdout).toBe("");
			expect(fs.readFileSync(seen, "utf8")).toBe("permissive");
		} finally {
			server.stop(true);
		}
	}, 60_000);

	test("rejects the built-in --output-schema-mode when an extension owns --output-schema", async () => {
		using temp = TempDir.createSync("omp-output-schema-e2e-owned-schema-mode-");
		const { extension } = await writeFlagOwner(temp, "output-schema");
		const result = await runCli(
			temp,
			["-p", "-e", extension, "--output-schema", SCHEMA, "--output-schema-mode", "strict", "Say hi."],
			{ withTools: true },
		);
		expect(result.exitCode).toBe(2);
		expect(result.stderr).toContain("--output-schema-mode requires --output-schema.");
		expect(result.stdout).toBe("");
	}, 60_000);
});
