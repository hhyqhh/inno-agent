import { createContext } from "react";

/**
 * Exposes the owning `MarkdownRuntime`'s live `streaming` boolean to custom
 * fenced renderers. Unlike `Streamdown`'s `mode` (which stays `"streaming"`
 * after settle to avoid remounting) or `isAnimating` (kept on while the
 * final characters finish fading in), this flips strictly to `false` once the turn finishes or aborts.
 */
export const MarkdownStreamingContext = createContext(false);
