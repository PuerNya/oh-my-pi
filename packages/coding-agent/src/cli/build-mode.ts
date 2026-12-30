declare const __OMP_AOT__: boolean;

// Leave the identifier unresolved in bytecode: convert-aot recompiles that bundle with the define set.
export const IS_AOT = typeof __OMP_AOT__ !== "undefined" && __OMP_AOT__;

export const BUILD_MODE = IS_AOT ? "aot" : Bun.isStandaloneExecutable ? "bytecode" : "source";

/** Bun release line whose standalone module graph the AOT converter understands. */
export const AOT_BUN_SERIES = "1.5";
