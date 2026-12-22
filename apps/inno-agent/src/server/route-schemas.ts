/**
 * TypeBox request-body schemas for high-traffic write routes.
 *
 * Schemas validate structural types (e.g. strings/booleans/arrays) while
 * leaving route-specific business rules and legacy error messages intact so
 * existing client contracts and unit tests remain 100% compatible.
 */
import { Type } from "typebox";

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
