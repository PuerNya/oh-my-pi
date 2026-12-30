import messages from "./installer.messages.json" with { type: "json" };

function shell(text: string): string {
	const literal = text.replaceAll("'", "'\\''");
	return `'${literal.replace(/\{([a-d])\}/g, (_, name: string) => `'"$${"abcd".indexOf(name) + 2}"'`)}'`;
}

function powershell(text: string): string {
	const format = text.replace(/\{([a-d])\}/g, (_, name: string) => `{${"abcd".indexOf(name)}}`);
	// Windows PowerShell 5.1 may read a BOM-less script using the system ANSI code page.
	const ascii = format.replace(/[^ -~]|\\/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
	return `'${ascii.replaceAll("'", "''")}'`;
}

export async function syncInstallerMessages(check: boolean): Promise<void> {
	for (const ext of ["sh", "ps1"]) {
		const path = new URL(`./install.${ext}`, import.meta.url);
		const file = Bun.file(path);
		const source = await file.text();
		const newline = source.includes("\r\n") ? "\r\n" : "\n";
		const begin = `# BEGIN generated installer messages${newline}`;
		const start = source.indexOf(begin) + begin.length;
		const end = source.indexOf("# END generated installer messages");
		if (start < begin.length || end < start) throw new Error(`Missing message markers in ${path}`);
		const calls = source.slice(0, start) + source.slice(end);
		const pattern = ext === "sh" ? /\binstaller_message (\w+)/g : /\bGet-InstallerMessage (\w+)/g;
		const keys = new Set(Array.from(calls.matchAll(pattern), match => match[1]));
		const rows: string[] = [];
		for (const [id, pair] of Object.entries(messages)) {
			if (!/^installer\.\w+$/.test(id)) throw new Error(`Invalid installer message key: ${id}`);
			const key = id.slice("installer.".length);
			if (!keys.delete(key)) continue;
			const [en, zh] = pair;
			if (!en || !zh || pair.length !== 2) throw new Error(`Incomplete installer message: ${id}`);
			const slots = (text: string) =>
				text
					.match(/\{[a-d]\}/g)
					?.sort()
					.join("") ?? "";
			if (slots(en) !== slots(zh) || pair.some(text => /[{}]/.test(text.replace(/\{[a-d]\}/g, "")))) {
				throw new Error(`Invalid installer substitutions: ${id}`);
			}
			if (ext === "sh") {
				rows.push(
					`        en.${key}) printf '%s\\n' ${shell(en)} ;;`,
					`        zh.${key}) printf '%s\\n' ${shell(zh)} ;;`,
				);
			} else {
				rows.push(
					`        '${key}' { $text = if ($chinese) { ${powershell(zh)} } else { ${powershell(en)} }; break }`,
				);
			}
		}
		if (keys.size) throw new Error(`Missing installer translations: ${Array.from(keys).join(", ")}`);
		const next = source.slice(0, start) + rows.join(newline) + newline + source.slice(end);
		if (next === source) continue;
		if (check) throw new Error(`Stale installer messages: ${path}`);
		await Bun.write(file, next);
	}
}

if (import.meta.main) await syncInstallerMessages(Bun.argv.includes("--check"));
