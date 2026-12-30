/** The Settings sheet: connection, session defaults, appearance, suggestions, shortcuts, keyboard and installs. */
import { t } from "../locale";
import { Pencil, Play, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import type {
	PanelInstall,
	PanelSettings,
	RelayStatus,
	Shortcut,
	TabContext,
} from "../../messages";
import { scheduleCaption } from "../schedule";
import type { PanelWorker } from "../session";
import { DEFAULT_SUGGESTIONS, type Stored, sortShortcuts } from "../storage";
import { hostOf } from "../tab-context";
import { Sheet, Toggle } from "../ui";

const TOGGLE_COMMAND = "toggle-side-panel";

/** An install folder that fits a row: home as `~`, and the middle elided so the telling tail stays. */
function shortDir(dir: string): string {
	const home = dir.replace(/^\/(?:Users|home)\/[^/]+/, "~");
	if (home.length <= 40) return home;
	const segments = home.split("/");
	return `${segments[0]}/…/${segments.slice(-3).join("/")}`;
}

function Section(props: { title: string; children: ReactNode }): ReactNode {
	return (
		<section className="pn-set-card">
			<h3 className="pn-set-title">{props.title}</h3>
			{props.children}
		</section>
	);
}

function Segmented<T extends string>(props: {
	value: T;
	options: readonly { value: T; label: string }[];
	label: string;
	onChange(value: T): void;
}): ReactNode {
	return (
		<div className="pn-segmented" role="radiogroup" aria-label={props.label}>
			{props.options.map((option) => (
				<button
					key={option.value}
					type="button"
					role="radio"
					aria-checked={option.value === props.value}
					className="pn-segment"
					onClick={() => props.onChange(option.value)}
				>
					{option.label}
				</button>
			))}
		</div>
	);
}

function ToggleRow(props: {
	label: string;
	hint?: string;
	checked: boolean;
	disabled?: boolean;
	onChange(next: boolean): void;
}): ReactNode {
	return (
		<div className={`pn-set-row${props.disabled ? " pn-set-row--off" : ""}`}>
			<span className="pn-set-row-copy">
				<span>{props.label}</span>
				{props.hint !== undefined && (
					<span className="pn-set-hint">{props.hint}</span>
				)}
			</span>
			<Toggle
				checked={props.checked}
				label={props.label}
				onChange={props.disabled ? () => undefined : props.onChange}
			/>
		</div>
	);
}

function Connection({ relay }: { relay: RelayStatus | null }): ReactNode {
	const version =
		relay?.extensionVersion ?? chrome.runtime.getManifest().version;
	return (
		<Section title={t("relay.connection")}>
			<div className="pn-set-status">
				<span
					className={`pn-status-dot${relay?.connected ? " pn-status-dot--ok" : ""}`}
				/>
				<span>
					{t("relay.extensionVersion", { version })} ·{" "}
					{relay?.connected ? t("relay.connected") : t("relay.connecting")}
				</span>
			</div>
			{relay !== null && !relay.connected && relay.hostError !== undefined && (
				<p className="pn-set-note">
					{t("relay.ompNativeHostUnavailableErrorIfItIsNotInstalledRun", { error: relay.hostError })}
					<code>omp browser-relay install</code>.
				</p>
			)}
			{relay !== null && !relay.connected && relay.hostError === undefined && (
				<p className="pn-set-note">
					{t("relay.stillConnectingTheOmpNativeHostMayBeMissingRun")}
					<code>omp browser-relay install</code>.
				</p>
			)}
		</Section>
	);
}

function Suggestions(props: {
	suggestions: Stored<Record<string, string[]>>;
	activeTab: TabContext | null;
}): ReactNode {
	const { value, set } = props.suggestions;
	const hosts = Object.keys(value).sort();
	const current = props.activeTab === null ? "" : hostOf(props.activeTab.url);
	const [host, setHost] = useState("");
	const add = (name: string): void => {
		const key = name.trim().toLowerCase();
		if (key === "" || key in value) return;
		set({ ...value, [key]: [...DEFAULT_SUGGESTIONS] });
		setHost("");
	};
	return (
		<Section title={t("relay.suggestions")}>
			<p className="pn-set-note">
				{t("relay.starterPromptsOnANewChatPerSiteOnePerLineTheFirstThreeShow")}
			</p>
			{hosts.map((name) => (
				<div key={name} className="pn-suggest">
					<div className="pn-suggest-head">
						<span className="pn-mono">{name}</span>
						<button
							type="button"
							className="pn-icon-btn"
							aria-label={t("relay.removeSuggestionsForName", { name })}
							onClick={() => {
								const next = { ...value };
								delete next[name];
								set(next);
							}}
						>
							<Trash2 size={13} />
						</button>
					</div>
					<textarea
						className="pn-field"
						rows={3}
						defaultValue={value[name].join("\n")}
						aria-label={t("relay.suggestionsForName", { name })}
						onBlur={(event) => {
							const prompts = event.target.value
								.split("\n")
								.map((line) => line.trim())
								.filter((line) => line !== "");
							// An emptied list would be dropped on the next read; keep the host until it is removed explicitly.
							set({
								...value,
								[name]:
									prompts.length === 0 ? [...DEFAULT_SUGGESTIONS] : prompts,
							});
						}}
					/>
				</div>
			))}
			<div className="pn-suggest-add">
				<input
					className="pn-field pn-field--mono"
					value={host}
					placeholder={current === "" ? "example.com" : current}
					aria-label={t("relay.site")}
					spellCheck={false}
					onChange={(event) => setHost(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							add(host || current);
						}
					}}
				/>
				<button
					type="button"
					className="sh-btn pn-btn"
					disabled={(host || current) === ""}
					onClick={() => add(host || current)}
				>
					<Plus size={13} /> {t("relay.addSite")}
				</button>
			</div>
		</Section>
	);
}

function KeyboardSection(): ReactNode {
	const [binding, setBinding] = useState<string | null>(null);
	const refresh = useCallback((): void => {
		void chrome.commands.getAll().then((commands) => {
			setBinding(
				commands.find((command) => command.name === TOGGLE_COMMAND)?.shortcut ??
					"",
			);
		});
	}, []);
	// The binding is changed on another page (chrome://extensions/shortcuts); re-read when the panel is seen again.
	useEffect(() => {
		refresh();
		document.addEventListener("visibilitychange", refresh);
		window.addEventListener("focus", refresh);
		return () => {
			document.removeEventListener("visibilitychange", refresh);
			window.removeEventListener("focus", refresh);
		};
	}, [refresh]);
	return (
		<Section title={t("relay.keyboard")}>
			<div className="pn-set-row">
				<span>{t("relay.openOmp")}</span>
				<span className="pn-set-row-end">
					{binding === null ? null : binding === "" ? (
						<span className="pn-set-hint">{t("relay.notSet")}</span>
					) : (
						<kbd className="pn-kbd">{binding}</kbd>
					)}
					<button
						type="button"
						className="sh-btn pn-btn"
						onClick={() =>
							void chrome.tabs.create({ url: "chrome://extensions/shortcuts" })
						}
					>
						{t("relay.change")}
					</button>
				</span>
			</div>
		</Section>
	);
}

function Installs({
	worker,
	relay,
}: {
	worker: PanelWorker;
	relay: RelayStatus | null;
}): ReactNode {
	const [installs, setInstalls] = useState<PanelInstall[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const connected = relay?.connected ?? false;
	useEffect(() => {
		if (!connected) return;
		let alive = true;
		worker.request("installs", {}).then(
			(list) => {
				if (alive) {
					setInstalls(list);
					setError(null);
				}
			},
			(reason) => {
				if (alive)
					setError(reason instanceof Error ? reason.message : String(reason));
			},
		);
		return () => {
			alive = false;
		};
	}, [worker, connected]);
	const running = relay?.extensionVersion;
	return (
		<Section title={t("relay.installs")}>
			<div className="pn-set-row">
				<span className="pn-set-row-copy">
					<span>{t("relay.thisBrowser")}</span>
					<span className="pn-set-hint pn-mono">{chrome.runtime.id}</span>
				</span>
				<span className="pn-mono pn-set-version">{running ?? t("relay.devBuild")}</span>
			</div>
			{installs?.map((install) => (
				<div key={install.dir} className="pn-set-row">
					<span className="pn-set-row-copy">
						<span className="pn-mono pn-install-dir" title={install.dir}>
							{shortDir(install.dir)}
						</span>
						{install.missing && (
							<span className="pn-set-hint pn-set-hint--err">
								{t("relay.folderIsMissing")}
							</span>
						)}
						{!install.missing &&
							running !== undefined &&
							install.version !== null &&
							install.version !== running && (
								<span className="pn-set-hint">{t("relay.reloadsWhenOmpIsIdle")}</span>
							)}
					</span>
					<span className="pn-mono pn-set-version">
						{install.version ?? t("relay.unknown")}
					</span>
				</div>
			))}
			{installs !== null && installs.length === 0 && (
				<p className="pn-set-note">
					{t("relay.noFoldersRegisteredRun")}<code>omp browser-relay install</code>{t("relay.toRegisterThisOne")}
				</p>
			)}
			{installs === null && (
				<p className="pn-set-note">
					{error ??
						(connected
							? t("relay.loading")
							: t("relay.connectToTheRelayToListRegisteredFolders"))}
				</p>
			)}
		</Section>
	);
}

/** The full-height sheet. */
export function SettingsSheet(props: {
	worker: PanelWorker;
	settings: Stored<PanelSettings>;
	suggestions: Stored<Record<string, string[]>>;
	shortcuts: readonly Shortcut[];
	relay: RelayStatus | null;
	activeTab: TabContext | null;
	onEditShortcut(shortcut: Shortcut | null): void;
	onRunShortcut(shortcut: Shortcut): void;
	onClose(): void;
}): ReactNode {
	const settings = props.settings.value;
	const [language, setLanguage] = useState(() => localStorage.getItem("omp.language") ?? "auto");
	const update = (patch: Partial<PanelSettings>): void =>
		props.settings.set({ ...settings, ...patch });
	const overlay = (patch: Partial<PanelSettings["overlay"]>): void =>
		update({ overlay: { ...settings.overlay, ...patch } });
	return (
		<Sheet title={t("relay.settings")} full onClose={props.onClose}>
			<Connection relay={props.relay} />
			<Section title={t("relay.sessions")}>
				<div className="pn-set-row pn-set-row--stack">
					<span>{t("relay.newChats")}</span>
					<Segmented
						label={t("relay.newChats")}
						value={settings.newChat}
						options={[
							{ value: "attach", label: t("relay.attachToNewestOmp") },
							{ value: "panel", label: t("relay.newPanelSession") },
						]}
						onChange={(newChat) => update({ newChat })}
					/>
				</div>
				<label className="pn-form-row">
					<span className="pn-form-label">{t("relay.panelSessionsStartIn")}</span>
					<input
						className="pn-field pn-field--mono"
						defaultValue={settings.defaultCwd}
						key={settings.defaultCwd}
						spellCheck={false}
						onBlur={(event) =>
							update({ defaultCwd: event.target.value.trim() || "~" })
						}
					/>
				</label>
			</Section>
			<Section title={t("relay.appearance")}>
				<div className="pn-set-row pn-set-row--stack">
					<span>{t("relay.language")}</span>
					<span className="pn-set-hint">{t("relay.reopenThePanelToApply")}</span>
					<Segmented
						label={t("relay.language")}
						value={language}
						options={[
							{ value: "auto", label: t("relay.browser") },
							{ value: "en-US", label: "English" },
							{ value: "zh-Hans", label: "简体中文" },
						]}
						onChange={language => {
							localStorage.setItem("omp.language", language);
							setLanguage(language);
						}}
					/>
				</div>
				<div className="pn-set-row pn-set-row--stack">
					<span>{t("relay.theme")}</span>
					<Segmented
						label={t("relay.theme")}
						value={settings.theme}
						options={[
							{ value: "system", label: t("relay.system") },
							{ value: "light", label: t("relay.light") },
							{ value: "dark", label: t("relay.dark") },
						]}
						onChange={(theme) => update({ theme })}
					/>
				</div>
				<ToggleRow
					label={t("relay.pageOverlay")}
					hint={t("relay.workingTagStopAndOpenOmpOnThePage")}
					checked={settings.overlay.enabled}
					onChange={(enabled) => overlay({ enabled })}
				/>
				<ToggleRow
					label={t("relay.arrowAndInputSymbols")}
					checked={settings.overlay.arrow}
					disabled={!settings.overlay.enabled}
					onChange={(arrow) => overlay({ arrow })}
				/>
				<ToggleRow
					label={t("relay.edgeGlow")}
					checked={settings.overlay.edge}
					disabled={!settings.overlay.enabled}
					onChange={(edge) => overlay({ edge })}
				/>
				<p className="pn-set-note">
					{t("relay.reducedMotionFollowsYourSystemSetting")}
				</p>
			</Section>
			<Suggestions
				suggestions={props.suggestions}
				activeTab={props.activeTab}
			/>
			<Section title={t("relay.shortcuts")}>
				{props.shortcuts.length === 0 && (
					<p className="pn-set-note">
						{t("relay.saveAPromptAsAShortcutThenRunItWithNameOrOnASchedule")}
					</p>
				)}
				{sortShortcuts(props.shortcuts).map((shortcut) => (
					<div key={shortcut.id} className="pn-shortcut-row">
						<span className="pn-set-row-copy">
							<span className="pn-mono">/{shortcut.name}</span>
							<span className="pn-set-hint pn-clip">
								{shortcut.prompt.replace(/\s+/g, " ")}
							</span>
							{shortcut.schedule !== undefined && (
								<span className="pn-set-hint">
									{scheduleCaption(shortcut.schedule)}
									{shortcut.lastRunError !== undefined && (
										<span className="pn-set-hint--err">
											{" "}
											· last run failed: {shortcut.lastRunError}
										</span>
									)}
								</span>
							)}
						</span>
						<button
							type="button"
							className="pn-icon-btn"
							aria-label={t("relay.runNameNow", { name: shortcut.name })}
							data-tip={t("relay.runNow")}
							data-tip-side="above"
							onClick={() => props.onRunShortcut(shortcut)}
						>
							<Play size={14} />
						</button>
						<button
							type="button"
							className="pn-icon-btn"
							aria-label={t("relay.editName", { name: shortcut.name })}
							data-tip={t("relay.edit")}
							data-tip-side="above"
							onClick={() => props.onEditShortcut(shortcut)}
						>
							<Pencil size={14} />
						</button>
					</div>
				))}
				<div className="pn-set-actions">
					<button
						type="button"
						className="sh-btn pn-btn"
						onClick={() => props.onEditShortcut(null)}
					>
						<Plus size={13} /> {t("relay.newShortcut")}
					</button>
				</div>
			</Section>
			<KeyboardSection />
			<Installs worker={props.worker} relay={props.relay} />
		</Sheet>
	);
}
