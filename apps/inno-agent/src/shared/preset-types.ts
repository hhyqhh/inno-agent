/** Metadata for a preset workspace template. Shared by `presets/` and `content-source/`. */
export interface PresetMeta {
	id: string;
	name: string;
	description: string;
	icon?: string;
	category?: string;
}
