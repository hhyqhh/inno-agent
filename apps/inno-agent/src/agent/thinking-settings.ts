// Re-exported from shared/ so memory/ and config.ts can read thinking settings
// without creating a reverse dependency on agent/.
export {
	THINKING_LEVELS,
	getConfiguredThinkingLevel,
	manualThinkingLevelMap,
	parseThinkingLevel,
	setThinkingLevelResolver,
} from "../shared/thinking-settings.js";
