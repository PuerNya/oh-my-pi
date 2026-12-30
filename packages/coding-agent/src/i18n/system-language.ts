import type { dlopen } from "bun:ffi";
import { ffi } from "@oh-my-pi/pi-utils/bun/builtin";

function windowsLanguage(open: typeof dlopen): string | undefined {
	const kernel = open("kernel32.dll", {
		GetUserPreferredUILanguages: { args: ["u32", "ptr", "ptr", "ptr"], returns: "i32" },
	});
	try {
		const { GetUserPreferredUILanguages } = kernel.symbols;
		const MUI_LANGUAGE_NAME = 0x8;
		const count = new Uint32Array(1);
		const size = new Uint32Array(1);
		// The API sizes the whole double-NUL-terminated list in UTF-16 code units.
		if (!GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, count, null, size) || !size[0]) return;
		const names = Buffer.alloc(size[0] * 2);
		if (!GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, count, names, size) || !count[0]) return;
		const end = names.indexOf("\0", 0, "utf16le");
		if (end > 0) return names.toString("utf16le", 0, end);
	} finally {
		kernel.close();
	}
}

function macLanguage(open: typeof dlopen): string | undefined {
	const framework = open("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
		CFLocaleCopyPreferredLanguages: { args: [], returns: "ptr" },
		CFArrayGetCount: { args: ["ptr"], returns: "i64" },
		CFArrayGetValueAtIndex: { args: ["ptr", "i64"], returns: "ptr" },
		CFStringGetLength: { args: ["ptr"], returns: "i64" },
		CFStringGetCString: { args: ["ptr", "ptr", "i64", "u32"], returns: "u8" },
		CFRelease: { args: ["ptr"], returns: "void" },
	});
	try {
		const cf = framework.symbols;
		const languages = cf.CFLocaleCopyPreferredLanguages();
		if (!languages) return;
		try {
			if (cf.CFArrayGetCount(languages) === 0n) return;
			const first = cf.CFArrayGetValueAtIndex(languages, 0);
			if (!first) return;
			const kCFStringEncodingASCII = 0x0600;
			const name = Buffer.alloc(Number(cf.CFStringGetLength(first)) + 1);
			if (cf.CFStringGetCString(first, name, name.length, kCFStringEncodingASCII)) {
				return name.toString("ascii", 0, name.length - 1);
			}
		} finally {
			cf.CFRelease(languages);
		}
	} finally {
		framework.close();
	}
}

/** Read the user's first display language. Undefined lets the caller fall back to Intl. */
export function systemLanguage(platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | undefined {
	if (platform !== "win32" && platform !== "darwin") return env.LC_ALL || env.LC_MESSAGES || env.LANG;
	if (!ffi.isAvailable) return;
	try {
		const open = ffi.dlopen as typeof dlopen;
		return platform === "win32" ? windowsLanguage(open) : macLanguage(open);
	} catch {
		// A restricted runtime can deny access to the platform library.
		return;
	}
}
