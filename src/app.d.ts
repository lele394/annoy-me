import type { AuthContext } from '#lib/server/services/auth.ts';

declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			auth: AuthContext | null;
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
	declare const __BUILD_ID__: string;
}

export {};
