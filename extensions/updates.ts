/**
 * Update checks exposed through `/usage update`.
 *
 * Reuses Pi's package manager for plugin/package updates and queries the same
 * pi.dev endpoint as Pi's own startup check for new Pi releases. All checks
 * are read-only and respect PI_OFFLINE / PI_SKIP_VERSION_CHECK.
 */

import {
	DefaultPackageManager,
	SettingsManager,
	VERSION,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";

export interface PiUpdateResult {
	status: "update" | "none" | "skipped" | "error";
	currentVersion: string;
	latestVersion?: string;
	packageName?: string;
	message?: string;
}

export interface PackageUpdateItem {
	displayName: string;
	source: string;
	type: "npm" | "git";
	scope: "user" | "project";
}

export interface PackageUpdateResult {
	status: "updates" | "none" | "skipped" | "error";
	updates: PackageUpdateItem[];
	message?: string;
}

export interface UpdateCheckResult {
	pi: PiUpdateResult;
	packages: PackageUpdateResult;
}

const PI_VERSION_URL = "https://pi.dev/api/latest-version";
const PI_VERSION_TIMEOUT_MS = 10_000;

interface ParsedVersion {
	core: [number, number, number];
	prerelease: string[];
}

function parseVersion(version: string): ParsedVersion | undefined {
	const match = version
		.trim()
		.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
	if (!match) return undefined;
	return {
		core: [Number(match[1]), Number(match[2]), Number(match[3])],
		prerelease: match[4] ? match[4].split(".") : [],
	};
}

/** Semver-style comparison with a fallback matching Pi's own behavior. */
export function isNewerVersion(candidateVersion: string, currentVersion: string): boolean {
	const candidate = parseVersion(candidateVersion);
	const current = parseVersion(currentVersion);
	if (!candidate || !current) {
		return candidateVersion.trim() !== currentVersion.trim();
	}
	for (let i = 0; i < 3; i++) {
		if (candidate.core[i] !== current.core[i]) {
			return candidate.core[i] > current.core[i];
		}
	}
	if (candidate.prerelease.length === 0 || current.prerelease.length === 0) {
		// A stable release is newer than any prerelease of the same core version.
		return current.prerelease.length > 0 && candidate.prerelease.length === 0;
	}
	const length = Math.max(candidate.prerelease.length, current.prerelease.length);
	for (let i = 0; i < length; i++) {
		const left = candidate.prerelease[i];
		const right = current.prerelease[i];
		if (left === undefined) return false;
		if (right === undefined) return true;
		if (left === right) continue;
		const leftNumeric = /^\d+$/.test(left);
		const rightNumeric = /^\d+$/.test(right);
		if (leftNumeric && rightNumeric) return Number(left) > Number(right);
		if (leftNumeric !== rightNumeric) return !leftNumeric;
		return left > right;
	}
	return false;
}

export async function checkForPiUpdate(currentVersion: string = VERSION): Promise<PiUpdateResult> {
	if (process.env.PI_OFFLINE || process.env.PI_SKIP_VERSION_CHECK) {
		return { status: "skipped", currentVersion };
	}
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), PI_VERSION_TIMEOUT_MS);
	try {
		const response = await fetch(PI_VERSION_URL, {
			headers: {
				accept: "application/json",
				"user-agent": `pi-coding-agent/${currentVersion}`,
			},
			signal: controller.signal,
		});
		if (!response.ok) {
			return { status: "error", currentVersion, message: `HTTP ${response.status}` };
		}
		const data = (await response.json()) as {
			version?: unknown;
			packageName?: unknown;
		};
		if (typeof data.version !== "string" || !data.version.trim()) {
			return { status: "error", currentVersion, message: "响应缺少版本号" };
		}
		const latestVersion = data.version.trim();
		if (!isNewerVersion(latestVersion, currentVersion)) {
			return { status: "none", currentVersion, latestVersion };
		}
		return {
			status: "update",
			currentVersion,
			latestVersion,
			packageName:
				typeof data.packageName === "string" && data.packageName.trim() ? data.packageName.trim() : undefined,
		};
	} catch (error) {
		const message =
			error instanceof Error && error.name === "AbortError"
				? `请求超时（${PI_VERSION_TIMEOUT_MS / 1000}s）`
				: error instanceof Error
					? error.message
					: String(error);
		return { status: "error", currentVersion, message };
	} finally {
		clearTimeout(timer);
	}
}

export async function checkForPackageUpdates(
	cwd: string,
	projectTrusted = false,
): Promise<PackageUpdateResult> {
	if (process.env.PI_OFFLINE) {
		return { status: "skipped", updates: [] };
	}
	try {
		const agentDir = getAgentDir();
		const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted });
		const packageManager = new DefaultPackageManager({
			cwd,
			agentDir,
			settingsManager,
			commandOutput: "capture",
		});
		const updates = await packageManager.checkForAvailableUpdates();
		if (updates.length === 0) return { status: "none", updates: [] };
		return {
			status: "updates",
			updates: updates.map((update) => ({
				displayName: update.displayName,
				source: update.source,
				type: update.type,
				scope: update.scope,
			})),
		};
	} catch (error) {
		return {
			status: "error",
			updates: [],
			message: error instanceof Error ? error.message : String(error),
		};
	}
}

export async function checkUpdates(cwd: string, projectTrusted = false): Promise<UpdateCheckResult> {
	const [pi, packages] = await Promise.all([
		checkForPiUpdate(),
		checkForPackageUpdates(cwd, projectTrusted),
	]);
	return { pi, packages };
}

export function formatUpdateReport(result: UpdateCheckResult): {
	message: string;
	severity: "info" | "warning";
} {
	const lines = ["更新检查"];
	let severity: "info" | "warning" = "info";

	if (process.env.PI_OFFLINE) {
		lines.push("离线模式（PI_OFFLINE）：已跳过 Pi 与插件更新检查");
		return { message: lines.join("\n"), severity };
	}

	switch (result.pi.status) {
		case "update":
			severity = "warning";
			lines.push(`Pi 更新：${result.pi.currentVersion} → ${result.pi.latestVersion}`);
			lines.push("  运行 pi update 升级");
			break;
		case "none":
			lines.push(`Pi：已是最新（${result.pi.currentVersion}）`);
			break;
		case "skipped":
			lines.push("Pi 更新检查已跳过（PI_SKIP_VERSION_CHECK）");
			break;
		case "error":
			severity = "warning";
			lines.push(`Pi 更新检查失败：${result.pi.message}`);
			break;
	}

	switch (result.packages.status) {
		case "updates":
			severity = "warning";
			lines.push(`插件更新（${result.packages.updates.length}）：`);
			for (const update of result.packages.updates) {
				lines.push(`  - ${update.displayName}`);
			}
			lines.push("  运行 pi update --extensions 升级");
			break;
		case "none":
			lines.push("插件：已是最新");
			break;
		case "skipped":
			lines.push("插件更新检查已跳过");
			break;
		case "error":
			severity = "warning";
			lines.push(`插件更新检查失败：${result.packages.message}`);
			break;
	}

	return { message: lines.join("\n"), severity };
}
