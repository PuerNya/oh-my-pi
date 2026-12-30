import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import copy from "../cli/convert-aot.messages.json" with { type: "json" };
import { Args, CliUsageError, Command, Flags } from "@oh-my-pi/pi-utils/cli";
import { IS_AOT } from "../cli/build-mode";
import { convertAotHelp as commandHelp } from "../cli/command-help";
import { convertAot } from "../cli/convert-aot-cli";

const t = defineMessages(copy);

export default class ConvertAot extends Command {
	static description = commandHelp.description;
	static args = {
		input: Args.string({
			description: "Trusted omp bytecode executable to run (default: this standalone executable)",
		}),
	};
	static flags = {
		out: Flags.string({ char: "o", description: "Write AOT to a new path instead of renaming the input" }),
	};
	static examples = ["omp convert-aot", "omp convert-aot ./omp-bytecode.exe -o ./omp-aot.exe"];

	async run(): Promise<void> {
		if (IS_AOT) {
			throw new CliUsageError(t("cli.convert-aot.already"));
		}
		const { args, flags, argv } = await this.parse(ConvertAot);
		if (argv.length > 1) throw new CliUsageError(t("cli.convert-aot.single"));
		if (!args.input && !Bun.isStandaloneExecutable) {
			throw new CliUsageError(t("cli.convert-aot.trusted"));
		}
		try {
			const output = await convertAot(args.input ?? process.execPath, flags.out);
			process.stdout.write(`${output}\n`);
		} catch (error) {
			process.stderr.write(`convert-aot: ${error instanceof Error ? error.message : String(error)}\n`);
			process.exitCode = 1;
		}
	}
}
