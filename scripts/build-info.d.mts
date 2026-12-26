export interface BuildInfo {
	version: string;
	commit: string;
	commitSubject: string;
	commitDate: string;
	dirty: boolean;
	builtAt: string;
}

export const ROOT: string;
export function findGit(): string | null;
export function readPackageVersion(root?: string): string;
export function getBuildInfo(root?: string): BuildInfo;
