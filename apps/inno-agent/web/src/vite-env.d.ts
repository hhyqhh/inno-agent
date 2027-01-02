/// <reference types="vite/client" />

interface ImportMetaEnv {
	readonly VITE_INNO_COMMIT_SHA?: string;
	readonly VITE_INNO_COMMIT_SHORT_SHA?: string;
	readonly VITE_INNO_COMMIT_TIME?: string;
	readonly VITE_INNO_BUILD_DIRTY?: string;
}

interface ImportMeta {
	readonly env: ImportMetaEnv;
}
