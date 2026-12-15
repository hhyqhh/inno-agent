import { lazy, Suspense, useEffect, useState } from "react";
import { themeStore } from "../stores/theme-store.js";
import { useStoreSnapshot } from "./hooks.js";
import { EditorContentSkeleton } from "./ui/index.js";

interface LazyMarkdownEditorProps {
	value: string;
	onChange(value: string): void;
}

/**
 * `@uiw/react-markdown-preview` enables `rehypeRaw` by default with NO built-in
 * sanitizer. Load `rehype-sanitize` alongside the editor and pass it through
 * `previewOptions.rehypePlugins` so editing untrusted workspace/notebook `.md`
 * files cannot execute scripts or event handlers in the main app origin.
 */
const MarkdownEditor = lazy(async () => {
	const [, , mod, sanitizeMod] = await Promise.all([
		import("@uiw/react-md-editor/markdown-editor.css"),
		import("@uiw/react-markdown-preview/markdown.css"),
		import("@uiw/react-md-editor"),
		import("rehype-sanitize"),
	]);
	const Editor = mod.default;
	const rehypeSanitize = sanitizeMod.default;
	const defaultSchema = sanitizeMod.defaultSchema;
	const previewOptions = {
		rehypePlugins: [[rehypeSanitize, defaultSchema]] as never,
	};
	return {
		default: function SanitizedMarkdownEditor(props: Omit<React.ComponentProps<typeof Editor>, "previewOptions">) {
			return <Editor {...props} previewOptions={previewOptions} />;
		},
	};
});

function MarkdownEditorFallback() {
	return <EditorContentSkeleton />;
}

export function LazyMarkdownEditor({ value, onChange }: LazyMarkdownEditorProps) {
	const colorMode = useStoreSnapshot(themeStore, () => themeStore.current);
	// The side-by-side "live" preview is unusable at phone widths; narrow
	// screens default to the edit-only view (the toolbar can still toggle it).
	const [narrow, setNarrow] = useState(
		() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches,
	);
	useEffect(() => {
		const mql = window.matchMedia("(max-width: 767px)");
		const onChangeMql = (event: MediaQueryListEvent) => setNarrow(event.matches);
		mql.addEventListener("change", onChangeMql);
		return () => mql.removeEventListener("change", onChangeMql);
	}, []);
	return (
		<div className="h-full overflow-hidden" data-color-mode={colorMode}>
			<Suspense fallback={<MarkdownEditorFallback />}>
				<MarkdownEditor
					value={value}
					onChange={(next) => onChange(next ?? "")}
					height="100%"
					preview={narrow ? "edit" : "live"}
					visibleDragbar={false}
					style={{ height: "100%" }}
				/>
			</Suspense>
		</div>
	);
}
