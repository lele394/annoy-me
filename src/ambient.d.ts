/// <reference types="vite/client" />

/** piexifjs ships no type declarations (used client-side to rebuild EXIF for non-JPEG originals). */
declare module 'piexifjs';

/** Build id shared by the client bundle and the service worker (see vite.config.ts). */
declare const __BUILD_ID__: string;
/** Version + commit info baked in at build time (see scripts/build-info.mjs & vite.config.ts). */
declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
declare const __APP_COMMIT_SUBJECT__: string;
declare const __APP_COMMIT_DATE__: string;
declare const __APP_DIRTY__: boolean;
declare const __APP_BUILT_AT__: string;
