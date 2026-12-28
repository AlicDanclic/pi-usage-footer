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

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { getConfigPath, loadConfig } from "./config.ts";
import { checkUpdates, formatUpdateReport } from "./updates.ts";
import { formatTurnDuration, readTurnDurations, TURN_DURATION_CUSTOM_TYPE } from "./turn-metrics.ts";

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

interface FooterLineLayout {
	line: string;
	leftRegionWidth: number;
	modelRegionStart: number;
	modelRegionWidth: number;
	cwdTruncated: boolean;
	modelTruncated: boolean;
}

/**
 * Left/right justified single line. The left side (project directory) is
 * prioritized: when the line is too narrow, the right side (model name) is
 * truncated with an ellipsis first. Reports clickable regions for the full
 * directory / model reveal toggles.
 */
function layoutFooterLine(left: string, right: string, width: number, dim: (s: string) => string): FooterLineLayout {
	const lw = visibleWidth(left);
	const rw = visibleWidth(right);
	if (lw + 1 + rw <= width) {
		const pad = width - lw - rw;
		return {
			line: left + " ".repeat(pad) + right,
			leftRegionWidth: lw,
			modelRegionStart: lw + pad,
			modelRegionWidth: rw,
			cwdTruncated: false,
			modelTruncated: false,
		};
	}
	const minGap = 2;
	const availRight = width - lw - minGap;
	if (availRight > 0) {
		const truncated = truncateToWidth(right, availRight, dim("..."));
		const tw = visibleWidth(truncated);
		const pad = Math.max(0, width - lw - tw);
		return {
			line: left + " ".repeat(pad) + truncated,
			leftRegionWidth: lw,
			modelRegionStart: lw + pad,
			modelRegionWidth: tw,
			cwdTruncated: false,
			modelTruncated: true,
		};
	}
	// Even the left side alone does not fit; keep as much of the path as possible.
	const truncatedLeft = truncateToWidth(left, width, dim("..."));
	const tlw = visibleWidth(truncatedLeft);
	return {
		line: truncatedLeft,
		leftRegionWidth: tlw,
		modelRegionStart: width,
		modelRegionWidth: 0,
		cwdTruncated: lw > width,
		modelTruncated: true,
	};
}

/** Find the repository HEAD path walking up from cwd (supports .git files/worktrees). */
function findGitHeadPath(cwd: string): string | undefined {
	let dir = resolve(cwd);
	while (true) {
		const gitPath = join(dir, ".git");
		if (existsSync(gitPath)) {
			try {
				const stat = statSync(gitPath);
				if (stat.isFile()) {
					const content = readFileSync(gitPath, "utf8").trim();
					if (!content.startsWith("gitdir: ")) return undefined;
					const headPath = join(resolve(dir, content.slice(8).trim()), "HEAD");
					return existsSync(headPath) ? headPath : undefined;
				}
				if (stat.isDirectory()) {
					const headPath = join(gitPath, "HEAD");
					return existsSync(headPath) ? headPath : undefined;
				}
			} catch {
				return undefined;
			}
		}
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

/** Current git branch, matching Pi's footer semantics ("detached" on detached HEAD). */
export function getGitBranch(cwd: string): string | null {
	const headPath = findGitHeadPath(cwd);
	if (!headPath) return null;
	try {
		const head = readFileSync(headPath, "utf8").trim();
		if (head.startsWith("ref: refs/heads/")) {
			const branch = head.slice(16);
			if (branch !== ".invalid") return branch;
		}
	} catch {
		return null;
	}
	// Fallback for reftable repos and edge cases.
	const result = spawnSync("git", ["--no-optional-locks", "symbolic-ref", "--quiet", "--short", "HEAD"], {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
		timeout: 1000,
	});
	return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : "detached";
}

export default function (pi: ExtensionAPI) {
	const config = loadConfig();
	let requestRender: (() => void) | undefined;
	let liveSpeed: number | undefined;
	let turnStartedAt: number | undefined;
	let lastTurnDurationMs: number | undefined;
	let recentTurnDurations: number[] = [];
	let footerEnabled = config.footer.enabled;

	const rememberTurnDuration = (durationMs: number) => {
		lastTurnDurationMs = durationMs;
		recentTurnDurations = [...recentTurnDurations, durationMs].slice(-5);
	};

	const loadStoredTurnDurations = (ctx: ExtensionContext) => {
		try {
			const entries = ctx.sessionManager.getEntries();
			const records = readTurnDurations(entries);
			if (records.length === 0) return;
			lastTurnDurationMs = records[records.length - 1].durationMs;
			recentTurnDurations = records.slice(-5).map((record) => record.durationMs);
		} catch {
			// Ignore unreadable session history.
		}
	};

	const beginTurn = () => {
		if (turnStartedAt !== undefined) return;
		turnStartedAt = Date.now();
		if (lastTurnDurationMs !== undefined) {
			lastTurnDurationMs = undefined;
			requestRender?.();
		}
	};

	const installFooter = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setFooter((tui, theme, _footerData) => {
			requestRender = () => tui.requestRender();
			const dim = (s: string) => theme.fg("dim", s);
			let cwdTruncated = false;
			let cwdRegionWidth = 0;
			let modelTruncated = false;
			let modelRegionStart = 0;
			let modelRegionWidth = 0;
			let showFullCwd = false;
			let showFullModel = false;

			return {
				invalidate() {},
				dispose() {
					requestRender = undefined;
				},
				handleMouse(event: TuiMouseEvent) {
					if (event.type !== "click" || event.button !== "left" || event.y !== 0) return undefined;
					if (
						modelTruncated &&
						modelRegionWidth > 0 &&
						event.x >= modelRegionStart &&
						event.x < modelRegionStart + modelRegionWidth
					) {
						showFullModel = !showFullModel;
						requestRender?.();
						return { handled: true };
					}
					if (cwdTruncated && event.x < cwdRegionWidth) {
						showFullCwd = !showFullCwd;
						requestRender?.();
						return { handled: true };
					}
					return undefined;
				},
				render(width: number): string[] {
					const { outputSpeed } = collectStats(ctx);
					const speed = liveSpeed ?? outputSpeed;
					const usage = ctx.getContextUsage();

					// Line 1: directory (+ optional branch/session name) left, model + thinking level right.
					const rawCwd = ctx.sessionManager.getCwd();
					let cwd = formatCwdForFooter(rawCwd, process.env.HOME || process.env.USERPROFILE);
					if (config.footer.showGitBranch) {
						const branch = getGitBranch(rawCwd);
						if (branch) cwd += ` (${branch})`;
					}
					if (config.footer.showSessionName) {
						const sessionName =
							typeof (ctx.sessionManager as any).getSessionName === "function"
								? (ctx.sessionManager as any).getSessionName()
								: undefined;
						if (sessionName) cwd += ` • ${sessionName}`;
					}
					const modelName = ctx.model?.id || "no-model";
					const thinkingLevel = ctx.thinkingLevel || "off";
					const left1 = dim(cwd);
					const modelText = `${modelName} • ${thinkingLevel}`;
					const right1 = dim(modelText);
					const layout = layoutFooterLine(left1, right1, width, dim);
					const line1 = layout.line;
					cwdTruncated = layout.cwdTruncated;
					cwdRegionWidth = layout.leftRegionWidth;
					modelTruncated = layout.modelTruncated;
					modelRegionStart = layout.modelRegionStart;
					modelRegionWidth = layout.modelRegionWidth;
					if (!cwdTruncated) showFullCwd = false;
					if (!modelTruncated || modelRegionWidth === 0) showFullModel = false;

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
							if (percent > config.footer.contextErrorPercent) {
								parts.push(theme.fg("error", display));
							} else if (percent > config.footer.contextWarningPercent) {
								parts.push(theme.fg("warning", display));
							} else {
								parts.push(dim(display));
							}
						}
					}
					if (config.footer.showTurnDuration && lastTurnDurationMs !== undefined) {
						parts.push(dim(`本轮耗时 ${formatTurnDuration(lastTurnDurationMs)}`));
					}

					const lines = [line1];
					if (showFullCwd && cwdTruncated) {
						for (const wrapped of wrapTextWithAnsi(`目录 ${cwd}`, width)) {
							lines.push(theme.fg("accent", truncateToWidth(wrapped, width, "...")));
						}
					}
					if (showFullModel && modelTruncated) {
						for (const wrapped of wrapTextWithAnsi(`模型 ${modelName} • ${thinkingLevel}`, width)) {
							lines.push(theme.fg("accent", truncateToWidth(wrapped, width, "...")));
						}
					}
					if (parts.length > 0) {
						lines.push(truncateToWidth(parts.join("  "), width, dim("...")));
					}
					return lines;
				},
			};
		});
	};

	pi.on("session_start", async (_event, ctx) => {
		loadStoredTurnDurations(ctx);
		if (ctx.mode !== "tui") return;
		if (footerEnabled) installFooter(ctx);
	});

	// Measure one user turn from the start of the agent run to final settle
	// (including retries, compaction, tool calls, and the final answer).
	pi.on("before_agent_start", async () => {
		beginTurn();
	});
	pi.on("agent_start", async () => {
		beginTurn();
	});
	pi.on("agent_settled", async (event, ctx) => {
		if (turnStartedAt === undefined) return;
		const durationMs = Date.now() - turnStartedAt;
		turnStartedAt = undefined;
		rememberTurnDuration(durationMs);
		try {
			const leafId =
				typeof (ctx.sessionManager as any).getLeafId === "function"
					? (ctx.sessionManager as any).getLeafId()
					: undefined;
			pi.appendEntry(TURN_DURATION_CUSTOM_TYPE, {
				durationMs,
				timestamp: Date.now(),
				aborted: event?.aborted === true,
				...(leafId ? { leafId } : {}),
			});
		} catch {
			// Persisting timing is best-effort; the in-memory value still works.
		}
		requestRender?.();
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
		turnStartedAt = undefined;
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
		description: "查看详细用量统计；/usage update 检查更新；/usage config 查看配置",
		handler: async (args, ctx) => {
			const subcommand = (args || "").trim().toLowerCase();
			if (subcommand === "update") {
				ctx.ui.setStatus("usage-footer-update", "检查更新中...");
				try {
					const report = formatUpdateReport(await checkUpdates(ctx.cwd, ctx.isProjectTrusted()));
					ctx.ui.notify(report.message, report.severity);
				} catch (error) {
					ctx.ui.notify(
						`更新检查失败：${error instanceof Error ? error.message : String(error)}`,
						"error",
					);
				} finally {
					ctx.ui.setStatus("usage-footer-update", undefined);
				}
				return;
			}
			if (subcommand === "config") {
				const configPath = getConfigPath();
				ctx.ui.notify(
					["当前配置", `路径 ${configPath ?? "-"}`, JSON.stringify(config, null, 2)].join("\n"),
					"info",
				);
				return;
			}
			if (subcommand && subcommand !== "stats") {
				ctx.ui.notify("用法：/usage、/usage update、/usage config", "error");
				return;
			}

			const { totals, cacheHitRate, outputSpeed } = collectStats(ctx);
			const speed = liveSpeed ?? outputSpeed;
			const usage = ctx.getContextUsage();
			const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow;
			const percent =
				usage?.percent === null || usage?.percent === undefined ? "?" : `${usage.percent.toFixed(1)}%`;
			const modelName = ctx.model?.id || "no-model";
			const thinkingLevel = ctx.thinkingLevel || "off";
			const cwd = formatCwdForFooter(ctx.sessionManager.getCwd(), process.env.HOME || process.env.USERPROFILE);
			const branch = getGitBranch(ctx.sessionManager.getCwd());

			const lines = [
				"用量统计",
				`目录 ${cwd}`,
				`分支 ${branch ?? "-"}`,
				`输入 ↑${formatTokens(totals.input)}   输出 ↓${formatTokens(totals.output)}`,
				`缓存读 R${formatTokens(totals.cacheRead)}   缓存写 W${formatTokens(totals.cacheWrite)}   缓存命中 ${
					cacheHitRate !== undefined ? `${cacheHitRate.toFixed(1)}%` : "--"
				}`,
				`输出速度 ${speed !== undefined ? formatSpeed(speed) : "--"}`,
				`本轮耗时 ${lastTurnDurationMs !== undefined ? formatTurnDuration(lastTurnDurationMs) : "--"}`,
				`最近耗时 ${recentTurnDurations.length > 0 ? recentTurnDurations.map(formatTurnDuration).join(" · ") : "--"}`,
				`费用 $${totals.cost.toFixed(4)}`,
				`上下文 ${percent}${contextWindow ? ` / ${formatTokens(contextWindow)}` : ""}`,
				`模型 ${modelName} • ${thinkingLevel}`,
			];
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
