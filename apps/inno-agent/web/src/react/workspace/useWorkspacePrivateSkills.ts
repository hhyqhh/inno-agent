import { useCallback, useEffect, useRef, useState } from "react";
import {
	createWorkspacePrivateSkill,
	deleteWorkspacePrivateSkill,
	listWorkspacePrivateSkills,
	updateWorkspacePrivateSkill,
	uploadWorkspaceSkill,
} from "../../api/workspace.js";
import type { PrivateSkillIconId, WorkspacePrivateSkill } from "../../types/workspace.js";
import { setWorkspacePrivateSkillLabels } from "../../stores/workspace-store-helpers.js";
import { DEFAULT_UPLOAD_MAX_BYTES, UploadLimitError } from "../../utils/upload-limits.js";

export interface UseWorkspacePrivateSkillsResult {
	skills: WorkspacePrivateSkill[];
	isLoading: boolean;
	isSaving: boolean;
	error: string;
	reload: () => Promise<void>;
	createSkill: (input: {
		key: string;
		displayName: string;
		description?: string;
		icon?: PrivateSkillIconId;
	}) => Promise<WorkspacePrivateSkill>;
	updateSkill: (
		currentKey: string,
		input: {
			key?: string;
			displayName?: string;
			description?: string;
			icon?: PrivateSkillIconId | null;
		},
	) => Promise<WorkspacePrivateSkill>;
	deleteSkill: (key: string) => Promise<void>;
	importSkillFile: (file: File) => Promise<void>;
}

export function useWorkspacePrivateSkills(
	workspaceId: string | null,
	enabled: boolean,
	onTreeChanged?: () => Promise<void> | void,
): UseWorkspacePrivateSkillsResult {
	const [skills, setSkills] = useState<WorkspacePrivateSkill[]>([]);
	const [isLoading, setIsLoading] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const [error, setError] = useState("");
	const reqSeqRef = useRef(0);
	const workspaceIdRef = useRef(workspaceId);
	workspaceIdRef.current = workspaceId;

	const reload = useCallback(async () => {
		if (!enabled) return;
		const reqId = ++reqSeqRef.current;
		const currentWs = workspaceIdRef.current ?? undefined;
		setIsLoading(true);
		setError("");
		try {
			const next = await listWorkspacePrivateSkills(currentWs);
			if (reqId !== reqSeqRef.current) return;
			setWorkspacePrivateSkillLabels(currentWs ?? null, next);
			setSkills(next);
		} catch (err) {
			if (reqId !== reqSeqRef.current) return;
			setWorkspacePrivateSkillLabels(currentWs ?? null, []);
			setSkills([]);
			setError(err instanceof Error ? err.message : "Failed to load private skills");
		} finally {
			if (reqId === reqSeqRef.current) setIsLoading(false);
		}
	}, [enabled]);

	useEffect(() => {
		if (!enabled) return;
		void reload();
	}, [enabled, workspaceId, reload]);

	const createSkill = useCallback(async (input: {
		key: string;
		displayName: string;
		description?: string;
		icon?: PrivateSkillIconId;
	}) => {
		setIsSaving(true);
		setError("");
		try {
			const created = await createWorkspacePrivateSkill({
				...input,
				workspaceId: workspaceIdRef.current ?? undefined,
			});
			await reload();
			await onTreeChanged?.();
			return created;
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to create private skill";
			setError(message);
			throw err;
		} finally {
			setIsSaving(false);
		}
	}, [onTreeChanged, reload]);

	const updateSkill = useCallback(async (
		currentKey: string,
		input: {
			key?: string;
			displayName?: string;
			description?: string;
			icon?: PrivateSkillIconId | null;
		},
	) => {
		setIsSaving(true);
		setError("");
		try {
			const updated = await updateWorkspacePrivateSkill(currentKey, {
				...input,
				workspaceId: workspaceIdRef.current ?? undefined,
			});
			await reload();
			await onTreeChanged?.();
			return updated;
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to update private skill";
			setError(message);
			throw err;
		} finally {
			setIsSaving(false);
		}
	}, [onTreeChanged, reload]);

	const deleteSkill = useCallback(async (key: string) => {
		setIsSaving(true);
		setError("");
		try {
			await deleteWorkspacePrivateSkill(key, workspaceIdRef.current ?? undefined);
			await reload();
			await onTreeChanged?.();
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to delete private skill";
			setError(message);
			throw err;
		} finally {
			setIsSaving(false);
		}
	}, [onTreeChanged, reload]);

	const importSkillFile = useCallback(async (file: File) => {
		if (file.size > DEFAULT_UPLOAD_MAX_BYTES) {
			const err = new UploadLimitError(file.name);
			setError(err.message);
			throw err;
		}
		setIsSaving(true);
		setError("");
		try {
			await uploadWorkspaceSkill(file.name, file, workspaceIdRef.current ?? undefined);
			await reload();
			await onTreeChanged?.();
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to import skill package";
			setError(message);
			throw err;
		} finally {
			setIsSaving(false);
		}
	}, [onTreeChanged, reload]);

	return {
		skills,
		isLoading,
		isSaving,
		error,
		reload,
		createSkill,
		updateSkill,
		deleteSkill,
		importSkillFile,
	};
}
