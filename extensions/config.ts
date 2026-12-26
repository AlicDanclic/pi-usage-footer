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
}

export interface ProcessFoldConfig {
	enabled: boolean;
	label: string;
	twoLevel: boolean;
	showCounts: boolean;
	/** "dim" | "bold" | "accent" | "none" */
	style: string;
}

export interface ToolFoldConfig {
	enabled: boolean;
}

export interface UsageFooterConfig {
	footer: FooterConfig;
	processFold: ProcessFoldConfig;
	toolFold: ToolFoldConfig;
}

export const DEFAULT_CONFIG: UsageFooterConfig = {
	footer: {
		enabled: true,
		showSpeed: true,
		hideUnknownSpeed: true,
		showContext: true,
		showContextWindow: false,
	},
	processFold: {
		enabled: true,
		label: "思考",
		twoLevel: true,
		showCounts: false,
		style: "dim",
	},
	toolFold: {
		enabled: true,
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

function mergeConfig(raw: unknown): UsageFooterConfig {
	const root = asObject(raw);
	const footer = asObject(root.footer);
	const processFold = asObject(root.processFold);
	const toolFold = asObject(root.toolFold);
	return {
		footer: {
			enabled: bool(footer.enabled, DEFAULT_CONFIG.footer.enabled),
			showSpeed: bool(footer.showSpeed, DEFAULT_CONFIG.footer.showSpeed),
			hideUnknownSpeed: bool(footer.hideUnknownSpeed, DEFAULT_CONFIG.footer.hideUnknownSpeed),
			showContext: bool(footer.showContext, DEFAULT_CONFIG.footer.showContext),
			showContextWindow: bool(footer.showContextWindow, DEFAULT_CONFIG.footer.showContextWindow),
		},
		processFold: {
			enabled: bool(processFold.enabled, DEFAULT_CONFIG.processFold.enabled),
			label: str(processFold.label, DEFAULT_CONFIG.processFold.label),
			twoLevel: bool(processFold.twoLevel, DEFAULT_CONFIG.processFold.twoLevel),
			showCounts: bool(processFold.showCounts, DEFAULT_CONFIG.processFold.showCounts),
			style: str(processFold.style, DEFAULT_CONFIG.processFold.style),
		},
		toolFold: {
			enabled: bool(toolFold.enabled, DEFAULT_CONFIG.toolFold.enabled),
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
