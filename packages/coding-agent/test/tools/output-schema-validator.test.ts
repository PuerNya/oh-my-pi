import { describe, expect, it } from "bun:test";
import { encodeTextSignatureV1 } from "@oh-my-pi/pi-ai/providers/openai-shared";
import {
	buildOutputValidator,
	codexFinalOutput,
	computeMissingRequired,
	extractRequiredFields,
	formatAllValidationIssues,
	formatValidationIssueHeadline,
	summarizeValidationFailure,
	withCodexOutputSchema,
} from "@oh-my-pi/pi-coding-agent/tools/output-schema-validator";
import { assistantStop, luna } from "../helpers/Ucodingagen10";

describe("native Codex output", () => {
	it("requests strict sampling only for explicit strict mode", () => {
		const model = { ...luna, api: "codex-compatible-responses" as const };
		const host = { outputSchema: { properties: { answer: { type: "string" } } } };
		const context = { messages: [] };
		expect(withCodexOutputSchema(context, model, host).outputSchemaStrict).toBe(false);
		for (const outputSchemaMode of ["permissive", "strict"] as const) {
			expect(withCodexOutputSchema(context, model, { ...host, outputSchemaMode }).outputSchemaStrict).toBe(
				outputSchemaMode === "strict",
			);
		}
	});

	it("selects the final answer without accepting commentary or partial answers as reports", () => {
		const schema = { properties: { answer: { type: "string" } } };
		const message = { ...assistantStop(""), api: "codex-compatible-responses" as const };
		const progress = (["commentary", "partial_answer"] as const).map(phase => ({
			type: "text" as const,
			text: '{"answer":"draft"}',
			textSignature: encodeTextSignatureV1(phase, phase),
		}));
		for (const block of progress) expect(codexFinalOutput({ ...message, content: [block] }, schema)).toBeUndefined();
		const final = {
			type: "text" as const,
			text: '{"answer":"done"}',
			textSignature: encodeTextSignatureV1("report", "final_answer"),
		};
		expect(
			codexFinalOutput({ ...message, content: [...progress, { type: "text", text: "working" }, final] }, schema),
		).toEqual({ data: { answer: "done" } });
	});

	it("accepts only completed, tool-free JSON matching the declaration", () => {
		const schema = { properties: { answer: { type: "string" } } };
		const message = { ...assistantStop('{"answer":"ok"}'), api: "codex-compatible-responses" as const };
		expect(codexFinalOutput(message, schema)).toEqual({ data: { answer: "ok" } });
		for (const stopReason of ["aborted", "error", "length", "toolUse"] as const) {
			expect(codexFinalOutput({ ...message, stopReason }, schema)).toBeUndefined();
		}
		expect(codexFinalOutput({ ...message, api: "openai-codex-responses" }, schema)).toBeUndefined();
		expect(
			codexFinalOutput(
				{
					...message,
					content: [...message.content, { type: "toolCall", id: "call_a", name: "read", arguments: {} }],
				},
				schema,
			),
		).toBeUndefined();
		for (const text of ['{"answer":1}', 'Here: {"answer":"ok"}', '{"answer":']) {
			expect(codexFinalOutput({ ...message, content: [{ type: "text", text }] }, schema)).toBeUndefined();
		}
	});
});

describe("buildOutputValidator", () => {
	it("distinguishes absent, unconstrained, and reject-all schemas", () => {
		expect(buildOutputValidator(undefined)).toEqual({});
		expect(buildOutputValidator(true)).toEqual({ normalized: true });
		const rejectAll = buildOutputValidator(false);
		expect(rejectAll.error).toBe("boolean false schema rejects all outputs");
		expect(rejectAll.validator).toBeUndefined();
	});

	it("validates against a reused schema object's current declaration after it is edited", () => {
		const schema = { properties: { result: { type: "string" } } };
		expect(buildOutputValidator(schema).validator?.validate({ result: "ok" }).success).toBe(true);
		schema.properties.result.type = "int32";
		const { validator } = buildOutputValidator(schema);
		expect(validator?.validate({ result: 7 }).success).toBe(true);
		expect(validator?.validate({ result: "ok" }).success).toBe(false);
	});

	it("errors on a malformed JSON Schema", () => {
		const result = buildOutputValidator({
			type: "object",
			properties: { x: { type: "not-a-real-type" } },
		});
		expect(result.error).toBe("invalid JSON schema");
	});

	it("builds a validator that accepts conforming JTD payloads and rejects shape mismatches", () => {
		const { validator, jsonSchema } = buildOutputValidator({
			properties: {
				summary: { type: "string" },
				files: {
					elements: {
						properties: {
							path: { type: "string" },
							description: { type: "string" },
						},
					},
				},
			},
		});
		expect(jsonSchema).toBeDefined();
		expect(validator?.requiredFields).toEqual(["summary", "files"]);

		const good = { summary: "ok", files: [{ path: "a.md", description: "d" }] };
		expect(validator?.validate(good).success).toBe(true);

		const bad = { summary: "ok", files: [{ ref: "a.md", surface: "g" }] };
		const r = validator?.validate(bad);
		expect(r?.success).toBe(false);
		const issues = r?.success === false ? r.issues : [];
		// All four problems surface: missing `path`, missing `description`, extra `ref`, extra `surface`.
		expect(issues.map(i => i.keyword).sort()).toEqual([
			"additionalProperties",
			"additionalProperties",
			"required",
			"required",
		]);
	});

	it("honors explicit JTD nullable properties and still rejects null for required non-nullable fields", () => {
		const { validator } = buildOutputValidator({
			properties: {
				name: { type: "string" },
				receipt: { properties: { id: { type: "string" } }, nullable: true },
			},
			optionalProperties: { blocker: { type: "string", nullable: true } },
		});
		expect(validator?.validate({ name: "done", receipt: null, blocker: null }).success).toBe(true);
		expect(validator?.validate({ name: null, receipt: null }).success).toBe(false);
	});

	it("exposes per-label sub-validators that accept items (not whole arrays) for elements properties", () => {
		const { validator } = buildOutputValidator({
			properties: {
				overall_correctness: { enum: ["correct", "incorrect"] },
				explanation: { type: "string" },
			},
			optionalProperties: {
				findings: {
					elements: {
						properties: { title: { type: "string" }, body: { type: "string" } },
					},
				},
			},
		});
		const sections = validator?.validateSection;
		const item = { title: "t", body: "b" };
		for (const [label, valid, invalid] of [
			["overall_correctness", "correct", "Correct"],
			["explanation", "ok", 123],
			["findings", item, [item]],
		] as const) {
			expect(sections?.get(label)?.(valid).success).toBe(true);
			expect(sections?.get(label)?.(invalid).success).toBe(false);
		}
		expect(sections?.has("scratchpad")).toBe(false);
	});
});
describe("summarizeValidationFailure", () => {
	it("returns an empty summary when the result is a success", () => {
		const summary = summarizeValidationFailure({ success: true, issues: [] }, {}, []);
		expect(summary).toEqual({ message: "", missingRequired: [] });
	});

	it("uses the first issue as the headline and reports missing required fields", () => {
		const { validator } = buildOutputValidator({
			properties: { a: { type: "string" }, b: { type: "string" } },
		});
		const result = validator?.validate({ a: "hi" });
		expect(result?.success).toBe(false);
		const summary = summarizeValidationFailure(result!, { a: "hi" }, validator?.requiredFields ?? []);
		expect(summary.missingRequired).toEqual(["b"]);
		expect(summary.message).toMatch(/b: is required/);
	});
});

describe("formatValidationIssueHeadline", () => {
	it("joins paths with dots and falls back to `(root)` for empty paths", () => {
		expect(
			formatValidationIssueHeadline({ path: ["files", 0, "path"], message: "is required", keyword: "required" }),
		).toBe("files.0.path: is required");
		expect(formatValidationIssueHeadline({ path: [], message: "top-level error", keyword: "type" })).toBe(
			"(root): top-level error",
		);
		expect(formatValidationIssueHeadline(undefined)).toBeUndefined();
	});
});

describe("formatAllValidationIssues", () => {
	it("joins every issue with `; ` using slash-separated paths so callers see the whole failure set", () => {
		const out = formatAllValidationIssues([
			{ path: ["files", 0, "path"], message: "is required", keyword: "required" },
			{ path: ["files", 0, "ref"], message: "must not be present", keyword: "additionalProperties" },
		]);
		expect(out).toBe("files/0/path: is required; files/0/ref: must not be present");
	});

	it("handles the empty list with a sentinel message instead of an empty string", () => {
		expect(formatAllValidationIssues(undefined)).toBe("Unknown schema validation error.");
		expect(formatAllValidationIssues([])).toBe("Unknown schema validation error.");
	});
});

describe("extractRequiredFields / computeMissingRequired", () => {
	it("extractRequiredFields returns the top-level required array or empty", () => {
		expect(extractRequiredFields({ required: ["a", "b"] })).toEqual(["a", "b"]);
		expect(extractRequiredFields({ properties: {} })).toEqual([]);
		expect(extractRequiredFields(null)).toEqual([]);
		expect(extractRequiredFields(undefined)).toEqual([]);
	});

	it("computeMissingRequired flags absent and explicit-undefined keys, treats non-objects as having all missing", () => {
		expect(computeMissingRequired(["a", "b"], { a: 1, b: 2 })).toEqual([]);
		expect(computeMissingRequired(["a", "b"], { a: 1 })).toEqual(["b"]);
		expect(computeMissingRequired(["a", "b"], { a: 1, b: undefined })).toEqual(["b"]);
		expect(computeMissingRequired(["a"], null)).toEqual(["a"]);
		expect(computeMissingRequired(["a"], 42)).toEqual([]);
		expect(computeMissingRequired(["a"], [])).toEqual([]);
		expect(computeMissingRequired([], { x: 1 })).toEqual([]);
	});
});
