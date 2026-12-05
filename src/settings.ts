import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { parseExtraBody, streamCommandQuery } from "./ai";
import type CommandSetPlugin from "./main";

export type QueryMode = "explain" | "generate";

export interface RecentEntry {
	query: string;
	mode: QueryMode;
	time: number;
	answer?: string;
}

export interface CommandSetSettings {
	apiUrl: string;
	apiKey: string;
	model: string;
	maxTokens: number;
	extraBody: string;
	mode: QueryMode;
	recent: RecentEntry[];
}

export const DEFAULT_SETTINGS: CommandSetSettings = {
	apiUrl: "https://api.openai.com/v1",
	apiKey: "",
	model: "gpt-4o-mini",
	maxTokens: 512,
	extraBody: "",
	mode: "explain",
	recent: [],
};

export class CommandSetSettingTab extends PluginSettingTab {
	plugin: CommandSetPlugin;
	private connectionTest: AbortController | null = null;

	constructor(app: App, plugin: CommandSetPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("API 地址")
			.setDesc("OpenAI 兼容接口的 Base URL，例如 https://api.openai.com/v1 或 https://dashscope.aliyuncs.com/compatible-mode/v1")
			.addText((text) =>
				text
					.setPlaceholder("https://api.openai.com/v1")
					.setValue(this.plugin.settings.apiUrl)
					.onChange(async (value) => {
						this.plugin.settings.apiUrl = value.trim();
						await this.persist();
					})
			);

		new Setting(containerEl)
			.setName("API Key")
			.setDesc("接口密钥，仅保存在本仓库的插件数据中。")
			.addText((text) => {
				text.inputEl.type = "password";
				text
					.setPlaceholder("sk-...")
					.setValue(this.plugin.settings.apiKey)
					.onChange(async (value) => {
						this.plugin.settings.apiKey = value.trim();
					await this.persist();
					});
			});

		new Setting(containerEl)
			.setName("模型")
			.setDesc("模型名称，例如 gpt-4o-mini、deepseek-chat、qwen-flash。")
			.addText((text) =>
				text
					.setPlaceholder("gpt-4o-mini")
					.setValue(this.plugin.settings.model)
					.onChange(async (value) => {
						this.plugin.settings.model = value.trim();
						await this.persist();
					})
			);

		new Setting(containerEl)
			.setName("最大输出 token")
			.setDesc("限制单次回答长度。0 表示使用接口默认值。")
			.addText((text) =>
				text
					.setValue(String(this.plugin.settings.maxTokens))
					.onChange(async (value) => {
						const n = Number(value);
						const valid = /^\d+$/.test(value.trim()) && Number.isSafeInteger(n);
						text.inputEl.setCustomValidity(valid ? "" : "请输入非负整数。");
						if (!valid) {
							text.inputEl.reportValidity();
							return;
						}
						this.plugin.settings.maxTokens = n;
						await this.persist();
					})
			);

		const extra = new Setting(containerEl)
			.setName("额外请求体（JSON）")
			.addTextArea((text) =>
				text
					.setPlaceholder('{"enable_thinking": false}')
					.setValue(this.plugin.settings.extraBody)
					.onChange(async (value) => {
						this.plugin.settings.extraBody = value.trim();
						this.describeExtra(extra);
						await this.persist();
					})
			);
		this.describeExtra(extra);

		const connection = new Setting(containerEl)
			.setName("测试连接")
			.setDesc("向当前 API 地址和模型发送一条测试消息。");
		connection.addButton((button) => button.setButtonText("测试连接").onClick(async () => {
			const controller = new AbortController();
			this.connectionTest?.abort();
			this.connectionTest = controller;
			button.setDisabled(true);
			connection.setDesc("测试中…");
			const started = performance.now();
			let firstText: number | undefined;
			try {
				const result = await streamCommandQuery(this.plugin.settings, "explain", "", (delta) => {
					if (delta.trim() && firstText === undefined) firstText = performance.now();
				}, controller.signal, true);
				if (controller.signal.aborted) return;
				if (firstText === undefined) throw new Error("接口未返回正文。");
				const transport = result.transport === "stream" ? "流式" :
					result.transport === "fallback" ? "非流式回退" : "非流式";
				connection.setDesc(
					`连接成功（${transport}）。首段正文 ${(firstText - started).toFixed(0)} ms，` +
					`总耗时 ${(performance.now() - started).toFixed(0)} ms。`
				);
			} catch (err) {
				if (controller.signal.aborted) return;
				connection.setDesc(`连接失败：${err instanceof Error ? err.message : String(err)}`);
			} finally {
				if (this.connectionTest === controller) {
					this.connectionTest = null;
					button.setDisabled(false);
				}
			}
		}));
	}

	hide(): void {
		this.connectionTest?.abort();
		this.connectionTest = null;
	}

	private describeExtra(setting: Setting): void {
		try {
			parseExtraBody(this.plugin.settings.extraBody);
			setting.setDesc('例如 {"enable_thinking": false} 或 {"stream": false}。留空则不添加。');
		} catch (err) {
			setting.setDesc(err instanceof Error ? err.message : String(err));
		}
	}

	private async persist(): Promise<void> {
		try {
			await this.plugin.saveSettings();
		} catch {
			new Notice("指令集设置保存失败。");
		}
	}
}
