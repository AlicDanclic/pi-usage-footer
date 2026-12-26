/**
 * Usage Footer Extension
 *
 * Footer layout:
 *   line 1:  <cwd>                              <model> • <thinking level>
 *   line 2:  <output tok/s>   <context %>
 *
 * Detailed stats (input/output, cache read/write, cache hit rate, output
 * speed, cost, context window) are available via the /usage command.
 * /footer [on|off|toggle] switches between this footer and Pi's built-in one.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { loadConfig } from "./config.ts";

interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

interface SessionStats {
	totals: UsageTotals;
	cacheHitRate: number | undefined;
	/** Average output speed of the latest assistant response, in tokens/second. */
	outputSpeed: number | undefined;
}

interface StatsCacheEntry {
	sessionId: string | undefined;
	entryCount: number;
	leafId: string | null | undefined;
	stats: SessionStats;
}

const statsCache = new WeakMap<object, StatsCacheEntry>();

/** Compact token formatting, matching Pi's built-in footer. */
function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

/** Show the home directory as ~, matching Pi's built-in footer. */
function formatCwdForFooter(cwd: string, home: string | undefined): string {
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const rel = relative(resolvedHome, resolvedCwd);
	const inside = rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
	if (!inside) return cwd;
	return rel === "" ? "~" : `~${sep}${rel}`;
}

function formatSpeed(speed: number): string {
	return `${speed >= 100 ? speed.toFixed(0) : speed.toFixed(1)} tok/s`;
}

function addUsage(totals: UsageTotals, usage: AssistantMessage["usage"] | undefined): void {
	if (!usage) return;
	totals.input += usage.input ?? 0;
	totals.output += usage.output ?? 0;
	totals.cacheRead += usage.cacheRead ?? 0;
	totals.cacheWrite += usage.cacheWrite ?? 0;
	totals.cost += usage.cost?.total ?? 0;
}

function readSessionKey(sm: any): { sessionId: string | undefined; leafId: string | null | undefined; entryCount: number } {
	const sessionId = typeof sm.getSessionId === "function" ? sm.getSessionId() : undefined;
	const leafId = typeof sm.getLeafId === "function" ? sm.getLeafId() : undefined;
	const entryCount = typeof sm.getEntryCount === "function" ? sm.getEntryCount() : -1;
	return { sessionId, leafId, entryCount };
}

/** Collect cumulative usage and the latest cache-hit rate like the built-in footer does. */
function collectStats(ctx: ExtensionContext): SessionStats {
	const sm = ctx.sessionManager;
	const key = readSessionKey(sm);
	if (key.entryCount >= 0) {
		const cached = statsCache.get(sm);
		if (
			cached &&
			cached.sessionId === key.sessionId &&
			cached.leafId === key.leafId &&
			cached.entryCount === key.entryCount
		) {
			return cached.stats;
		}
	}

	const entries = sm.getEntries();
	if (key.entryCount < 0) key.entryCount = entries.length;

	const totals: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	let cacheHitRate: number | undefined;
	let outputSpeed: number | undefined;

	for (const entry of entries) {
		if (entry.type === "usage") {
			addUsage(totals, entry.usage);
		} else if (entry.type === "message" && entry.message.role === "assistant") {
			const usage = entry.message.usage;
			addUsage(totals, usage);
			const prompt = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
			cacheHitRate = prompt > 0 ? ((usage.cacheRead ?? 0) / prompt) * 100 : undefined;
			const durationMs = entry.message.durationMs;
			outputSpeed = durationMs && durationMs > 0 && usage.output > 0 ? usage.output / (durationMs / 1000) : undefined;
		} else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.usage) {
			addUsage(totals, entry.message.usage);
		} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
			addUsage(totals, entry.usage);
		}
	}

	const stats: SessionStats = { totals, cacheHitRate, outputSpeed };
	statsCache.set(sm, { ...key, stats });
	return stats;
}

/**
 * Left/right justified single line. The right side is preserved when possible;
 * the left side is truncated with an ellipsis instead.
 */
function renderLeftRight(left: string, right: string, width: number, dim: (s: string) => string): string {
	const lw = visibleWidth(left);
	const rw = visibleWidth(right);
	if (lw + 1 + rw <= width) {
		return left + " ".repeat(width - lw - rw) + right;
	}
	const minGap = 2;
	const availLeft = width - rw - minGap;
	if (availLeft > 0) {
		const truncated = truncateToWidth(left, availLeft, dim("..."));
		const tw = visibleWidth(truncated);
		return truncated + " ".repeat(Math.max(0, width - tw - rw)) + right;
	}
	return truncateToWidth(right, width, "");
}

export default function (pi: ExtensionAPI) {
	const config = loadConfig();
	let requestRender: (() => void) | undefined;
	let liveSpeed: number | undefined;
	let footerEnabled = config.footer.enabled;

	const installFooter = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setFooter((tui, theme, _footerData) => {
			requestRender = () => tui.requestRender();
			const dim = (s: string) => theme.fg("dim", s);

			return {
				invalidate() {},
				dispose() {
					requestRender = undefined;
				},
				render(width: number): string[] {
					const { outputSpeed } = collectStats(ctx);
					const speed = liveSpeed ?? outputSpeed;
					const usage = ctx.getContextUsage();

					// Line 1: directory left, model + thinking level right.
					const cwd = formatCwdForFooter(ctx.sessionManager.getCwd(), process.env.HOME || process.env.USERPROFILE);
					const modelName = ctx.model?.id || "no-model";
					const thinkingLevel = ctx.thinkingLevel || "off";
					const left1 = dim(cwd);
					const right1 = dim(`${modelName} • ${thinkingLevel}`);
					const line1 = renderLeftRight(left1, right1, width, dim);

					// Line 2: configured output speed and context usage.
					const parts: string[] = [];
					if (config.footer.showSpeed) {
						if (speed !== undefined) {
							parts.push(dim(formatSpeed(speed)));
						} else if (!config.footer.hideUnknownSpeed) {
							parts.push(dim("-- tok/s"));
						}
					}
					if (config.footer.showContext) {
						const percent = usage?.percent;
						const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow;
						const windowSuffix =
							config.footer.showContextWindow && contextWindow ? `/${formatTokens(contextWindow)}` : "";
						if (percent === null || percent === undefined) {
							parts.push(dim(`?%${windowSuffix}`));
						} else {
							const display = `${percent.toFixed(1)}%${windowSuffix}`;
							if (percent > 90) {
								parts.push(theme.fg("error", display));
							} else if (percent > 70) {
								parts.push(theme.fg("warning", display));
							} else {
								parts.push(dim(display));
							}
						}
					}

					const lines = [line1];
					if (parts.length > 0) {
						lines.push(truncateToWidth(parts.join("  "), width, dim("...")));
					}
					return lines;
				},
			};
		});
	};

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		if (footerEnabled) installFooter(ctx);
	});

	// Track live output speed while an assistant response is streaming. The
	// finalized message also carries durationMs, which collectStats() uses.
	pi.on("message_start", async (event) => {
		if (event.message.role === "assistant") liveSpeed = undefined;
	});
	pi.on("message_update", async (event) => {
		const message = event.message;
		if (message.role !== "assistant") return;
		const output = message.usage?.output ?? 0;
		const elapsedSec = (Date.now() - message.timestamp) / 1000;
		if (output > 0 && elapsedSec >= 0.25) {
			liveSpeed = output / elapsedSec;
		}
	});
	pi.on("message_end", async (event) => {
		const message = event.message;
		if (message.role !== "assistant") return;
		const durationMs = message.durationMs;
		if (durationMs && durationMs > 0 && message.usage.output > 0) {
			liveSpeed = message.usage.output / (durationMs / 1000);
		}
	});

	// Footer data changes when the model or thinking level changes; make sure
	// the custom footer repaints even if the host did not schedule a render.
	pi.on("model_select", async () => {
		requestRender?.();
	});
	pi.on("thinking_level_select", async () => {
		requestRender?.();
	});
	pi.on("session_shutdown", async () => {
		requestRender = undefined;
		liveSpeed = undefined;
	});

	pi.registerCommand("footer", {
		description: "切换自定义底部状态栏：/footer [on|off|toggle]",
		handler: async (args, ctx) => {
			const arg = (args || "").trim().toLowerCase();
			let next: boolean;
			if (!arg || arg === "toggle") next = !footerEnabled;
			else if (arg === "on") next = true;
			else if (arg === "off") next = false;
			else {
				ctx.ui.notify("用法：/footer [on|off|toggle]", "error");
				return;
			}
			if (ctx.mode !== "tui") {
				footerEnabled = next;
				ctx.ui.notify("底部状态栏开关仅在交互模式生效", "info");
				return;
			}
			footerEnabled = next;
			if (next) {
				installFooter(ctx);
				ctx.ui.notify("自定义底部状态栏：开启", "info");
			} else {
				ctx.ui.setFooter(undefined);
				requestRender = undefined;
				ctx.ui.notify("已切换为内置底部状态栏，/footer on 可恢复", "info");
			}
		},
	});

	pi.registerCommand("usage", {
		description: "查看详细用量统计（输入/输出/缓存读写/费用/上下文）",
		handler: async (_args, ctx) => {
			const { totals, cacheHitRate, outputSpeed } = collectStats(ctx);
			const speed = liveSpeed ?? outputSpeed;
			const usage = ctx.getContextUsage();
			const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow;
			const percent =
				usage?.percent === null || usage?.percent === undefined ? "?" : `${usage.percent.toFixed(1)}%`;
			const modelName = ctx.model?.id || "no-model";
			const thinkingLevel = ctx.thinkingLevel || "off";

			const lines = [
				"用量统计",
				`输入 ↑${formatTokens(totals.input)}   输出 ↓${formatTokens(totals.output)}`,
				`缓存读 R${formatTokens(totals.cacheRead)}   缓存写 W${formatTokens(totals.cacheWrite)}   缓存命中 ${
					cacheHitRate !== undefined ? `${cacheHitRate.toFixed(1)}%` : "--"
				}`,
				`输出速度 ${speed !== undefined ? formatSpeed(speed) : "--"}`,
				`费用 $${totals.cost.toFixed(4)}`,
				`上下文 ${percent}${contextWindow ? ` / ${formatTokens(contextWindow)}` : ""}`,
				`模型 ${modelName} • ${thinkingLevel}`,
			];
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
