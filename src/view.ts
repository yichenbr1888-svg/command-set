import { Component, ItemView, MarkdownRenderer, Notice, PluginSettingTab, WorkspaceLeaf, setIcon, type IconName } from "obsidian";
import type CommandSetPlugin from "./main";
import { streamCommandQuery, type QueryResponse } from "./ai";
import type { QueryMode, RecentEntry } from "./settings";

export const VIEW_TYPE_COMMAND_SET = "command-set-view";

const LAPTOP_SVG = `<svg viewBox="0 0 16 14" width="64" height="56" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="0" width="10" height="1" fill="#cbb8e8"/><rect x="2" y="1" width="1" height="8" fill="#cbb8e8"/><rect x="13" y="1" width="1" height="8" fill="#cbb8e8"/><rect x="3" y="1" width="10" height="8" fill="#241f45"/><rect x="4" y="3" width="1" height="1" fill="#7ee08a"/><rect x="5" y="4" width="1" height="1" fill="#7ee08a"/><rect x="4" y="5" width="1" height="1" fill="#7ee08a"/><rect x="7" y="5" width="3" height="1" fill="#7ee08a"/><rect x="2" y="9" width="12" height="1" fill="#cbb8e8"/><rect x="1" y="10" width="14" height="2" fill="#a98fd6"/><rect x="0" y="12" width="16" height="1" fill="#8a6fc0"/><rect x="6" y="10" width="4" height="1" fill="#8a6fc0"/></svg>`;

const TERMINAL_SVG = `<svg viewBox="0 0 12 10" width="18" height="15" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="12" height="10" fill="#241f45"/><rect x="1" y="1" width="10" height="8" fill="#3a3357"/><rect x="2" y="3" width="1" height="1" fill="#7ee08a"/><rect x="3" y="4" width="1" height="1" fill="#7ee08a"/><rect x="2" y="5" width="1" height="1" fill="#7ee08a"/><rect x="5" y="5" width="3" height="1" fill="#e8c15a"/></svg>`;

const RUN_SVG = `<svg viewBox="0 0 8 8" width="14" height="14" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg"><rect x="1" y="0" width="2" height="8" fill="#241f45"/><rect x="3" y="1" width="2" height="6" fill="#241f45"/><rect x="5" y="2" width="2" height="4" fill="#241f45"/><rect x="7" y="3" width="1" height="2" fill="#241f45"/></svg>`;

interface AppSetting {
	open(): void;
	openTab(tab: PluginSettingTab): void;
}

function appendSvg(el: HTMLElement, markup: string): void {
	const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
	el.appendChild(el.ownerDocument.importNode(parsed.documentElement, true));
}


interface QueryState {
	query: string;
	mode: QueryMode;
	controller?: AbortController;
	running: boolean;
	complete: boolean;
	text: string;
	paintedText: string;
	painting: boolean;
	startedAt: number;
	firstTextAt?: number;
	firstShownAt?: number;
	endedAt?: number;
	response?: QueryResponse;
}

export class CommandSetView extends ItemView {
	plugin: CommandSetPlugin;
	private inputEl!: HTMLInputElement;
	private caretEl!: HTMLElement;
	private composing = false;
	private caretMeasure: CanvasRenderingContext2D | null = null;
	private modeBtn!: HTMLButtonElement;
	private searchBtn!: HTMLButtonElement;
	private resultPanel!: HTMLElement;
	private resultTitle!: HTMLElement;
	private resultBody!: HTMLElement;
	private resultStatus!: HTMLElement;
	private resultTiming!: HTMLElement;
	private cancelBtn!: HTMLButtonElement;
	private copyBtn!: HTMLButtonElement;
	private retryBtn!: HTMLButtonElement;
	private recentList!: HTMLElement;
	private clearBtn!: HTMLButtonElement;
	private state: QueryState | null = null;
	private renderTimer: number | null = null;
	private renderComponent: Component | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: CommandSetPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_COMMAND_SET;
	}

	getDisplayText(): string {
		return "指令集";
	}

	getIcon(): string {
		return "terminal";
	}

	onOpen(): Promise<void> {
		this.build();
		this.renderRecent();
		return Promise.resolve();
	}

	onClose(): Promise<void> {
		this.resetState();
		return Promise.resolve();
	}

	private build(): void {
		const page = this.contentEl;
		page.empty();
		page.addClass("cs-page");

		const topbar = page.createDiv({ cls: "cs-topbar" });
		const settingsBtn = topbar.createEl("button", { cls: "cs-btn cs-settings-btn", attr: { type: "button" } });
		setIcon(settingsBtn, "settings");
		settingsBtn.createSpan({ text: "设置" });
		settingsBtn.addEventListener("click", () => {
			const setting = (this.app as unknown as { setting: AppSetting }).setting;
			setting.open();
			setting.openTab(this.plugin.settingTab);
		});

		const hero = page.createDiv({ cls: "cs-hero" });
		appendSvg(hero.createDiv({ cls: "cs-hero-icon" }), LAPTOP_SVG);
		hero.createEl("h1", { cls: "cs-title", text: "指令集" });
		hero.createDiv({ cls: "cs-underline" });

		const searchRow = page.createDiv({ cls: "cs-search-row" });
		this.modeBtn = this.createIconButton(searchRow, "search", "切换模式", "cs-mode-btn");
		this.modeBtn.addEventListener("click", (event) => {
			this.toggleMode();
			if (event.detail > 0) this.inputEl.focus();
		});
		this.updateModeButton();

		const searchPanel = searchRow.createDiv({ cls: "cs-panel cs-search-panel" });
		const screen = searchPanel.createDiv({ cls: "cs-screen" });

		const inputWrap = screen.createDiv({ cls: "cs-input-wrap" });
		inputWrap.createSpan({ cls: "cs-prompt", text: ">", attr: { "aria-hidden": "true" } });
		const inputField = inputWrap.createDiv({ cls: "cs-input-field" });
		this.inputEl = inputField.createEl("input", {
			cls: "cs-input",
			attr: {
				type: "text", spellcheck: "false", autocomplete: "off",
				"aria-label": "查询内容", "aria-keyshortcuts": "Tab",
				title: "Tab 切换模式，Esc 移到搜索按钮",
			},
		});
		this.caretEl = inputField.createSpan({
			cls: "cs-input-caret cs-hidden", attr: { "aria-hidden": "true" },
		});
		this.composing = false;
		for (const name of ["focus", "blur", "input", "keyup", "click", "select", "scroll"]) {
			this.inputEl.addEventListener(name, () => this.updateCaret());
		}
		this.inputEl.addEventListener("compositionstart", () => {
			this.composing = true;
			this.updateCaret();
		});
		this.inputEl.addEventListener("compositionend", () => {
			this.composing = false;
			this.updateCaret();
		});
		this.searchBtn = screen.createEl("button", {
			cls: "cs-btn cs-search-btn",
			attr: { "aria-label": "搜索", type: "button" },
		});
		appendSvg(this.searchBtn, RUN_SVG);
		this.inputEl.addEventListener("keydown", (event) => {
			if (event.isComposing) return;
			if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
				event.preventDefault();
				if (!event.repeat) this.toggleMode();
			} else if (event.key === "Enter") {
				event.preventDefault();
				void this.run(this.inputEl.value, this.plugin.settings.mode);
			} else if (event.key === "Escape") {
				event.preventDefault();
				this.searchBtn.focus();
			}
		});
		this.searchBtn.addEventListener("click", () => void this.run(this.inputEl.value, this.plugin.settings.mode));

		this.resultPanel = page.createDiv({ cls: "cs-panel cs-result-panel cs-hidden" });
		const resultHead = this.resultPanel.createDiv({ cls: "cs-result-head" });
		this.resultTitle = resultHead.createSpan({ cls: "cs-result-title" });
		const actions = resultHead.createDiv({ cls: "cs-result-actions" });
		this.cancelBtn = actions.createEl("button", {
			cls: "cs-btn cs-hidden", text: "取消", attr: { type: "button" },
		});
		this.cancelBtn.addEventListener("click", () => {
			if (this.state?.running) this.cancel(this.state);
		});
		this.copyBtn = this.createIconButton(actions, "copy", "复制回答", "cs-hidden");
		this.copyBtn.addEventListener("click", () => {
			if (this.state?.complete) void this.copy(this.state.text);
		});
		this.retryBtn = this.createIconButton(actions, "rotate-cw", "重新查询", "cs-hidden");
		this.retryBtn.addEventListener("click", () => {
			if (this.state) void this.run(this.state.query, this.state.mode);
		});
		this.resultStatus = this.resultPanel.createDiv({
			cls: "cs-result-status cs-hidden", attr: { role: "status" },
		});
		this.resultBody = this.resultPanel.createDiv({ cls: "cs-result-body", attr: { "aria-busy": "false" } });
		this.resultTiming = this.resultPanel.createDiv({ cls: "cs-result-timing cs-hidden" });

		const recentPanel = page.createDiv({ cls: "cs-panel cs-recent-panel" });
		const recentHead = recentPanel.createDiv({ cls: "cs-recent-head" });
		const recentIcon = recentHead.createSpan({ cls: "cs-recent-head-icon" });
		setIcon(recentIcon, "history");
		recentHead.createSpan({ cls: "cs-recent-title", text: "查询历史" });
		recentHead.createDiv({ cls: "cs-recent-rule" });
		this.clearBtn = recentHead.createEl("button", {
			cls: "cs-btn cs-clear-btn", text: "清空", attr: { type: "button" },
		});
		this.clearBtn.addEventListener("click", () => {
			this.plugin.historyRevision++;
			this.plugin.settings.recent = [];
			if (this.state && !this.state.controller) {
				this.resetState();
				this.resultBody.empty();
				this.resultPanel.addClass("cs-hidden");
			}
			this.renderRecent();
			void this.persist("历史记录清空后保存失败。");
		});
		this.recentList = recentPanel.createDiv({ cls: "cs-recent-list" });
	}

	private createIconButton(parent: HTMLElement, icon: IconName, label: string, cls: string): HTMLButtonElement {
		const button = parent.createEl("button", {
			cls: "cs-icon-btn " + cls,
			attr: { type: "button", title: label, "aria-label": label },
		});
		setIcon(button, icon);
		return button;
	}

	private updateCaret(): void {
		const input = this.inputEl;
		const offset = input.selectionStart;
		const show = input.ownerDocument.activeElement === input && !this.composing &&
			offset !== null && offset === input.selectionEnd;
		let left: number | null = null;
		if (show) {
			this.caretMeasure ??= createEl("canvas").getContext("2d");
			if (this.caretMeasure) {
				const font = input.win.getComputedStyle(input);
				this.caretMeasure.font = font.font || [font.fontStyle, font.fontWeight, font.fontSize, font.fontFamily].join(" ");
				const width = this.caretMeasure.measureText(input.value.slice(0, offset)).width;
				left = Math.max(0, Math.min(width - input.scrollLeft, input.clientWidth - 3));
				this.caretEl.style.left = left + "px";
			}
		}
		input.toggleClass("cs-input-custom-caret", left !== null);
		this.caretEl.toggleClass("cs-hidden", left === null);
	}

	private toggleMode(): void {
		this.setMode(this.plugin.settings.mode === "generate" ? "explain" : "generate");
	}

	private setMode(mode: QueryMode): void {
		if (this.plugin.settings.mode === mode) return;
		this.plugin.settings.mode = mode;
		this.updateModeButton();
		void this.persist("查询模式保存失败。");
	}

	private updateModeButton(): void {
		const generating = this.plugin.settings.mode === "generate";
		const label = generating ? "当前：生成，切换为解释" : "当前：解释，切换为生成";
		setIcon(this.modeBtn, generating ? "sparkles" : "search");
		this.modeBtn.setAttribute("aria-label", label);
		this.modeBtn.setAttribute("title", label);
	}

	private resetState(): void {
		const previous = this.state;
		this.state = null;
		previous?.controller?.abort();
		this.clearRenderTimer();
		this.removeRenderedComponent();
	}

	private showResult(query: string, mode: QueryMode, controller?: AbortController): QueryState {
		this.resetState();
		this.inputEl.value = query;
		this.updateCaret();
		const state: QueryState = {
			query, mode, controller, running: !!controller, complete: false,
			text: "", paintedText: "", painting: false, startedAt: performance.now(),
		};
		this.state = state;
		this.resultPanel.removeClass("cs-hidden");
		this.resultTitle.setText(mode === "generate" ? "生成指令" : "解释指令");
		this.resultBody.empty();
		this.resultTiming.addClass("cs-hidden");
		this.setStatus(controller ? "查询中…" : "");
		this.updateActions(state);
		return state;
	}

	private async run(rawQuery: string, mode: QueryMode): Promise<void> {
		const query = rawQuery.trim();
		if (!query || (this.state?.running && this.state.query === query && this.state.mode === mode)) return;
		this.setMode(mode);
		const controller = new AbortController();
		const state = this.showResult(query, mode, controller);
		const historyRevision = this.plugin.historyRevision;
		try {
			state.response = await streamCommandQuery(this.plugin.settings, mode, query, (delta) => {
				if (this.state !== state || !state.running) return;
				if (state.firstTextAt === undefined && delta.trim()) {
					state.firstTextAt = performance.now();
					this.setStatus("生成回答中…");
				}
				state.text += delta;
				this.scheduleRender(state);
			}, controller.signal);
			if (this.state !== state || !state.running) return;
			state.endedAt = performance.now();
			if (!state.text.trim()) {
				state.text = "";
				this.setStatus("接口未返回内容。", true);
			} else if (state.response.finishReason && state.response.finishReason !== "stop") {
				const detail = state.response.finishReason === "length"
					? "输出达到长度上限，结果可能不完整。"
					: "接口提前结束了回答，结果可能不完整。";
				this.setStatus(detail, true);
			} else {
				state.complete = true;
				this.setStatus("");
				if (historyRevision === this.plugin.historyRevision) this.saveAnswer(state);
			}
		} catch (err) {
			if (this.state !== state || !state.running) return;
			state.endedAt = performance.now();
			this.setStatus(err instanceof Error ? err.message : String(err), true);
		} finally {
			if (this.state === state && state.running) this.finish(state);
		}
	}

	private cancel(state: QueryState): void {
		state.controller?.abort();
		state.endedAt = performance.now();
		this.setStatus("已取消。");
		this.finish(state);
	}

	private finish(state: QueryState): void {
		state.running = false;
		this.clearRenderTimer();
		this.updateActions(state);
		this.updateTiming(state);
		if (state.text.trim()) void this.paint(state);
	}

	private setStatus(message: string, error = false): void {
		this.resultStatus.setText(message);
		this.resultStatus.toggleClass("cs-hidden", !message);
		this.resultStatus.toggleClass("cs-error", error);
	}

	private updateActions(state: QueryState): void {
		this.resultBody.setAttribute("aria-busy", String(state.running));
		this.cancelBtn.toggleClass("cs-hidden", !state.running);
		this.retryBtn.toggleClass("cs-hidden", state.running);
		this.copyBtn.toggleClass("cs-hidden", !state.complete);
		this.resultBody.querySelectorAll<HTMLButtonElement>(".cs-code-copy").forEach((button) => {
			button.disabled = !state.complete || state.paintedText !== state.text;
		});
	}

	private updateTiming(state: QueryState): void {
		if (state.endedAt === undefined || !state.response) return;
		const transport = state.response.transport === "stream" ? "流式" :
			state.response.transport === "fallback" ? "非流式回退" : "非流式";
		const metrics = [transport];
		if (state.firstTextAt !== undefined) {
			metrics.push("首段正文 " + (state.firstTextAt - state.startedAt).toFixed(0) + " ms");
			if (state.firstShownAt !== undefined) {
				metrics.push("显示等待 " + (state.firstShownAt - state.firstTextAt).toFixed(0) + " ms");
			}
		}
		metrics.push("请求 " + (state.endedAt - state.startedAt).toFixed(0) + " ms");
		this.resultTiming.setText(metrics.join(" · "));
		this.resultTiming.removeClass("cs-hidden");
	}

	private clearRenderTimer(): void {
		if (this.renderTimer === null) return;
		window.clearTimeout(this.renderTimer);
		this.renderTimer = null;
	}

	private scheduleRender(state: QueryState): void {
		if (this.renderTimer !== null || state.painting) return;
		this.renderTimer = window.setTimeout(() => {
			this.renderTimer = null;
			void this.paint(state);
		}, 80);
	}

	private async paint(state: QueryState): Promise<void> {
		if (this.state !== state || state.painting || !state.text.trim() || state.text === state.paintedText) return;
		state.painting = true;
		const text = state.text;
		const holder = createDiv();
		const component = this.addChild(new Component());
		let rendered = false;
		try {
			await MarkdownRenderer.render(this.app, text, holder, "", component);
			if (this.state !== state) return;
			if (!state.running && text !== state.text) return;
			this.decorateCodeBlocks(holder, state);
			this.removeRenderedComponent();
			this.resultBody.replaceChildren(holder);
			this.renderComponent = component;
			rendered = true;
			state.paintedText = text;
			if (state.firstTextAt !== undefined && state.firstShownAt === undefined) {
				state.firstShownAt = performance.now();
				this.updateTiming(state);
			}
		} catch {
			if (this.state !== state) return;
			this.removeRenderedComponent();
			const fallback = createDiv({ cls: "cs-plain-result", text });
			this.resultBody.replaceChildren(fallback);
			state.paintedText = text;
			if (state.firstTextAt !== undefined && state.firstShownAt === undefined) {
				state.firstShownAt = performance.now();
				this.updateTiming(state);
			}
		} finally {
			if (!rendered) this.removeChild(component);
			state.painting = false;
			if (this.state === state && text !== state.text) {
				if (state.running) this.scheduleRender(state);
				else void this.paint(state);
			}
		}
	}

	private removeRenderedComponent(): void {
		if (!this.renderComponent) return;
		this.removeChild(this.renderComponent);
		this.renderComponent = null;
	}

	private decorateCodeBlocks(root: HTMLElement, state: QueryState): void {
		for (const pre of Array.from(root.querySelectorAll("pre"))) {
			const code = pre.querySelector("code");
			if (!code) continue;
			for (const child of Array.from(pre.children)) {
				if (child !== code) child.remove();
			}
			pre.removeAttribute("data-lang");
			const button = this.createIconButton(pre, "copy", "复制代码", "cs-code-copy");
			button.disabled = !state.complete;
			button.addEventListener("click", () => {
				if (this.state === state && state.complete && state.paintedText === state.text) {
					void this.copy((code.textContent ?? "").replace(/\n$/, ""));
				}
			});
		}
	}

	private async copy(text: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(text);
			new Notice("已复制");
		} catch {
			new Notice("复制失败");
		}
	}

	private saveAnswer(state: QueryState): void {
		const { query, mode, text } = state;
		const rest = this.plugin.settings.recent.filter((entry) => entry.query !== query || entry.mode !== mode);
		this.plugin.settings.recent = [{ query, mode, time: Date.now(), answer: text }, ...rest];
		this.renderRecent();
		void this.persist("回答已显示，但历史记录保存失败。");
	}

	private async persist(errorMessage: string): Promise<void> {
		try {
			await this.plugin.saveSettings();
		} catch {
			new Notice(errorMessage);
		}
	}

	private openHistory(entry: RecentEntry): void {
		this.setMode(entry.mode);
		const state = this.showResult(entry.query, entry.mode);
		if (typeof entry.answer !== "string" || !entry.answer.trim()) {
			this.setStatus("旧记录没有保存回答，可点击「重新查询」。");
			return;
		}
		state.text = entry.answer;
		state.complete = true;
		this.setStatus("已保存的回答");
		this.updateActions(state);
		void this.paint(state);
	}

	private renderRecent(): void {
		this.recentList.empty();
		const recent = this.plugin.settings.recent;
		this.clearBtn.disabled = recent.length === 0;
		if (!recent.length) {
			this.recentList.createDiv({ cls: "cs-recent-empty", text: "暂无搜索记录" });
			return;
		}
		for (const entry of recent) {
			const item = this.recentList.createEl("button", {
				cls: "cs-recent-item",
				attr: { type: "button", title: entry.query },
			});
			appendSvg(item.createSpan({ cls: "cs-recent-icon" }), TERMINAL_SVG);
			item.createSpan({ cls: "cs-recent-query", text: entry.query });
			item.createSpan({
				cls: "cs-recent-mode",
				text: entry.mode === "generate" ? "生成" : "解释",
			});
			const hist = item.createSpan({ cls: "cs-recent-hist", attr: { "aria-hidden": "true" } });
			setIcon(hist, "history");
			item.addEventListener("click", () => this.openHistory(entry));
		}
	}
}

