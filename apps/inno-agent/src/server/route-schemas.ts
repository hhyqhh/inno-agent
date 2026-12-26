/**
 * TypeBox request-body schemas for high-traffic write routes.
 *
 * Schemas validate structural types (e.g. strings/booleans/arrays) while
 * leaving route-specific business rules and legacy error messages intact so
 * existing client contracts and unit tests remain 100% compatible.
 */
import { Type } from "typebox";

/**
 * Shared plain-object guard for dynamic or loosely-typed JSON endpoints.
 * Rejects `null`, arrays, and primitives with 400 while preserving `{}` for
 * empty request bodies and keeping existing route-level business validation.
 */
export const JsonObjectSchema = Type.Record(Type.String(), Type.Unknown());

const InlineImageSchema = Type.Object({
	data: Type.String(),
	mimeType: Type.String(),
});

// --- Chat routes ---

export const ChatRequestSchema = Type.Object({
	prompt: Type.Optional(Type.String()),
	sessionId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	images: Type.Optional(Type.Array(Type.Unknown())),
	attachments: Type.Optional(Type.Unknown()),
});

export const ChatStreamRequestSchema = Type.Object({
	prompt: Type.Optional(Type.String()),
	sessionId: Type.Optional(Type.String()),
	clientRequestId: Type.Optional(Type.String()),
	takeover: Type.Optional(Type.Boolean()),
	restoredQuestionId: Type.Optional(Type.String()),
	images: Type.Optional(Type.Array(Type.Unknown())),
	attachments: Type.Optional(Type.Unknown()),
});

export const ChatSteerRequestSchema = Type.Object({
	prompt: Type.Optional(Type.String()),
	images: Type.Optional(Type.Array(Type.Union([InlineImageSchema, Type.Unknown()]))),
	attachments: Type.Optional(Type.Unknown()),
});

export const QuestionResponseRequestSchema = Type.Object({
	sessionId: Type.Optional(Type.String()),
	turnId: Type.Optional(Type.String()),
	questionId: Type.Optional(Type.String()),
	anchorEntryId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	result: Type.Optional(Type.Unknown()),
});

export const PermissionResponseRequestSchema = Type.Object({
	sessionId: Type.Optional(Type.String()),
	turnId: Type.Optional(Type.String()),
	requestId: Type.Optional(Type.String()),
	decision: Type.Optional(Type.Unknown()),
	reason: Type.Optional(Type.String()),
});

// --- Session routes ---

export const UpdateSessionTopicSchema = Type.Object({
	name: Type.Optional(Type.String()),
	generated: Type.Optional(Type.Boolean()),
});

export const BranchBeforeMessageSchema = Type.Object({
	entryId: Type.Optional(Type.String()),
});

// --- Settings / Provider routes ---

export const SwitchModelRequestSchema = Type.Object({
	provider: Type.Optional(Type.String()),
	model: Type.Optional(Type.String()),
});

export const ThinkingLevelRequestSchema = Type.Object({
	provider: Type.Optional(Type.String()),
	model: Type.Optional(Type.String()),
	level: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});

export const ProbeModelsRequestSchema = Type.Object({
	baseUrl: Type.Optional(Type.String()),
	api: Type.Optional(Type.String()),
	apiKey: Type.Optional(Type.String()),
	providerId: Type.Optional(Type.String()),
});

// --- Workspace mutation routes ---

export const WorkspaceCreateItemSchema = Type.Object({
	workspaceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	path: Type.Optional(Type.String()),
	type: Type.Optional(Type.Union([Type.Literal("file"), Type.Literal("directory"), Type.String()])),
});

export const WorkspaceRenameItemSchema = Type.Object({
	workspaceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	oldPath: Type.Optional(Type.String()),
	newPath: Type.Optional(Type.String()),
});

export const WorkspaceDeleteItemSchema = Type.Object({
	workspaceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	path: Type.Optional(Type.String()),
});

export const WorkspaceMoveItemSchema = Type.Object({
	workspaceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	sourcePath: Type.Optional(Type.String()),
	targetDir: Type.Optional(Type.String()),
});

export const WorkspaceDraftRequestSchema = Type.Object({
	description: Type.Optional(Type.String()),
	workspaceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});

export const CreateWorkspaceRequestSchema = Type.Object({
	name: Type.Optional(Type.String()),
	isTemp: Type.Optional(Type.Boolean()),
	purpose: Type.Optional(Type.String()),
	skillNames: Type.Optional(Type.Array(Type.Unknown())),
	skillScope: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("selected")])),
	linkedWorkspaceIds: Type.Optional(Type.Array(Type.Unknown())),
	externalPath: Type.Optional(Type.String()),
	grantToken: Type.Optional(Type.String()),
});

export const AuthorizeDirectoryRequestSchema = Type.Object({
	path: Type.String(),
});

export const UpdateWorkspaceLocationRequestSchema = Type.Object({
	externalPath: Type.Union([Type.String(), Type.Null()]),
	grantToken: Type.Optional(Type.String()),
	migrateFiles: Type.Optional(Type.Boolean()),
});

// --- MCP routes ---

export const UpdateMcpServerSchema = Type.Object({
	command: Type.Optional(Type.String()),
	args: Type.Optional(Type.Array(Type.String())),
	socket: Type.Optional(Type.String()),
	env: Type.Optional(Type.Record(Type.String(), Type.String())),
	cwd: Type.Optional(Type.String()),
	url: Type.Optional(Type.String()),
	headers: Type.Optional(Type.Record(Type.String(), Type.String())),
	auth: Type.Optional(Type.Union([Type.Literal("oauth"), Type.Literal("bearer"), Type.Literal(false)])),
	bearerToken: Type.Optional(Type.String()),
	bearerTokenEnv: Type.Optional(Type.String()),
	disabled: Type.Optional(Type.Boolean()),
});

export const PatchMcpServerSchema = Type.Object({
	disabled: Type.Optional(Type.Boolean()),
});

// --- Channel & bridge routes ---

export const ChannelDefaultTargetSchema = Type.Object({
	chatId: Type.Optional(Type.String()),
});

export const ChannelTestPushSchema = Type.Object({
	text: Type.Optional(Type.String()),
});

export const BridgeMessageRequestSchema = Type.Object({
	channel: Type.Optional(Type.String()),
	messageId: Type.Optional(Type.String()),
	chatId: Type.Optional(Type.String()),
	userId: Type.Optional(Type.String()),
	text: Type.Optional(Type.String()),
	attachments: Type.Optional(Type.Array(Type.Unknown())),
	raw: Type.Optional(Type.Unknown()),
});

// --- Check-in routes ---

export const CheckInClaimSchema = Type.Object({
	occurrenceId: Type.Optional(Type.String()),
});

export const CheckInSkipSchema = Type.Object({
	occurrenceId: Type.Optional(Type.String()),
	manual: Type.Optional(Type.Boolean()),
});

// --- Side-question (btw) routes ---

export const BtwAskRequestSchema = Type.Object({
	sessionId: Type.Optional(Type.String()),
	question: Type.Optional(Type.String()),
	thread: Type.Optional(Type.Array(Type.Unknown())),
	investigate: Type.Optional(Type.Boolean()),
	activeWorkspaceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	scopedWorkspaceIds: Type.Optional(Type.Array(Type.Unknown())),
	modelOverride: Type.Optional(Type.Unknown()),
	thinkingLevelOverride: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	systemPromptOverride: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});

export const BtwBringBackSchema = Type.Object({
	sessionId: Type.Optional(Type.String()),
	question: Type.Optional(Type.String()),
	answer: Type.Optional(Type.String()),
});

// --- Practice / terminal / wiki routes ---

export const CreateTerminalSessionSchema = Type.Object({
	sessionId: Type.Optional(Type.String()),
	workspaceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	clientTabId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	cols: Type.Optional(Type.Number()),
	rows: Type.Optional(Type.Number()),
});

export const ArchiveRunRequestSchema = Type.Object({
	title: Type.Optional(Type.String()),
	note: Type.Optional(Type.String()),
});

export const WikiPageWriteSchema = Type.Object({
	path: Type.Optional(Type.String()),
	content: Type.Optional(Type.String()),
});
