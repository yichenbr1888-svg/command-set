import { Plugin, WorkspaceLeaf } from "obsidian";
import { CommandSetSettingTab, DEFAULT_SETTINGS, type CommandSetSettings } from "./settings";
import { CommandSetView, VIEW_TYPE_COMMAND_SET } from "./view";

export default class CommandSetPlugin extends Plugin {
	settings: CommandSetSettings;
	settingTab: CommandSetSettingTab;
	historyRevision = 0;
	private saveQueue = Promise.resolve();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.settingTab = new CommandSetSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		this.registerView(VIEW_TYPE_COMMAND_SET, (leaf) => new CommandSetView(leaf, this));
		this.addRibbonIcon("terminal", "指令集", () => {
			void this.activateView();
		});
		this.addCommand({
			id: "open",
			name: "打开查询主页",
			callback: () => {
				void this.activateView();
			},
		});
	}

	async activateView(): Promise<void> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | undefined = workspace.getLeavesOfType(VIEW_TYPE_COMMAND_SET)[0];
		if (!leaf) {
			leaf = workspace.getLeaf(false);
			await leaf.setViewState({ type: VIEW_TYPE_COMMAND_SET, active: true });
		}
		await workspace.revealLeaf(leaf);
	}

	async loadSettings(): Promise<void> {
		const data = (await this.loadData()) as Partial<CommandSetSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data ?? {});
		if (this.settings.mode !== "generate") this.settings.mode = "explain";
		this.settings.recent = Array.isArray(this.settings.recent)
			? this.settings.recent.filter((entry) => entry && typeof entry.query === "string" &&
				(entry.mode === "explain" || entry.mode === "generate"))
			: [];
	}

	saveSettings(): Promise<void> {
		const snapshot = { ...this.settings };
		const save = this.saveQueue.then(() => this.saveData(snapshot));
		this.saveQueue = save.catch(() => undefined);
		return save;
	}
}
