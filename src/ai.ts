
import { requestUrl } from "obsidian";
import type { CommandSetSettings, QueryMode } from "./settings";

const FORMAT_RULES =
	"只输出结论，不输出任何推理过程；不写开场白、不复述用户输入、不做总结；总长度不超过 120 字。";

const SYSTEM_PROMPTS: Record<QueryMode, string> = {
	explain: "你是命令行专家。解释给定的 MySQL、Linux、Docker 或 Git 等指令。" +
		"用 Markdown 输出 **作用**（一句话）、**参数**（只列实际出现的参数，无参数则省略）和 **示例**（单个代码块）。" +
		FORMAT_RULES,
	generate: "你是命令行专家。根据用户的需求，给出一条最合适的指令，放在一个 Markdown 代码块中。" +
		"然后用 **说明** 简述作用，有重要风险时补一句。" + FORMAT_RULES,
};

const REQUEST_TIMEOUT_MS = 45_000;
const FALLBACK_TTL_MS = 5 * 60_000;
const fallbackUntil = new Map<string, number>();

type Transport = "stream" | "configured" | "fallback" | "json";

export interface QueryResponse {
	transport: Transport;
	finishReason?: string;
}

interface ChatResponse {
	choices?: {
		delta?: { content?: string };
		message?: { content?: string };
		finish_reason?: string | null;
	}[];
	error?: { message?: string };
}

class StreamConnectionError extends Error {}

function abortError(): DOMException {
	return new DOMException("已取消。", "AbortError");
}

function timeoutError(): Error {
	return new Error("请求超时，请检查网络或重试。");
}

function httpError(status: number, body: string): Error {
	if (status === 401 || status === 403) {
		return new Error("接口返回 " + status + "，请检查 API Key 和模型访问权限。");
	}
	if (status === 429) return new Error("接口限流或额度不足（429），请稍后重试或检查额度。");
	return new Error("接口返回 " + status + "：" + body.slice(0, 180));
}

export function parseExtraBody(raw: string): Record<string, unknown> {
	if (!raw.trim()) return {};
	let extra: unknown;
	try {
		extra = JSON.parse(raw);
	} catch {
		throw new Error("额外请求体不是合法的 JSON。");
	}
	if (!extra || typeof extra !== "object" || Array.isArray(extra)) {
		throw new Error("额外请求体必须是一个 JSON 对象。");
	}
	const body = extra as Record<string, unknown>;
	if (Object.prototype.hasOwnProperty.call(body, "model") ||
		Object.prototype.hasOwnProperty.call(body, "messages")) {
		throw new Error("额外请求体不能覆盖 model 或 messages。");
	}
	if ("stream" in body && typeof body.stream !== "boolean") {
		throw new Error("额外请求体中的 stream 必须是 true 或 false。");
	}
	for (const key of ["max_tokens", "max_completion_tokens"]) {
		const value = body[key];
		if (value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)) {
			throw new Error(key + " 必须是正整数。");
		}
	}
	if ("max_tokens" in body && "max_completion_tokens" in body) {
		throw new Error("请只设置 max_tokens 或 max_completion_tokens 中的一项。");
	}
	return body;
}

function endpoint(apiUrl: string): string {
	if (!apiUrl.trim()) throw new Error("请先在设置中填写 API 地址。");
	let url: URL;
	try {
		url = new URL(apiUrl.trim());
	} catch {
		throw new Error("API 地址无效，请填写完整的 HTTP 或 HTTPS 地址。");
	}
	if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash) {
		throw new Error("API 地址必须使用 HTTP 或 HTTPS，且不能包含用户名、密码或片段。");
	}
	const path = url.pathname.replace(/\/+$/, "");
	url.pathname = path.endsWith("/chat/completions") ? path : path + "/chat/completions";
	return url.toString();
}

function readJsonResponse(value: unknown, onDelta: (text: string) => void): string | undefined {
	const response = value as ChatResponse | null;
	if (response?.error) throw new Error(response.error.message || "接口返回了错误。");
	const choice = response?.choices?.[0];
	const content = choice?.message?.content;
	if (typeof content === "string" && content.length > 0) onDelta(content);
	return choice?.finish_reason ?? undefined;
}

function streamViaXhr(
	url: string,
	headers: Record<string, string>,
	body: Record<string, unknown>,
	onDelta: (text: string) => void,
	signal: AbortSignal
): Promise<QueryResponse> {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("POST", url);
		xhr.timeout = REQUEST_TIMEOUT_MS;
		for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
		let processed = 0;
		let buffer = "";
		let settled = false;
		let receivedHeaders = false;
		let receivedText = false;
		let finishReason: string | undefined;
		let eventName = "";
		let dataLines: string[] = [];
		const abort = () => xhr.abort();
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener("abort", abort);
			fn();
		};
		const settleStream = () => finish(() => resolve({ transport: "stream", finishReason }));
		const dispatchEvent = (): boolean => {
			const payload = dataLines.join("\n").trim();
			const isError = eventName === "error";
			dataLines = [];
			eventName = "";
			if (payload === "[DONE]") {
				settleStream();
				return true;
			}
			let chunk: ChatResponse | null = null;
			if (payload) {
				try {
					chunk = JSON.parse(payload) as ChatResponse | null;
				} catch {
					if (!isError) throw new Error("接口返回了无效的流式数据。");
				}
			}
			if (isError || chunk?.error) {
				throw new Error(chunk?.error?.message || "接口报告流式输出失败。");
			}
			const choice = chunk?.choices?.[0];
			const delta = choice?.delta?.content;
			if (typeof delta === "string" && delta.length > 0) {
				receivedText = true;
				onDelta(delta);
			}
			if (typeof choice?.finish_reason === "string") finishReason = choice.finish_reason;
			return false;
		};
		const hasCompleteJson = (): boolean => {
			try {
				JSON.parse(dataLines.join("\n"));
				return true;
			} catch {
				return false;
			}
		};
		const handleLine = (line: string): boolean => {
			line = line.replace(/\r$/, "");
			if (!line) return dispatchEvent();
			if (line.startsWith("event:")) eventName = line.slice(6).trim();
			if (line.startsWith("data:")) {
				const data = line.slice(5).trimStart();
				// Some compatible endpoints send each JSON object on its own line.
				if (dataLines.length > 0 && hasCompleteJson()) {
					if (dispatchEvent()) return true;
				}
				dataLines.push(data);
				if (data.trim() === "[DONE]") return dispatchEvent();
			}
			return false;
		};
		const consume = () => {
			const text = xhr.responseText;
			buffer += text.slice(processed);
			processed = text.length;
			let newline = buffer.indexOf("\n");
			while (newline >= 0) {
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 1);
				if (handleLine(line)) return;
				newline = buffer.indexOf("\n");
			}
		};
		const fail = (err: unknown) => {
			finish(() => reject(err instanceof Error ? err : new Error(String(err))));
			xhr.abort();
		};
		xhr.onreadystatechange = () => {
			if (xhr.readyState >= 2 && xhr.status !== 0) receivedHeaders = true;
		};
		const isJson = () => /\bjson\b/i.test(xhr.getResponseHeader("Content-Type") ?? "") ||
			xhr.responseText.trimStart().startsWith("{");
		xhr.onprogress = () => {
			if (settled || xhr.status < 200 || xhr.status >= 300 || isJson()) return;
			try {
				consume();
			} catch (err) {
				fail(err);
			}
		};
		xhr.onload = () => {
			if (settled) return;
			try {
				if (xhr.status === 0) {
					if (receivedHeaders || receivedText) throw new Error("连接中断，输出可能不完整。");
					throw new StreamConnectionError("无法连接流式接口。");
				}
				if (xhr.status < 200 || xhr.status >= 300) throw httpError(xhr.status, xhr.responseText);
				if (isJson()) {
					const reason = readJsonResponse(JSON.parse(xhr.responseText) as unknown, onDelta);
					finish(() => resolve({ transport: "json", finishReason: reason }));
					return;
				}
				consume();
				if (settled || (buffer && handleLine(buffer)) || dispatchEvent()) return;
				if (receivedText && !finishReason) throw new Error("流式响应中断，输出可能不完整。");
				settleStream();
			} catch (err) {
				fail(err);
			}
		};
		xhr.onerror = () => finish(() => reject(receivedHeaders || receivedText
			? new Error("连接中断，输出可能不完整。")
			: new StreamConnectionError("无法连接流式接口。")));
		xhr.ontimeout = () => finish(() => reject(timeoutError()));
		xhr.onabort = () => finish(() => reject(abortError()));
		signal.addEventListener("abort", abort, { once: true });
		try {
			xhr.send(JSON.stringify(body));
		} catch (err) {
			fail(err);
		}
	});
}

async function requestOnce(
	url: string,
	headers: Record<string, string>,
	body: Record<string, unknown>,
	transport: "configured" | "fallback",
	onDelta: (text: string) => void,
	signal: AbortSignal
): Promise<QueryResponse> {
	if (signal.aborted) throw abortError();
	let timer: number | undefined;
	let abort: (() => void) | undefined;
	// Obsidian requestUrl has no AbortSignal support. Bound the caller's wait and ignore late replies.
	try {
		const interrupted = new Promise<never>((_resolve, reject) => {
			abort = () => reject(abortError());
			signal.addEventListener("abort", abort, { once: true });
			timer = window.setTimeout(() => reject(timeoutError()), REQUEST_TIMEOUT_MS);
		});
		const request = Promise.resolve().then(() => {
			if (signal.aborted) throw abortError();
			return requestUrl({
				url, method: "POST", headers, body: JSON.stringify({ ...body, stream: false }), throw: false,
			});
		});
		const res = await Promise.race([request, interrupted]);
		if (signal.aborted) throw abortError();
		if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.text);
		return { transport, finishReason: readJsonResponse(res.json as unknown, onDelta) };
	} finally {
		if (timer !== undefined) window.clearTimeout(timer);
		if (abort) signal.removeEventListener("abort", abort);
	}
}

export async function streamCommandQuery(
	settings: CommandSetSettings,
	mode: QueryMode,
	input: string,
	onDelta: (text: string) => void,
	signal: AbortSignal,
	testConnection = false
): Promise<QueryResponse> {
	if (signal.aborted) throw abortError();
	const url = endpoint(settings.apiUrl);
	const model = settings.model.trim();
	if (!model) throw new Error("请先在设置中填写模型名称。");
	const extra = parseExtraBody(settings.extraBody);
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (settings.apiKey) headers.Authorization = "Bearer " + settings.apiKey;
	const body: Record<string, unknown> = {
		stream: true,
		...extra,
		model,
		messages: testConnection
			? [{ role: "user", content: "Reply with: OK" }]
			: [{ role: "system", content: SYSTEM_PROMPTS[mode] }, { role: "user", content: input }],
	};
	if (settings.maxTokens > 0 && !("max_tokens" in extra) && !("max_completion_tokens" in extra)) {
		body.max_tokens = settings.maxTokens;
	}

	if (body.stream === false) return requestOnce(url, headers, body, "configured", onDelta, signal);
	if ((fallbackUntil.get(url) ?? 0) > Date.now()) {
		return requestOnce(url, headers, body, "fallback", onDelta, signal);
	}
	fallbackUntil.delete(url);
	try {
		return await streamViaXhr(url, headers, body, onDelta, signal);
	} catch (err) {
		if (!(err instanceof StreamConnectionError) || signal.aborted) throw err;
		const result = await requestOnce(url, headers, body, "fallback", onDelta, signal);
		fallbackUntil.set(url, Date.now() + FALLBACK_TTL_MS);
		return result;
	}
}

