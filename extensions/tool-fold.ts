/**
 * Tool Fold Extension
 *
 * Keeps tool calls compact after they finish:
 * - While a tool is running (arguments streaming / result streaming), Pi's
 *   built-in renderer is used so the live progress is visible.
 * - Once the tool finishes, the call collapses to a single summary line with
 *   a ✓/✗ status and duration, and the result preview is hidden.
 * - Clicking the summary line (or Ctrl+O) expands the full call and result.
 *
 * Uses Pi's public pi.registerToolRenderer() API and wraps the built-in
 * renderers returned by next().
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { loadConfig } from "./config.ts";
import { buildPalette, paintText, type Palette } from "./palette.ts";

const STATE_CALL = "__toolFoldOriginalCall";
const STATE_RESULT = "__toolFoldOriginalResult";

const EMPTY_COMPONENT = {
	render(_width: number): string[] {
		return [];
	},
	invalidate() {},
};

function clip(value: string, max = 80): string {
	if (value.length <= max) return value;
	return `${value.slice(0, max - 1)}…`;
}

function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

function getArg(args: any, ...keys: string[]): string | undefined {
	if (!args || typeof args !== "object") return undefined;
	for (const key of keys) {
		const value = args[key];
		if (typeof value === "string" && value.length > 0) return value;
	}
	return undefined;
}

function statusText(context: any, theme: any): string {
	const duration = context.durationMs !== undefined ? formatDuration(context.durationMs) : "";
	if (context.isError) {
		return theme.fg("error", ` ✗${duration ? ` ${duration}` : ""}`);
	}
	return theme.fg("success", " ✓") + (duration ? theme.fg("dim", ` ${duration}`) : "");
}

function compactCallText(toolName: string, args: any, theme: any, context: any, palette: Palette): string {
	const status = statusText(context, theme);
	const paint = (text: string, color: any, bold = false) =>
		paintText(theme, text, color, bold ? { bold: true } : {});
	const title = (name: string) => paint(name, palette.execution, true);

	if (toolName === "bash" || toolName === "powershell") {
		const prompt = toolName === "bash" ? "$" : "PS>";
		const command = getArg(args, "command") ?? "...";
		return `${paint(prompt, palette.prompt, true)} ${paint(clip(command), palette.execution, true)}${status}`;
	}

	if (toolName === "write") {
		const path = getArg(args, "file_path", "path") ?? "...";
		const content = getArg(args, "content");
		const lineCount = content ? content.split("\n").length : undefined;
		const detail =
			lineCount !== undefined ? paint(` (${lineCount} line${lineCount === 1 ? "" : "s"})`, palette.accent) : "";
		return `${title("write")} ${paint(clip(path), palette.accent)}${detail}${status}`;
	}

	if (toolName === "edit" || toolName === "read") {
		const path = getArg(args, "file_path", "path") ?? "...";
		return `${title(toolName)} ${paint(clip(path), palette.accent)}${status}`;
	}

	if (toolName === "grep" || toolName === "find") {
		const pattern = getArg(args, "pattern", "query") ?? "";
		const path = getArg(args, "path") ?? "";
		const detail = [pattern, path].filter(Boolean).join(" ");
		return `${title(toolName)} ${paint(clip(detail), palette.accent)}${status}`;
	}

	if (toolName === "ls") {
		const path = getArg(args, "path") ?? ".";
		return `${title("ls")} ${paint(clip(path), palette.accent)}${status}`;
	}

	let serialized = "";
	try {
		serialized = clip(JSON.stringify(args ?? {}));
	} catch {
		serialized = "";
	}
	return `${title(toolName)}${serialized ? paint(` ${serialized}`, palette.accent) : ""}${status}`;
}

function fallbackResultText(result: any, theme: any): string {
	const text = (result?.content ?? [])
		.filter((block: any) => block?.type === "text")
		.map((block: any) => block.text ?? "")
		.join("\n");
	return text ? theme.fg("toolOutput", text) : "";
}

export default function (pi: ExtensionAPI) {
	const config = loadConfig();
	if (!config.toolFold.enabled) return;
	const palette = buildPalette(config.colors);
	if (typeof pi.registerToolRenderer !== "function") return;
	try {
	pi.registerToolRenderer((_toolName, next) => {
		const base = next();
		if (!base) return undefined;

		return {
			...base,
			renderCall(args, theme, context) {
				const state = context.state as any;

				// Running: show the built-in live rendering (streaming args/progress).
				// Expanded: show the built-in full rendering after a click / Ctrl+O.
				if (context.isPartial || context.expanded) {
					if (!base.renderCall) {
						return new Text(compactCallText(_toolName, args, theme, context, palette), 0, 0);
					}
					const original = base.renderCall(args, theme, {
						...context,
						lastComponent: state[STATE_CALL],
					});
					state[STATE_CALL] = original;
					return original;
				}

				// Finished and collapsed: one summary line.
				return new Text(compactCallText(_toolName, args, theme, context, palette), 0, 0);
			},
			renderResult(result, options, theme, context) {
				const state = context.state as any;

				if (options.isPartial || context.isPartial || context.expanded) {
					if (!base.renderResult) {
						return new Text(fallbackResultText(result, theme), 0, 0);
					}
					const original = base.renderResult(result, options, theme, {
						...context,
						lastComponent: state[STATE_RESULT],
					});
					state[STATE_RESULT] = original;
					return original;
				}

				// Finished and collapsed: hide the result body; status is on the call line.
				// Clean up any live timer interval opened by the built-in renderer.
				if (state.interval) {
					clearInterval(state.interval);
					state.interval = undefined;
				}
				return EMPTY_COMPONENT;
			},
		};
	});
} catch {
		// Incompatible Pi build: leave built-in tool rendering untouched.
	}
}
