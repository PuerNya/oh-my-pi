import "@oh-my-pi/pi-utils/env";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import copy from "./help-extra.messages.json" with { type: "json" };
import chalk from "@oh-my-pi/pi-utils/chalk";
import { CONFIG_DIR_NAME } from "@oh-my-pi/pi-utils/dirs";
import { BUILTIN_TOOL_HELP, type BuiltinToolHelp } from "../tools/builtin-names";

const t = defineMessages(copy);

function renderBuiltinToolSummary(name: string, help: BuiltinToolHelp): string {
	const key = `cli.help-extra.tool.${name}`;
	const summary = Object.hasOwn(copy, key) ? t(key as keyof typeof copy) : help.summary;
	if (help.defaultState !== "detected") return summary;
	const condition = name === "find" ? t("cli.help-extra.judge") : help.detectedWhen;
	return t("cli.help-extra.condition", { summary, condition });
}

/** Lists tools in `BUILTIN_TOOL_HELP` entry order, which ranks them by how often they are used. */
function renderBuiltinTools(group: "default" | "optional"): string {
	return Object.entries(BUILTIN_TOOL_HELP)
		.filter(([, help]) => (help.defaultState === "off") === (group === "optional"))
		.map(([name, help]) => `  ${name.padEnd(14)}- ${renderBuiltinToolSummary(name, help)}`)
		.join("\n");
}

export function getExtraHelpText(): string {
	return `${chalk.bold(t("cli.help-extra.env"))}
  ${chalk.dim(t("cli.help-extra.core"))}
  ANTHROPIC_API_KEY          - ${t("security.cli.env.ANTHROPIC_API_KEY")}
  ANTHROPIC_OAUTH_TOKEN      - ${t("security.cli.env.ANTHROPIC_OAUTH_TOKEN")}
  CLAUDE_CODE_USE_FOUNDRY    - ${t("cli.help-extra.env.CLAUDE_CODE_USE_FOUNDRY")}
  FOUNDRY_BASE_URL           - ${t("cli.help-extra.env.FOUNDRY_BASE_URL")}
  ANTHROPIC_FOUNDRY_API_KEY  - ${t("security.cli.env.ANTHROPIC_FOUNDRY_API_KEY")}
  ANTHROPIC_CUSTOM_HEADERS   - ${t("cli.help-extra.env.ANTHROPIC_CUSTOM_HEADERS")}
  CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS - ${t("cli.help-extra.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS")}
  CLAUDE_CODE_CLIENT_CERT    - ${t("security.cli.env.CLAUDE_CODE_CLIENT_CERT")}
  CLAUDE_CODE_CLIENT_KEY     - ${t("security.cli.env.CLAUDE_CODE_CLIENT_KEY")}
  NODE_EXTRA_CA_CERTS        - ${t("security.cli.env.NODE_EXTRA_CA_CERTS")}
  OPENAI_API_KEY             - ${t("security.cli.env.OPENAI_API_KEY")}
  GEMINI_API_KEY             - ${t("security.cli.env.GEMINI_API_KEY")}
  COPILOT_GITHUB_TOKEN      - ${t("security.cli.env.COPILOT_GITHUB_TOKEN")}

  ${chalk.dim(t("cli.help-extra.other"))}
  AZURE_OPENAI_API_KEY       - ${t("security.cli.env.AZURE_OPENAI_API_KEY")}
  GROQ_API_KEY               - ${t("security.cli.env.GROQ_API_KEY")}
  CEREBRAS_API_KEY           - ${t("security.cli.env.CEREBRAS_API_KEY")}
  XAI_API_KEY                - ${t("security.cli.env.XAI_API_KEY")}
  OPENROUTER_API_KEY         - ${t("security.cli.env.OPENROUTER_API_KEY")}
  KILO_API_KEY               - ${t("security.cli.env.KILO_API_KEY")}
  MISTRAL_API_KEY            - ${t("security.cli.env.MISTRAL_API_KEY")}
  ZAI_API_KEY                - ${t("security.cli.env.ZAI_API_KEY")}
  UMANS_AI_CODING_PLAN_API_KEY - ${t("security.cli.env.UMANS_AI_CODING_PLAN_API_KEY")}
  ABLITERATION_API_KEY       - ${t("security.cli.env.ABLITERATION_API_KEY")}
  KIRO_API_KEY               - ${t("security.cli.env.KIRO_API_KEY")}
  UMANS_WEBSEARCH_PROVIDER    - ${t("cli.help-extra.env.UMANS_WEBSEARCH_PROVIDER")}
  MINIMAX_API_KEY            - ${t("security.cli.env.MINIMAX_API_KEY")}
  OPENCODE_API_KEY           - ${t("security.cli.env.OPENCODE_API_KEY")}
  CURSOR_ACCESS_TOKEN        - ${t("security.cli.env.CURSOR_ACCESS_TOKEN")}
  CLINE_API_KEY              - ${t("security.cli.env.CLINE_API_KEY")}
  COMMAND_CODE_API_KEY       - ${t("security.cli.env.COMMAND_CODE_API_KEY")}
  CHARM_HYPER_API_KEY        - ${t("security.cli.env.CHARM_HYPER_API_KEY")}
  AI_GATEWAY_API_KEY         - ${t("security.cli.env.AI_GATEWAY_API_KEY")}
  STEPFUN_API_KEY            - ${t("security.cli.env.STEPFUN_API_KEY")}
  STEPFUN_PLAN_API_KEY       - ${t("security.cli.env.STEPFUN_PLAN_API_KEY")}
  STEPFUN_CN_API_KEY         - ${t("security.cli.env.STEPFUN_CN_API_KEY")}
  STEPFUN_PLAN_CN_API_KEY    - ${t("security.cli.env.STEPFUN_PLAN_CN_API_KEY")}
  HELMCODE_API_KEY           - ${t("security.cli.env.HELMCODE_API_KEY")}
  WAFER_SERVERLESS_API_KEY   - ${t("security.cli.env.WAFER_SERVERLESS_API_KEY")}
  YOLO_AUTO_API_KEY          - ${t("security.cli.env.YOLO_AUTO_API_KEY")}
  SINGULARITYAPI_DEV_API_KEY - ${t("security.cli.env.SINGULARITYAPI_DEV_API_KEY")}
  SINGULARITYAPI_TECH_API_KEY - ${t("security.cli.env.SINGULARITYAPI_TECH_API_KEY")}
  ARKANECLOUD_API_KEY        - ${t("security.cli.env.ARKANECLOUD_API_KEY")}
  SCW_SECRET_KEY             - ${t("security.cli.env.SCW_SECRET_KEY")}
  OTARI_API_KEY              - ${t("security.cli.env.OTARI_API_KEY")}
  OTARI_BASE_URL             - ${t("cli.help-extra.env.OTARI_BASE_URL")}
  VERDA_INFERENCE_API_KEY    - ${t("security.cli.env.VERDA_INFERENCE_API_KEY")}
  SARVAM_API_KEY             - ${t("security.cli.env.SARVAM_API_KEY")}

  ${chalk.dim(t("cli.help-extra.cloud"))}
  AWS_PROFILE                - ${t("cli.help-extra.env.AWS_PROFILE")}
  GOOGLE_CLOUD_PROJECT       - ${t("cli.help-extra.env.GOOGLE_CLOUD_PROJECT")}
  GOOGLE_APPLICATION_CREDENTIALS - ${t("security.cli.env.GOOGLE_APPLICATION_CREDENTIALS")}

  ${chalk.dim(t("cli.help-extra.search"))}
  EXA_API_KEY                - ${t("security.cli.env.EXA_API_KEY")}
  BRAVE_API_KEY              - ${t("security.cli.env.BRAVE_API_KEY")}
  PERPLEXITY_API_KEY         - ${t("security.cli.env.PERPLEXITY_API_KEY")}
  PERPLEXITY_COOKIES         - ${t("security.cli.env.PERPLEXITY_COOKIES")}
  TAVILY_API_KEY             - ${t("security.cli.env.TAVILY_API_KEY")}
  TINYFISH_API_KEY           - ${t("security.cli.env.TINYFISH_API_KEY")}
  KEENABLE_API_KEY           - ${t("security.cli.env.KEENABLE_API_KEY")}
  SOFYA_API_KEY              - ${t("security.cli.env.SOFYA_API_KEY")}
  FIRECRAWL_API_KEY          - ${t("security.cli.env.FIRECRAWL_API_KEY")}
  ANTHROPIC_SEARCH_API_KEY   - ${t("security.cli.env.ANTHROPIC_SEARCH_API_KEY")}
  TYPESAFE_API_KEY           - ${t("security.cli.env.TYPESAFE_API_KEY")}

  ${chalk.dim(t("cli.help-extra.config"))}
  OMP_LANG                    - ${t("cli.help-extra.env.OMP_LANG")}
  OMP_PROFILE                 - ${t("cli.help-extra.env.OMP_PROFILE")}
  ${t("cli.help-extra.profile")}
  PI_CODING_AGENT_DIR        - ${t("cli.help-extra.env.PI_CODING_AGENT_DIR", { dir: CONFIG_DIR_NAME })}
  PI_PACKAGE_DIR             - ${t("cli.help-extra.env.PI_PACKAGE_DIR")}
  PI_SMOL_MODEL              - ${t("cli.help-extra.env.PI_SMOL_MODEL")}
  PI_SLOW_MODEL              - ${t("cli.help-extra.env.PI_SLOW_MODEL")}
  PI_PLAN_MODEL              - ${t("cli.help-extra.env.PI_PLAN_MODEL")}
  PI_NO_PTY                  - ${t("cli.help-extra.env.PI_NO_PTY")}
  ${t("cli.help-extra.reference")}
  ${chalk.dim("docs/environment-variables.md")}
${chalk.bold(t("cli.help-extra.builtins"))}
  ${chalk.dim(t("cli.help-extra.default"))}
${renderBuiltinTools("default")}

  ${chalk.dim(t("cli.help-extra.optional"))}
${renderBuiltinTools("optional")}

  ${t("cli.help-extra.browser")}
  ${t("cli.help-extra.computer")}

${chalk.bold(t("cli.help-extra.commands"))}
  omp agents unpack           - ${t("cli.help-extra.user")}
  omp agents unpack --project - ${t("cli.help-extra.project")}`;
}
