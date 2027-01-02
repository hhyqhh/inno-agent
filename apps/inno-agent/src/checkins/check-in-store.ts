import { join } from "node:path";
import { readJson, readJsonAsync, updateJsonLockedAsync, writeJson, ensureDir } from "../storage/file-store.js";
import type { JobStore } from "../scheduler/job-store.js";
import type { JobRunRecord, ScheduledJob } from "../scheduler/types.js";
import {
	dateKeyForTimeZone,
	DEFAULT_SCHEDULER_TIMEZONE,
	isOneShotCron,
} from "../scheduler/cron-utils.js";
import {
	calculateCurrentStreak,
	calculateLongestStreak,
	createNeutralGapDayChecker,
	scheduledOccurrencesForDate,
} from "./streak-utils.js";

import {
	isLearningJob,
	occurrenceIdFor,
	type CheckInDayStatus,
	type CheckInHistoryDay,
	type CheckInHistoryItem,
	type CheckInJobStatus,
	type CheckInOccurrence,
	type CheckInOccurrenceResult,
	type CheckInStatus,
	type CheckInStorePort,
	type RecordCheckInOccurrenceInput,
	type TodayLearningPlan,
} from "../shared/checkin-contract.js";

const CHECKINS_FILE = "checkins.json";
const OCCURRENCES_FILE = "occurrences.json";
const CLAIMS_FILE = "claims.json";
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

interface OccurrenceClaimRecord {
	pid: number;
	kind: "reserved" | "claimed";
	updatedAt: number;
	expiresAt?: number;
}
type OccurrenceClaimMap = Record<string, OccurrenceClaimRecord>;

export interface CheckInRecord {
	date: string;
	checkedInAt: string;
	completedOccurrenceIds: string[];
}

interface OccurrenceRecord extends RecordCheckInOccurrenceInput {
	date: string;
	updatedAt: string;
}

/**
 * File-backed daily progress for the scheduler-driven learning check-in.
 * The check-in record is derived from today's live job configuration and the
 * occurrence ledger; a client cannot mark a day complete on its own.
 */
export class CheckInStore implements CheckInStorePort {
	private readonly filePath: string;
	private readonly occurrencesFilePath: string;
	private readonly claimsFilePath: string;
	readonly timezone: string;

	constructor(
		dataDir: string,
		timezone: string = DEFAULT_SCHEDULER_TIMEZONE,
		private readonly jobStore: JobStore,
	) {
		const checkinsDir = join(dataDir, "checkins");
		ensureDir(checkinsDir);
		this.filePath = join(checkinsDir, CHECKINS_FILE);
		this.occurrencesFilePath = join(checkinsDir, OCCURRENCES_FILE);
		this.claimsFilePath = join(checkinsDir, CLAIMS_FILE);
		this.timezone = timezone || DEFAULT_SCHEDULER_TIMEZONE;
	}

	list(): CheckInRecord[] {
		const records = readJson<unknown>(this.filePath, []);
		if (!Array.isArray(records)) return [];
		return records
			.map(parseCheckInRecord)
			.filter((record): record is CheckInRecord => record !== undefined);
	}

	async listAsync(): Promise<CheckInRecord[]> {
		const records = await readJsonAsync<unknown>(this.filePath, []);
		if (!Array.isArray(records)) return [];
		return records
			.map(parseCheckInRecord)
			.filter((record): record is CheckInRecord => record !== undefined);
	}

	private buildHistory(
		now: Date,
		checkInRecords: CheckInRecord[],
		runs: JobRunRecord[],
		jobs: ScheduledJob[],
		occurrenceRecords: OccurrenceRecord[],
	): CheckInHistoryDay[] {
		const today = dateKeyForTimeZone(now, this.timezone);
		const checkInByDate = new Map(checkInRecords.map((record) => [record.date, record]));
		// Align today's read-only history entry with the live daily plan so a stale
		// record cannot show as checked in before status() reconciles it (mirrors
		// reconcileCheckInRecords: all-skipped days are not completed).
		const todayPlan = this.buildTodayPlan(now, occurrenceRecords, jobs);
		const todayOccurrences = todayPlan.jobs.flatMap((job) => job.occurrences);
		const todayCompletedCount = todayOccurrences.filter((occ) => occ.status === "success").length;
		const todaySkippedCount = todayOccurrences.filter((occ) => occ.status === "skipped").length;
		const todayRequiredCount = todayOccurrences.length - todaySkippedCount;
		const todayCompleted = todayOccurrences.length > 0 && todayRequiredCount > 0 && todayCompletedCount === todayRequiredCount;
		if (!todayCompleted) checkInByDate.delete(today);
		const jobNameById = new Map<string, string>();
		// Backfill historical job names from run records so deleted jobs still show their original title.
		for (const run of runs) {
			if (run.jobId && run.jobName && !jobNameById.has(run.jobId)) {
				jobNameById.set(run.jobId, run.jobName);
			}
		}
		for (const job of jobs) {
			jobNameById.set(job.id, job.name);
		}
		const occurrencesByDate = new Map<string, OccurrenceRecord[]>();

		for (const occ of occurrenceRecords) {
			if (occ.date > today) continue;
			const bucket = occurrencesByDate.get(occ.date) ?? [];
			bucket.push(occ);
			occurrencesByDate.set(occ.date, bucket);
		}

		const dates = new Set<string>([...checkInByDate.keys(), ...occurrencesByDate.keys()]);
		const days: CheckInHistoryDay[] = [];

		for (const date of dates) {
			if (date > today) continue;
			const checkIn = checkInByDate.get(date);
			const occs = (occurrencesByDate.get(date) ?? []).slice().sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
			const items: CheckInHistoryItem[] = occs.map((occ) => ({
				occurrenceId: occ.occurrenceId,
				jobId: occ.jobId,
				jobName: jobNameById.get(occ.jobId) ?? "已删除任务",
				scheduledAt: occ.scheduledAt,
				status: occ.status,
				error: occ.error,
			}));
			const completedFromOccs = items.filter((item) => item.status === "success").length;
			const skippedFromOccs = items.filter((item) => item.status === "skipped").length;
			const completedCount = Math.max(completedFromOccs, checkIn?.completedOccurrenceIds.length ?? 0);
			const requiredFromOccs = Math.max(0, items.length - skippedFromOccs);
			const totalCount = Math.max(requiredFromOccs, completedCount);
			days.push({
				date,
				checkedIn: Boolean(checkIn),
				checkedInAt: checkIn?.checkedInAt,
				completedCount,
				totalCount,
				items,
			});
		}

		return days.sort((a, b) => a.date.localeCompare(b.date));
	}

	/**
	 * Read-only daily aggregation of check-in records and recorded occurrences
	 * for heatmap & history inspection.
	 */
	history(now: Date = new Date()): CheckInHistoryDay[] {
		return this.buildHistory(
			now,
			this.list(),
			this.jobStore.listRuns(undefined, 500),
			this.jobStore.list(),
			this.listOccurrenceRecords(),
		);
	}

	async historyAsync(now: Date = new Date()): Promise<CheckInHistoryDay[]> {
		const [checkInRecords, runs, jobs, occurrenceRecords] = await Promise.all([
			this.listAsync(),
			this.jobStore.listRunsAsync(undefined, 500),
			this.jobStore.listAsync(),
			this.listOccurrenceRecordsAsync(),
		]);
		return this.buildHistory(now, checkInRecords, runs, jobs, occurrenceRecords);
	}

	private buildTodayPlan(
		now: Date,
		occurrenceRecordsList: OccurrenceRecord[],
		allJobs: ScheduledJob[],
	): TodayLearningPlan {
		const today = dateKeyForTimeZone(now, this.timezone);
		const occurrenceRecords = new Map(occurrenceRecordsList.map((record) => [record.occurrenceId, record]));
		const jobs = allJobs
			.filter((job) => isLearningJob(job))
			.map((job): CheckInJobStatus | null => {
				const isOneShot = Boolean(job.runAt) || isOneShotCron(job.cron);
				const scheduledAt = scheduledOccurrencesForDate(job, today, this.timezone);
				if (scheduledAt.length === 0) return null;
				// A settled one-shot learning job auto-disables so it will not repeat
				// next year; keep it visible in today's plan so today's check-in stays intact.
				if (!job.enabled) {
					if (!isOneShot) return null;
					const hasSettled = scheduledAt.some((at) => {
						const status = occurrenceRecords.get(occurrenceIdFor(job.id, at))?.status;
						return status === "success" || status === "skipped";
					});
					if (!hasSettled) return null;
				}
				return {
					jobId: job.id,
					jobName: job.name,
					taskType: job.taskType,
					occurrences: scheduledAt.map((at) => {
						const occurrenceId = occurrenceIdFor(job.id, at);
						const record = occurrenceRecords.get(occurrenceId);
						return {
							occurrenceId,
							jobId: job.id,
							jobName: job.name,
							taskType: job.taskType,
							scheduledAt: at,
							status: record?.status ?? "pending",
							error: record?.error,
						};
					}),
				};
			})
			.filter((job): job is CheckInJobStatus => job !== null);

		return { today, timezone: this.timezone, jobs };
	}

	getTodayPlan(now: Date = new Date()): TodayLearningPlan {
		return this.buildTodayPlan(now, this.listOccurrenceRecords(), this.jobStore.list());
	}

	async getTodayPlanAsync(now: Date = new Date()): Promise<TodayLearningPlan> {
		const [occurrenceRecordsList, allJobs] = await Promise.all([
			this.listOccurrenceRecordsAsync(),
			this.jobStore.listAsync(),
		]);
		return this.buildTodayPlan(now, occurrenceRecordsList, allJobs);
	}

	private reconcileCheckInRecords(
		now: Date,
		plan: TodayLearningPlan,
		rawRecords: CheckInRecord[],
	): {
		records: CheckInRecord[];
		changed: boolean;
		todayRecord: CheckInRecord | undefined;
		dayStatus: CheckInDayStatus;
		completedCount: number;
		skippedCount: number;
		failedCount: number;
		requiredCount: number;
		remainingCount: number;
	} {
		const occurrences = plan.jobs.flatMap((job) => job.occurrences);
		const completedCount = occurrences.filter((occurrence) => occurrence.status === "success").length;
		const skippedCount = occurrences.filter((occurrence) => occurrence.status === "skipped").length;
		const failedCount = occurrences.filter((occurrence) => occurrence.status === "error").length;
		const requiredCount = occurrences.length - skippedCount;
		const remainingCount = requiredCount - completedCount;
		const dayStatus: CheckInDayStatus = occurrences.length === 0 || requiredCount === 0
			? "no_tasks"
			: remainingCount === 0
				? "completed"
				: "pending";

		let records = rawRecords;
		let changed = false;
		let todayRecord = records.find((record) => record.date === plan.today);
		if (dayStatus === "completed") {
			const completedOccurrenceIds = occurrences
				.filter((occurrence) => occurrence.status === "success")
				.map((occurrence) => occurrence.occurrenceId)
				.sort();
			const sameCompletionSet = todayRecord
				? areSameStrings(todayRecord.completedOccurrenceIds, completedOccurrenceIds)
				: false;
			if (!todayRecord || !sameCompletionSet) {
				todayRecord = {
					date: plan.today,
					checkedInAt: sameCompletionSet ? todayRecord!.checkedInAt : now.toISOString(),
					completedOccurrenceIds,
				};
				records = [...records.filter((record) => record.date !== plan.today), todayRecord];
				changed = true;
			}
		} else if (todayRecord && todayRecord.completedOccurrenceIds.length > 0) {
			records = records.filter((record) => record.date !== plan.today);
			todayRecord = undefined;
			changed = true;
		}
		return {
			records,
			changed,
			todayRecord,
			dayStatus,
			completedCount,
			skippedCount,
			failedCount,
			requiredCount,
			remainingCount,
		};
	}

	private buildCheckInStatus(
		plan: TodayLearningPlan,
		reconciled: ReturnType<CheckInStore["reconcileCheckInRecords"]>,
		allJobs: ScheduledJob[],
		occurrenceRecordsList: OccurrenceRecord[],
	): CheckInStatus {
		const validDates = reconciled.records
			.filter((record) => record.date <= plan.today)
			.filter((record) => record.date !== plan.today || reconciled.dayStatus === "completed")
			.map((record) => record.date)
			.sort()
			.reverse();
		const isNeutralGapDay = createNeutralGapDayChecker(allJobs, occurrenceRecordsList, this.timezone);

		return {
			today: plan.today,
			timezone: plan.timezone,
			dayStatus: reconciled.dayStatus,
			todayCheckedIn: reconciled.dayStatus === "completed",
			checkedInAt: reconciled.dayStatus === "completed" ? reconciled.todayRecord?.checkedInAt : undefined,
			requiredCount: reconciled.requiredCount,
			completedCount: reconciled.completedCount,
			remainingCount: reconciled.remainingCount,
			failedCount: reconciled.failedCount,
			skippedCount: reconciled.skippedCount,
			currentStreak: calculateCurrentStreak(validDates, plan.today, isNeutralGapDay),
			longestStreak: calculateLongestStreak(validDates, isNeutralGapDay),
			totalCount: validDates.length,
			jobs: plan.jobs,
		};
	}

	status(now: Date = new Date()): CheckInStatus {
		const occurrenceRecordsList = this.listOccurrenceRecords();
		const allJobs = this.jobStore.list();
		const plan = this.buildTodayPlan(now, occurrenceRecordsList, allJobs);
		const reconciled = this.reconcileCheckInRecords(now, plan, this.list());
		if (reconciled.changed) {
			writeJson(this.filePath, reconciled.records);
		}
		return this.buildCheckInStatus(plan, reconciled, allJobs, occurrenceRecordsList);
	}

	async statusAsync(now: Date = new Date()): Promise<CheckInStatus> {
		const [occurrenceRecordsList, allJobs, currentRecords] = await Promise.all([
			this.listOccurrenceRecordsAsync(),
			this.jobStore.listAsync(),
			this.listAsync(),
		]);
		const plan = this.buildTodayPlan(now, occurrenceRecordsList, allJobs);
		const preview = this.reconcileCheckInRecords(now, plan, currentRecords);
		if (!preview.changed) {
			return this.buildCheckInStatus(plan, preview, allJobs, occurrenceRecordsList);
		}
		// Re-read occurrences and jobs inside the lock so a stale precomputed plan
		// can never erase a check-in completed while waiting for the lock.
		let finalOccurrences = occurrenceRecordsList;
		let finalJobs = allJobs;
		let finalPlan = plan;
		let finalResult!: ReturnType<CheckInStore["reconcileCheckInRecords"]>;
		await updateJsonLockedAsync<unknown>(
			this.filePath,
			[],
			async (diskRaw) => {
				const diskRecords = Array.isArray(diskRaw)
					? diskRaw.map(parseCheckInRecord).filter((r): r is CheckInRecord => r !== undefined)
					: [];
				[finalOccurrences, finalJobs] = await Promise.all([
					this.listOccurrenceRecordsAsync(),
					this.jobStore.listAsync(),
				]);
				finalPlan = this.buildTodayPlan(now, finalOccurrences, finalJobs);
				finalResult = this.reconcileCheckInRecords(now, finalPlan, diskRecords);
				return finalResult.changed ? finalResult.records : diskRecords;
			},
			{ shouldWrite: () => finalResult.changed },
		);
		return this.buildCheckInStatus(finalPlan, finalResult, finalJobs, finalOccurrences);
	}

	isCheckedInToday(now: Date = new Date()): boolean {
		return this.status(now).todayCheckedIn;
	}

	async isCheckedInTodayAsync(now: Date = new Date()): Promise<boolean> {
		return (await this.statusAsync(now)).todayCheckedIn;
	}

	private static readonly MAX_MEMORY_CLAIMED_OCCURRENCES = 2_000;
	private claimedOccurrences = new Map<string, number>();
	/** Short-lived handoff locks from POST /api/checkins/claim until the stream starts. */
	private reservedOccurrences = new Map<string, number>();

	private recordMemoryClaim(occurrenceId: string, nowMs: number = Date.now()): void {
		this.claimedOccurrences.delete(occurrenceId);
		this.claimedOccurrences.set(occurrenceId, nowMs);
		while (this.claimedOccurrences.size > CheckInStore.MAX_MEMORY_CLAIMED_OCCURRENCES) {
			const oldest = this.claimedOccurrences.keys().next().value;
			if (oldest === undefined) break;
			this.claimedOccurrences.delete(oldest);
		}
	}

	private pruneExpiredReservations(nowMs: number = Date.now()): void {
		for (const [id, expiresAt] of this.reservedOccurrences) {
			if (expiresAt <= nowMs) this.reservedOccurrences.delete(id);
		}
	}

	/**
	 * Hold a short-lived handoff lock after cancelling the deferred timer so
	 * the 5s scheduler tick cannot re-arm the same slot while the client
	 * creates its conversation and opens the run stream.
	 */
	reserveOccurrence(occurrenceId: string, ttlMs = 30_000): boolean {
		const nowMs = Date.now();
		this.pruneExpiredReservations(nowMs);
		if (this.claimedOccurrences.has(occurrenceId)) return false;
		if (this.reservedOccurrences.has(occurrenceId)) return false;
		this.reservedOccurrences.set(occurrenceId, nowMs + ttlMs);
		return true;
	}

	/**
	 * Reserve a slot for execution so cron re-fires, the deferred
	 * auto-execution and manual starts cannot double-run the same slot.
	 * A short-lived handoff reservation from /api/checkins/claim is promoted
	 * to an active execution claim here.
	 */
	claimOccurrence(occurrenceId: string): boolean {
		this.pruneExpiredReservations();
		if (this.claimedOccurrences.has(occurrenceId)) return false;
		this.reservedOccurrences.delete(occurrenceId);
		this.recordMemoryClaim(occurrenceId);
		return true;
	}

	releaseOccurrenceClaim(occurrenceId: string): void {
		this.claimedOccurrences.delete(occurrenceId);
		this.reservedOccurrences.delete(occurrenceId);
	}

	isOccurrenceClaimed(occurrenceId: string): boolean {
		this.pruneExpiredReservations();
		return this.claimedOccurrences.has(occurrenceId) || this.reservedOccurrences.has(occurrenceId);
	}

	async reserveOccurrenceAsync(occurrenceId: string, ttlMs = 30_000): Promise<boolean> {
		const nowMs = Date.now();
		let acquired = false;
		await updateJsonLockedAsync<OccurrenceClaimMap>(this.claimsFilePath, {}, (diskRaw) => {
			const claims = pruneOccurrenceClaims(parseOccurrenceClaimMap(diskRaw), nowMs);
			if (claims[occurrenceId]) return claims;
			claims[occurrenceId] = {
				pid: process.pid,
				kind: "reserved",
				updatedAt: nowMs,
				expiresAt: nowMs + ttlMs,
			};
			acquired = true;
			return claims;
		});
		if (acquired) {
			this.reservedOccurrences.set(occurrenceId, nowMs + ttlMs);
		}
		return acquired;
	}

	/**
	 * Cross-process atomic claim backed by claims.json so multiple server
	 * instances sharing the same dataDir cannot auto-execute or manually start
	 * the same occurrenceId concurrently.
	 */
	async claimOccurrenceAsync(occurrenceId: string): Promise<boolean> {
		const nowMs = Date.now();
		let acquired = false;
		await updateJsonLockedAsync<OccurrenceClaimMap>(this.claimsFilePath, {}, (diskRaw) => {
			const claims = pruneOccurrenceClaims(parseOccurrenceClaimMap(diskRaw), nowMs);
			const existing = claims[occurrenceId];
			if (existing?.kind === "claimed") return claims;
			if (existing?.kind === "reserved" && existing.pid !== process.pid) return claims;
			claims[occurrenceId] = { pid: process.pid, kind: "claimed", updatedAt: nowMs };
			acquired = true;
			return claims;
		});
		if (acquired) {
			this.reservedOccurrences.delete(occurrenceId);
			this.recordMemoryClaim(occurrenceId, nowMs);
		}
		return acquired;
	}

	async releaseOccurrenceClaimAsync(occurrenceId: string): Promise<void> {
		const nowMs = Date.now();
		await updateJsonLockedAsync<OccurrenceClaimMap>(this.claimsFilePath, {}, (diskRaw) => {
			const claims = pruneOccurrenceClaims(parseOccurrenceClaimMap(diskRaw), nowMs);
			const existing = claims[occurrenceId];
			// Never drop an active claim owned by another live process.
			if (existing && existing.pid === process.pid) {
				delete claims[occurrenceId];
			}
			return claims;
		});
		this.claimedOccurrences.delete(occurrenceId);
		this.reservedOccurrences.delete(occurrenceId);
	}

	async isOccurrenceClaimedAsync(occurrenceId: string): Promise<boolean> {
		if (this.isOccurrenceClaimed(occurrenceId)) return true;
		const nowMs = Date.now();
		const claims = pruneOccurrenceClaims(parseOccurrenceClaimMap(await readJsonAsync<unknown>(this.claimsFilePath, {})), nowMs);
		return Boolean(claims[occurrenceId]);
	}

	/**
	 * Find a user-selected occurrence, or the first pending/failed occurrence
	 * for the legacy generic "Run now" action. Skipped and successful slots are
	 * never selected again.
	 */
	resolveOccurrence(jobId: string, occurrenceId?: string, now: Date = new Date()): CheckInOccurrence | undefined {
		const candidates = this.getTodayPlan(now).jobs
			.find((job) => job.jobId === jobId)
			?.occurrences ?? [];
		if (occurrenceId) {
			const selected = candidates.find((occurrence) => occurrence.occurrenceId === occurrenceId);
			return selected && selected.status !== "success" && selected.status !== "skipped" ? selected : undefined;
		}
		return candidates.find((occurrence) => occurrence.status === "pending" || occurrence.status === "error");
	}

	async resolveOccurrenceAsync(jobId: string, occurrenceId?: string, now: Date = new Date()): Promise<CheckInOccurrence | undefined> {
		const candidates = (await this.getTodayPlanAsync(now)).jobs
			.find((job) => job.jobId === jobId)
			?.occurrences ?? [];
		if (occurrenceId) {
			const selected = candidates.find((occurrence) => occurrence.occurrenceId === occurrenceId);
			return selected && selected.status !== "success" && selected.status !== "skipped" ? selected : undefined;
		}
		return candidates.find((occurrence) => occurrence.status === "pending" || occurrence.status === "error");
	}

	/** Find any live occurrence, including one that was already completed. */
	getOccurrence(jobId: string, occurrenceId: string, now: Date = new Date()): CheckInOccurrence | undefined {
		return this.getTodayPlan(now).jobs
			.find((job) => job.jobId === jobId)
			?.occurrences.find((occurrence) => occurrence.occurrenceId === occurrenceId);
	}

	async getOccurrenceAsync(jobId: string, occurrenceId: string, now: Date = new Date()): Promise<CheckInOccurrence | undefined> {
		return (await this.getTodayPlanAsync(now)).jobs
			.find((job) => job.jobId === jobId)
			?.occurrences.find((occurrence) => occurrence.occurrenceId === occurrenceId);
	}

	/** Find a live occurrence by its stable id, including settled slots. */
	getOccurrenceById(occurrenceId: string, now: Date = new Date()): CheckInOccurrence | undefined {
		return this.getTodayPlan(now).jobs
			.flatMap((job) => job.occurrences)
			.find((occurrence) => occurrence.occurrenceId === occurrenceId);
	}

	async getOccurrenceByIdAsync(occurrenceId: string, now: Date = new Date()): Promise<CheckInOccurrence | undefined> {
		return (await this.getTodayPlanAsync(now)).jobs
			.flatMap((job) => job.occurrences)
			.find((occurrence) => occurrence.occurrenceId === occurrenceId);
	}

	private mergeOccurrenceRecord(records: OccurrenceRecord[], input: RecordCheckInOccurrenceInput, finishedAt: Date): OccurrenceRecord[] {
		const index = records.findIndex((record) => record.occurrenceId === input.occurrenceId);
		const current = index >= 0 ? records[index] : undefined;
		const status = current?.status === "success" || input.status === "success"
			? "success"
			: input.status;
		const next: OccurrenceRecord = {
			...input,
			status,
			date: dateKeyForTimeZone(new Date(input.scheduledAt), this.timezone),
			updatedAt: finishedAt.toISOString(),
		};
		const copy = [...records];
		if (index >= 0) copy[index] = next;
		else copy.push(next);
		return copy;
	}

	/**
	 * Persist the result for one planned slot and reconcile today's check-in.
	 * A successful attempt is sticky: a later failed retry cannot undo a slot
	 * that already succeeded.
	 */
	recordOccurrence(input: RecordCheckInOccurrenceInput): CheckInOccurrenceResult {
		const finishedAt = new Date(input.finishedAt);
		const before = this.status(finishedAt);
		const nextRecords = this.mergeOccurrenceRecord(this.listOccurrenceRecords(), input, finishedAt);
		writeJson(this.occurrencesFilePath, nextRecords);

		const after = this.status(finishedAt);
		return {
			status: after,
			justCompleted: !before.todayCheckedIn && after.todayCheckedIn,
		};
	}

	/** Cross-process locked non-blocking variant for scheduler/API routes. */
	async recordOccurrenceAsync(input: RecordCheckInOccurrenceInput): Promise<CheckInOccurrenceResult> {
		const finishedAt = new Date(input.finishedAt);
		const before = await this.statusAsync(finishedAt);
		await updateJsonLockedAsync<unknown>(this.occurrencesFilePath, [], (diskRaw) => {
			const diskRecords = Array.isArray(diskRaw) ? diskRaw.filter(isOccurrenceRecord) : [];
			return this.mergeOccurrenceRecord(diskRecords, input, finishedAt);
		});

		const after = await this.statusAsync(finishedAt);
		return {
			status: after,
			justCompleted: !before.todayCheckedIn && after.todayCheckedIn,
		};
	}

	private listOccurrenceRecords(): OccurrenceRecord[] {
		const records = readJson<unknown>(this.occurrencesFilePath, []);
		if (!Array.isArray(records)) return [];
		return records.filter(isOccurrenceRecord);
	}

	private async listOccurrenceRecordsAsync(): Promise<OccurrenceRecord[]> {
		const records = await readJsonAsync<unknown>(this.occurrencesFilePath, []);
		if (!Array.isArray(records)) return [];
		return records.filter(isOccurrenceRecord);
	}
}

function parseCheckInRecord(value: unknown): CheckInRecord | undefined {
	if (!value || typeof value !== "object") return undefined;
	const record = value as Partial<CheckInRecord>;
	if (typeof record.date !== "string" || !DATE_KEY_RE.test(record.date)
		|| typeof record.checkedInAt !== "string") return undefined;
	return {
		date: record.date,
		checkedInAt: record.checkedInAt,
		// Records written before task-driven check-ins have no occurrence IDs.
		// They remain useful for historical streaks but cannot satisfy today's plan.
		completedOccurrenceIds: Array.isArray(record.completedOccurrenceIds)
			? record.completedOccurrenceIds.filter((id): id is string => typeof id === "string")
			: [],
	};
}

function isOccurrenceRecord(value: unknown): value is OccurrenceRecord {
	if (!value || typeof value !== "object") return false;
	const record = value as Partial<OccurrenceRecord>;
	return typeof record.occurrenceId === "string"
		&& typeof record.jobId === "string"
		&& typeof record.scheduledAt === "string"
		&& (record.status === "success" || record.status === "error" || record.status === "skipped")
		&& typeof record.runId === "string"
		&& typeof record.finishedAt === "string"
		&& typeof record.date === "string"
		&& DATE_KEY_RE.test(record.date)
		&& typeof record.updatedAt === "string";
}

function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

function parseOccurrenceClaimMap(value: unknown): OccurrenceClaimMap {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const result: OccurrenceClaimMap = {};
	for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as Partial<OccurrenceClaimRecord>;
		if (typeof entry.pid !== "number" || !Number.isInteger(entry.pid) || entry.pid <= 0) continue;
		if (entry.kind !== "reserved" && entry.kind !== "claimed") continue;
		if (typeof entry.updatedAt !== "number") continue;
		result[id] = {
			pid: entry.pid,
			kind: entry.kind,
			updatedAt: entry.updatedAt,
			...(typeof entry.expiresAt === "number" ? { expiresAt: entry.expiresAt } : {}),
		};
	}
	return result;
}

function pruneOccurrenceClaims(claims: OccurrenceClaimMap, nowMs: number): OccurrenceClaimMap {
	const next: OccurrenceClaimMap = {};
	for (const [id, entry] of Object.entries(claims)) {
		if (entry.kind === "reserved" && (entry.expiresAt ?? 0) <= nowMs) continue;
		if (entry.kind === "claimed" && !isPidAlive(entry.pid)) continue;
		next[id] = entry;
	}
	return next;
}

function areSameStrings(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	const left = [...a].sort();
	const right = [...b].sort();
	return left.every((value, index) => value === right[index]);
}
