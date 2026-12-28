/**
 * Plugin configuration.
 *
 * Loaded from (first existing/invalid JSON is ignored with a fallback):
 *   1. $PI_USAGE_FOOTER_CONFIG
 *   2. $PI_CODING_AGENT_DIR/usage-footer.json  (default ~/.pi/agent/usage-footer.json)
 *
 * Missing keys fall back to the defaults below. Changes apply on /reload.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface FooterConfig {
	enabled: boolean;
	showSpeed: boolean;
	hideUnknownSpeed: boolean;
	showContext: boolean;
	showContextWindow: boolean;
	showTurnDuration: boolean;
	contextWarningPercent: number;
	contextErrorPercent: number;
	showGitBranch: boolean;
	showSessionName: boolean;
}

export interface ProcessFoldConfig {
	enabled: boolean;
	label: string;
	twoLevel: boolean;
	showCounts: boolean;
	showDuration: boolean;
	/** "run" | "message" */
	grouping: string;
	/** "dim" | "bold" | "accent" | "none" */
	style: string;
}

export interface ToolFoldConfig {
	enabled: boolean;
}

export interface BackgroundCompletionConfig {
	/** Hide listed custom message types from the transcript UI. */
	hide: boolean;
	/** Custom message types to hide when `hide` is true. */
	customTypes: string[];
}

export interface ColorsConfig {
	groupHeader: string;
	thinking: string;
	execution: string;
	prompt: string;
	accent: string;
	highlight: string;
}

export interface UpdatesConfig {
	/** Hide Pi's startup "Update Available" / "Package Updates Available" notices (use /usage update instead). */
	hideStartupNotifications: boolean;
}

export interface UsageFooterConfig {
	footer: FooterConfig;
	processFold: ProcessFoldConfig;
	toolFold: ToolFoldConfig;
	backgroundCompletion: BackgroundCompletionConfig;
	updates: UpdatesConfig;
	colors: ColorsConfig;
}

export const DEFAULT_CONFIG: UsageFooterConfig = {
	footer: {
		enabled: true,
		showSpeed: true,
		hideUnknownSpeed: true,
		showContext: true,
		showContextWindow: false,
		showTurnDuration: true,
		contextWarningPercent: 70,
		contextErrorPercent: 90,
		showGitBranch: false,
		showSessionName: false,
	},
	processFold: {
		enabled: true,
		label: "思考",
		twoLevel: true,
		showCounts: false,
		showDuration: true,
		grouping: "run",
		style: "dim",
	},
	toolFold: {
		enabled: true,
	},
	backgroundCompletion: {
		hide: true,
		customTypes: ["background-completion-batch"],
	},
	updates: {
		hideStartupNotifications: true,
	},
	colors: {
		groupHeader: "#6fb6ff",
		thinking: "#91d9ff",
		execution: "#4d93e1",
		prompt: "#2a71bd",
		accent: "#6fb6ff",
		highlight: "#b4feff",
	},
};

function asObject(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function bool(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function str(value: unknown, fallback: string): string {
	return typeof value === "string" && value.length > 0 ? value : fallback;
}

function num(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function strArray(value: unknown, fallback: string[]): string[] {
	if (!Array.isArray(value)) return [...fallback];
	const entries = value.filter((item): item is string => typeof item === "string" && item.length > 0);
	return entries.length > 0 ? [...new Set(entries)] : [...fallback];
}

function mergeConfig(raw: unknown): UsageFooterConfig {
	const root = asObject(raw);
	const footer = asObject(root.footer);
	const processFold = asObject(root.processFold);
	const toolFold = asObject(root.toolFold);
	const backgroundCompletion = asObject(root.backgroundCompletion);
	const updates = asObject(root.updates);
	const colors = asObject(root.colors);
	return {
		footer: {
			enabled: bool(footer.enabled, DEFAULT_CONFIG.footer.enabled),
			showSpeed: bool(footer.showSpeed, DEFAULT_CONFIG.footer.showSpeed),
			hideUnknownSpeed: bool(footer.hideUnknownSpeed, DEFAULT_CONFIG.footer.hideUnknownSpeed),
			showContext: bool(footer.showContext, DEFAULT_CONFIG.footer.showContext),
			showContextWindow: bool(footer.showContextWindow, DEFAULT_CONFIG.footer.showContextWindow),
			showTurnDuration: bool(footer.showTurnDuration, DEFAULT_CONFIG.footer.showTurnDuration),
			contextWarningPercent: num(footer.contextWarningPercent, DEFAULT_CONFIG.footer.contextWarningPercent),
			contextErrorPercent: num(footer.contextErrorPercent, DEFAULT_CONFIG.footer.contextErrorPercent),
			showGitBranch: bool(footer.showGitBranch, DEFAULT_CONFIG.footer.showGitBranch),
			showSessionName: bool(footer.showSessionName, DEFAULT_CONFIG.footer.showSessionName),
		},
		processFold: {
			enabled: bool(processFold.enabled, DEFAULT_CONFIG.processFold.enabled),
			label: str(processFold.label, DEFAULT_CONFIG.processFold.label),
			twoLevel: bool(processFold.twoLevel, DEFAULT_CONFIG.processFold.twoLevel),
			showCounts: bool(processFold.showCounts, DEFAULT_CONFIG.processFold.showCounts),
			showDuration: bool(processFold.showDuration, DEFAULT_CONFIG.processFold.showDuration),
			grouping: str(processFold.grouping, DEFAULT_CONFIG.processFold.grouping) === "message" ? "message" : "run",
			style: str(processFold.style, DEFAULT_CONFIG.processFold.style),
		},
		toolFold: {
			enabled: bool(toolFold.enabled, DEFAULT_CONFIG.toolFold.enabled),
		},
		backgroundCompletion: {
			hide: bool(backgroundCompletion.hide, DEFAULT_CONFIG.backgroundCompletion.hide),
			customTypes: strArray(backgroundCompletion.customTypes, DEFAULT_CONFIG.backgroundCompletion.customTypes),
		},
		updates: {
			hideStartupNotifications: bool(
				updates.hideStartupNotifications,
				DEFAULT_CONFIG.updates.hideStartupNotifications,
			),
		},
		colors: {
			groupHeader: str(colors.groupHeader, DEFAULT_CONFIG.colors.groupHeader),
			thinking: str(colors.thinking, DEFAULT_CONFIG.colors.thinking),
			execution: str(colors.execution, DEFAULT_CONFIG.colors.execution),
			prompt: str(colors.prompt, DEFAULT_CONFIG.colors.prompt),
			accent: str(colors.accent, DEFAULT_CONFIG.colors.accent),
			highlight: str(colors.highlight, DEFAULT_CONFIG.colors.highlight),
		},
	};
}

export function getConfigPath(): string | undefined {
	if (process.env.PI_USAGE_FOOTER_CONFIG) return process.env.PI_USAGE_FOOTER_CONFIG;
	const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	return join(agentDir, "usage-footer.json");
}

export function loadConfig(): UsageFooterConfig {
	const path = getConfigPath();
	if (!path || !existsSync(path)) return mergeConfig({});
	try {
		const raw = JSON.parse(readFileSync(path, "utf8"));
		return mergeConfig(raw);
	} catch {
		return mergeConfig({});
	}
}
