import { ApiClient } from "../api";
import { ActivityTracker } from "../jira/activityTracker";
import { VcsController } from "../vcs/controller";
import { TaskSessionManager } from "../session";
import { analyzeTaskCompetitionDiff } from "./teamCompetitionDiff";

type LogLevel = "info" | "warn" | "error";

export class TaskCompetitionTracker {
    private readonly activityTracker: ActivityTracker;
    private timer: NodeJS.Timeout | undefined;
    private lastCompetitionCommit: string | null = null;

    constructor(
        private readonly sessionManager: TaskSessionManager,
        private readonly vcs: VcsController,
        private readonly persistLastCommit: (commit: string | null) => Promise<void>,
        private readonly log: (message: string, level?: LogLevel) => void,
        private readonly intervalMs: number = 15 * 60 * 1000
    ) {
        this.activityTracker = new ActivityTracker({ idleThresholdMs: 120_000 });
        this.activityTracker.start();
    }

    hydrate(lastCommit: string | null) {
        this.lastCompetitionCommit = lastCommit;
        this.activityTracker.reset();
    }

    async captureNow() {
        await this.captureSnapshot();
    }

    start() {
        if (this.timer) return;
        this.timer = setInterval(() => {
            void this.captureSnapshot();
        }, this.intervalMs);
    }

    dispose() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
        this.activityTracker.dispose();
    }

    private async captureSnapshot() {
        const session = await this.sessionManager.get();
        if (!session) return;

        const history = await this.vcs.getHistoryState();
        const currentCommit = history?.head?.commit || null;
        if (!currentCommit) return;

        if (!this.lastCompetitionCommit) {
            this.lastCompetitionCommit = currentCommit;
            await this.persistLastCommit(currentCommit);
            this.activityTracker.reset();
            return;
        }

        if (currentCommit === this.lastCompetitionCommit) {
            return;
        }

        try {
            const diffText = await this.vcs.diff(this.lastCompetitionCommit, currentCommit);
            const summary = analyzeTaskCompetitionDiff(diffText);

            if (
                summary.changedFilesCount <= 0 &&
                summary.locTotal <= 0 &&
                !summary.architectureChange &&
                !summary.logicChange &&
                !summary.specificationUiChange
            ) {
                this.lastCompetitionCommit = currentCommit;
                await this.persistLastCommit(currentCommit);
                return;
            }

            const endedAt = new Date();
            const taskStartedAtMs = session.storedAt || endedAt.getTime();
            const humanActiveMs = this.activityTracker.peekActiveMs();

            const api = new ApiClient(session);
            await api.recordTaskActivitySnapshot({
                windowStartedAt: new Date(Math.max(taskStartedAtMs, endedAt.getTime() - this.intervalMs)).toISOString(),
                windowEndedAt: endedAt.toISOString(),
                taskStartedAt: new Date(taskStartedAtMs).toISOString(),
                taskAgeMinutes: Math.max(0, Math.round((endedAt.getTime() - taskStartedAtMs) / 60000)),
                humanActiveMs,
                locAdded: summary.locAdded,
                locRemoved: summary.locRemoved,
                locTotal: summary.locTotal,
                changedFiles: summary.changedFiles,
                changedFilesCount: summary.changedFilesCount,
                architectureChange: summary.architectureChange,
                logicChange: summary.logicChange,
                specificationUiChange: summary.specificationUiChange,
                architectureFilesCount: summary.architectureFilesCount,
                logicFilesCount: summary.logicFilesCount,
                specificationUiFilesCount: summary.specificationUiFilesCount,
            });

            this.activityTracker.consumeActiveMs();
            this.lastCompetitionCommit = currentCommit;
            await this.persistLastCommit(currentCommit);

            this.log(
                `Tracked team-competition snapshot for ${summary.changedFilesCount} file(s): +${summary.locAdded}/-${summary.locRemoved}.`,
                "info"
            );
        } catch (e: any) {
            this.log(
                `Failed to send team-competition snapshot. Will retry on the next interval. ${e?.message || String(e)}`,
                "warn"
            );
        }
    }
}
