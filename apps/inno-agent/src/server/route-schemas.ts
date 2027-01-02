/**
 * `@earendil-works/pi-schema` request-body schemas for high-traffic write routes.
 *
 * Schemas validate structural types (e.g. strings/booleans/arrays) while
 * leaving route-specific business rules and legacy error messages intact so
 * existing client contracts and unit tests remain 100% compatible.
 *
 * All route object schemas use `{ open: true }` so unrecognized client fields
 * remain tolerated just like the previous TypeBox `Type.Object()` behavior.
 */
import { arr, bool, lit, map, nullable, num, obj, oneOf, opt, str, union, unknown, type Properties } from "@earendil-works/pi-schema";
import { WORKSPACE_ICONS } from "../workspace/workspace-registry-types.js";

const openObj = <const P extends Properties>(properties: P) => obj(properties, { open: true });

/**
 * Shared plain-object guard for dynamic or loosely-typed JSON endpoints.
 * Rejects `null`, arrays, and primitives with 400 while preserving `{}` for
 * empty request bodies and keeping existing route-level business validation.
 */
export const JsonObjectSchema = map(unknown());

const InlineImageSchema = openObj({
	data: str(),
	mimeType: str(),
});

// --- Chat routes ---

export const ChatRequestSchema = openObj({
	prompt: opt(str()),
	sessionId: opt(nullable(str())),
	images: opt(arr(unknown())),
	attachments: opt(unknown()),
});

export const ChatStreamRequestSchema = openObj({
	prompt: opt(str()),
	sessionId: opt(str()),
	clientRequestId: opt(str()),
	takeover: opt(bool()),
	disableGenerativeUi: opt(bool()),
	restoredQuestionId: opt(str()),
	images: opt(arr(unknown())),
	attachments: opt(unknown()),
});

export const ChatSteerRequestSchema = openObj({
	prompt: opt(str()),
	images: opt(arr(union([InlineImageSchema, unknown()]))),
	attachments: opt(unknown()),
});

export const QuestionResponseRequestSchema = openObj({
	sessionId: opt(str()),
	turnId: opt(str()),
	questionId: opt(str()),
	anchorEntryId: opt(nullable(str())),
	result: opt(unknown()),
});

export const PermissionResponseRequestSchema = openObj({
	sessionId: opt(str()),
	turnId: opt(str()),
	requestId: opt(str()),
	decision: opt(unknown()),
	reason: opt(str()),
});

// --- Session routes ---

export const UpdateSessionTopicSchema = openObj({
	name: opt(str()),
	generated: opt(bool()),
});

export const BranchBeforeMessageSchema = openObj({
	entryId: opt(str()),
});

// --- Settings / Provider routes ---

export const SwitchModelRequestSchema = openObj({
	provider: opt(str()),
	model: opt(str()),
});

export const ThinkingLevelRequestSchema = openObj({
	provider: opt(str()),
	model: opt(str()),
	level: opt(nullable(str())),
});

export const ProbeModelsRequestSchema = openObj({
	baseUrl: opt(str()),
	api: opt(str()),
	apiKey: opt(str()),
	providerId: opt(str()),
});

export const ModelOrderRequestSchema = openObj({
	modelOrder: opt(arr(str())),
	providerOrder: opt(arr(str())),
});

// --- Workspace mutation routes ---

export const WorkspaceFileSaveSchema = openObj({
	workspaceId: opt(nullable(str())),
	path: str(),
	content: opt(str()),
	contentBase64: opt(str()),
	createOnly: opt(bool()),
	confirmOverwrite: opt(bool()),
	backupOriginal: opt(bool()),
	expectedUpdatedAt: opt(str()),
	expectedContentHash: opt(str()),
});

export const WorkspaceCreateItemSchema = openObj({
	workspaceId: opt(nullable(str())),
	path: opt(str()),
	type: opt(union([lit("file"), lit("directory"), str()])),
});

export const WorkspaceRenameItemSchema = openObj({
	workspaceId: opt(nullable(str())),
	oldPath: opt(str()),
	newPath: opt(str()),
});

export const WorkspaceDeleteItemSchema = openObj({
	workspaceId: opt(nullable(str())),
	path: opt(str()),
});

export const WorkspaceMoveItemSchema = openObj({
	workspaceId: opt(nullable(str())),
	sourcePath: opt(str()),
	targetDir: opt(str()),
});

export const WorkspacePrivateSkillCreateSchema = openObj({
	workspaceId: opt(nullable(str())),
	key: opt(str()),
	displayName: opt(str()),
	description: opt(str()),
	icon: opt(str()),
});

export const WorkspacePrivateSkillUpdateSchema = openObj({
	workspaceId: opt(nullable(str())),
	key: opt(str()),
	displayName: opt(str()),
	description: opt(str()),
	icon: opt(nullable(str())),
});

export const WorkspacePrivateSkillContentSchema = openObj({
	workspaceId: opt(nullable(str())),
	content: str(),
});

const WorkspaceUploadFileSchema = openObj({
	path: opt(str()),
	dataBase64: opt(str()),
});

export const WorkspaceUploadRequestSchema = openObj({
	workspaceId: opt(nullable(str())),
	files: opt(arr(WorkspaceUploadFileSchema)),
});

export const WorkspaceDraftRequestSchema = openObj({
	description: opt(str()),
	workspaceId: opt(nullable(str())),
});

export const CreateWorkspaceRequestSchema = openObj({
	name: opt(str()),
	isTemp: opt(bool()),
	icon: opt(oneOf([...WORKSPACE_ICONS])),
	purpose: opt(str()),
	skillNames: opt(arr(unknown())),
	skillScope: opt(oneOf(["all", "selected"])),
	linkedWorkspaceIds: opt(arr(unknown())),
	externalPath: opt(str()),
	grantToken: opt(str()),
	copyFromExternal: opt(bool()),
});

export const AuthorizeDirectoryRequestSchema = openObj({
	path: str(),
});

export const UpdateWorkspaceLocationRequestSchema = openObj({
	externalPath: nullable(str()),
	grantToken: opt(str()),
	migrateFiles: opt(bool()),
	copyFromExternal: opt(bool()),
});

// --- MCP routes ---

export const UpdateMcpServerSchema = openObj({
	command: opt(str()),
	args: opt(arr(str())),
	socket: opt(str()),
	env: opt(map(str())),
	cwd: opt(str()),
	url: opt(str()),
	headers: opt(map(str())),
	auth: opt(oneOf(["oauth", "bearer", false])),
	bearerToken: opt(str()),
	bearerTokenEnv: opt(str()),
	disabled: opt(bool()),
	icon: opt(str()),
});

export const PatchMcpServerSchema = openObj({
	disabled: opt(bool()),
});

// --- Channel & bridge routes ---

export const ChannelDefaultTargetSchema = openObj({
	chatId: opt(str()),
});

export const ChannelTestPushSchema = openObj({
	text: opt(str()),
});

export const BridgeMessageRequestSchema = openObj({
	channel: opt(str()),
	messageId: opt(str()),
	chatId: opt(str()),
	userId: opt(str()),
	text: opt(str()),
	attachments: opt(arr(unknown())),
	raw: opt(unknown()),
});

// --- Check-in routes ---

export const CheckInClaimSchema = openObj({
	occurrenceId: opt(str()),
});

export const CheckInSkipSchema = openObj({
	occurrenceId: opt(str()),
	manual: opt(bool()),
});

// --- Side-question (btw) routes ---

export const BtwAskRequestSchema = openObj({
	sessionId: opt(str()),
	question: opt(str()),
	thread: opt(arr(unknown())),
	investigate: opt(bool()),
	activeWorkspaceId: opt(nullable(str())),
	scopedWorkspaceIds: opt(arr(unknown())),
	modelOverride: opt(unknown()),
	thinkingLevelOverride: opt(nullable(str())),
	systemPromptOverride: opt(nullable(str())),
});

export const BtwBringBackSchema = openObj({
	sessionId: opt(str()),
	question: opt(str()),
	answer: opt(str()),
});

// --- Prompt assist routes ---

export const PromptAssistPredictSchema = openObj({
	sessionId: opt(str()),
});

export const PromptAssistOptimizeSchema = openObj({
	draft: opt(str()),
	sessionId: opt(nullable(str())),
	placeholders: opt(arr(str())),
});

// --- Practice / terminal / wiki routes ---

export const CreateTerminalSessionSchema = openObj({
	sessionId: opt(str()),
	workspaceId: opt(nullable(str())),
	clientTabId: opt(nullable(str())),
	cols: opt(num()),
	rows: opt(num()),
});

export const ArchiveRunRequestSchema = openObj({
	title: opt(str()),
	note: opt(str()),
});

export const WikiPageWriteSchema = openObj({
	expectedContentHash: opt(str()),
	path: opt(str()),
	content: opt(str()),
});

// --- Subagent observation & control routes ---

export const SubagentStopRequestSchema = openObj({
	interrupt: opt(bool()),
	childId: opt(str()),
	drain: opt(bool()),
});

export const SubagentSteerRequestSchema = openObj({
	message: opt(str()),
	index: opt(num()),
	mode: opt(oneOf(["steer", "follow_up", "auto"])),
});
