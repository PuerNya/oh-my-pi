/** User-facing reasoning depths and opt-in modes. */
export const enum Effort {
	Minimal = "minimal",
	Low = "low",
	Medium = "medium",
	High = "high",
	XHigh = "xhigh",
	Max = "max",
	Ultra = "ultra",
	Persistent = "persistent",
}

/** Numeric budgets and automatic effort selection apply only to reasoning depths. */
export type StandardEffort = Exclude<Effort, Effort.Ultra | Effort.Persistent>;

/** Reasoning depths, least to most intensive, for ordinary models and probes. */
export const STANDARD_EFFORTS: readonly StandardEffort[] = [
	Effort.Minimal,
	Effort.Low,
	Effort.Medium,
	Effort.High,
	Effort.XHigh,
	Effort.Max,
];

/** All explicit selectors in display order. Opt-in modes are never inferred depths. */
export const THINKING_EFFORTS: readonly Effort[] = [...STANDARD_EFFORTS, Effort.Ultra, Effort.Persistent];

export function isStandardEffort(effort: Effort): effort is StandardEffort {
	return effort !== Effort.Ultra && effort !== Effort.Persistent;
}

/** Ultra enables delegation locally; inference uses one of the model's ordinary depths. */
export function resolveUltraEffort(efforts: readonly Effort[], preferred?: string): StandardEffort {
	const selected = STANDARD_EFFORTS.find(effort => effort === preferred);
	if (selected && efforts.includes(selected)) return selected;
	return STANDARD_EFFORTS.findLast(effort => efforts.includes(effort)) ?? Effort.Medium;
}
