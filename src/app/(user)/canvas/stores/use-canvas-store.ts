import { create } from "zustand";
import { nanoid } from "nanoid";

import { createClientSessionEpoch, type ClientSessionStamp } from "@/lib/client-session-epoch";
import type { CanvasProject, CanvasProjectSummary } from "@/lib/canvas-project-contract";
import { applyCanvasProjectMutation, canvasValuesEqual, createCanvasProjectMutation, hasCanvasProjectMutationChanges } from "@/lib/canvas-project-mutation";
import { summarizeCanvasProjectRecord } from "@/lib/canvas-project-summary";
import { CanvasProjectRequestError, createCanvasProject, deleteCanvasProjects as deleteCanvasProjectsRequest, getCanvasProject, listCanvasProjectSummaries, saveCanvasProjectMutation } from "@/services/api/canvas-projects";
import { useUserStore } from "@/stores/use-user-store";
import { draftConflictingNodeIds, rebaseDraftNodesOnServer, type CanvasDraftBase } from "./canvas-draft-rebase";

export type { CanvasProject, CanvasProjectSummary } from "@/lib/canvas-project-contract";

type CanvasProjectPatch = Partial<Pick<CanvasProject, "creativeConversationId" | "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "viewport">>;
/**
 * 保存状态：顶栏据此常驻展示「已保存 / 保存中 / 保存失败·重试 / 版本冲突」。
 * - nextRetryAt：error 时下一次自动重试的时间戳（指数退避；断网时为空，等 online 事件）
 * - offline：失败发生时浏览器处于离线状态
 * - phase：saving 时这一轮在做什么，只决定顶栏文案。缺省 = 普通保存（「保存中…」，含首次保存里
 *   网络抖动的静默重试）；retry = 已经失败过、由用户点「重试」或自动重试发起（「重试中…」）；
 *   reload / overwrite = 冲突处理里的「载入最新版本」「用我的版本覆盖」。
 */
export type CanvasProjectSavePhase = "retry" | "reload" | "overwrite";
export type CanvasProjectSaveState = { status: "saving" | "saved" | "error" | "conflict"; message?: string; nextRetryAt?: number; offline?: boolean; phase?: CanvasProjectSavePhase };

type CanvasStore = {
    hydrated: boolean;
    hydratedUserId: string;
    syncError?: string;
    summaries: CanvasProjectSummary[];
    summaryTotal: number;
    summaryPage: number;
    summaryPageSize: number;
    /** 列表搜索关键词：翻页时保留，项目改名不会自动清空 */
    summaryKeyword: string;
    /** 翻页/搜索时的"后台刷新"标记：有旧数据时不清空列表，只做淡出，避免整页闪成加载态 */
    summaryBusy: boolean;
    projects: CanvasProject[];
    saveStateByProject: Record<string, CanvasProjectSaveState>;
    /** 项目被「载入最新版本 / 恢复本地草稿」整体替换时自增，详情页据此重新灌入本地状态 */
    projectRevisionById: Record<string, number>;
    hydrate: (force?: boolean, page?: number, keyword?: string) => Promise<void>;
    searchProjects: (keyword: string) => Promise<void>;
    loadProject: (id: string, force?: boolean) => Promise<CanvasProject>;
    createProject: (title?: string, options?: { insertIntoList?: boolean }) => Promise<string>;
    importProject: (project: Partial<CanvasProject>, sourceHandoffId?: string) => Promise<string>;
    renameProject: (id: string, title: string) => void;
    deleteProjects: (ids: string[]) => Promise<void>;
    updateProject: (id: string, patch: CanvasProjectPatch) => void;
    flushProjectSave: (id: string, keepalive?: boolean) => Promise<void>;
    retryProjectSave: (id: string) => void;
    /** 409 冲突处理：丢弃本地未保存改动，载入服务端最新版本 */
    reloadProjectFromServer: (id: string) => Promise<void>;
    /** 409 冲突处理：以服务端最新版本为基线，把本地当前内容整体写回（用我的版本覆盖） */
    overwriteProjectWithLocal: (id: string) => Promise<void>;
    /** 409 冲突处理：把本地当前内容另存为一个新画布，返回新画布 id */
    saveProjectAsCopy: (id: string) => Promise<string>;
    /** 把上次未同步的本地草稿套到当前（服务端）版本上并保存 */
    restoreProjectDraft: (id: string, draft: CanvasProjectDraft) => void;
    /** 是否还有没落到服务端的改动（防抖中、请求中、失败或冲突） */
    hasPendingProjectSave: (id: string) => boolean;
    reset: () => void;
};

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const saveRetryCancellations = new Map<string, () => void>();
const saveQueues = new Map<string, Promise<void>>();
const latestProjectTimes = new Map<string, number>();
const persistedProjectSnapshots = new Map<string, CanvasProject>();
const mutationIdsByVersion = new Map<string, string>();
const projectRequests = new Map<string, Promise<CanvasProject>>();
const sessionEpoch = createClientSessionEpoch(() => useUserStore.getState().user?.id || "");
let hydrateRequestId = 0;
let hydrateRequest: (ClientSessionStamp & { requestId: number; promise: Promise<void> }) | null = null;

export const useCanvasStore = create<CanvasStore>((set, get) => ({
    hydrated: false,
    hydratedUserId: "",
    summaries: [],
    summaryTotal: 0,
    summaryPage: 1,
    summaryPageSize: 12,
    summaryKeyword: "",
    summaryBusy: false,
    projects: [],
    saveStateByProject: {},
    projectRevisionById: {},
    hydrate: async (force = false, requestedPage, requestedKeyword) => {
        const userId = useUserStore.getState().user?.id || "";
        const keyword = requestedKeyword === undefined ? get().summaryKeyword : requestedKeyword.trim();
        if (!userId) {
            invalidateSession();
            set({ hydrated: true, hydratedUserId: "", summaries: [], summaryTotal: 0, summaryPage: 1, summaryKeyword: keyword, summaryBusy: false, projects: [], saveStateByProject: {}, syncError: undefined });
            return;
        }
        const page = requestedPage || (get().hydratedUserId === userId ? get().summaryPage : 1);
        const pageSize = get().summaryPageSize;
        if (!force && get().hydrated && get().hydratedUserId === userId && get().summaryPage === page && get().summaryKeyword === keyword) return;
        const session = sessionEpoch.capture();
        if (!force && hydrateRequest?.userId === session.userId && hydrateRequest.epoch === session.epoch) return hydrateRequest.promise;
        const requestId = ++hydrateRequestId;
        const warm = get().hydrated && get().hydratedUserId === userId;
        set((state) => ({
            hydrated: warm ? true : false,
            summaryBusy: true,
            hydratedUserId: userId,
            summaries: state.hydratedUserId === userId ? state.summaries : [],
            projects: state.hydratedUserId === userId ? state.projects : [],
            saveStateByProject: state.hydratedUserId === userId ? state.saveStateByProject : {},
            syncError: undefined,
        }));
        const promise = loadSummaryPage(page, pageSize, keyword)
            .then((result) => {
                if (!isActiveHydrate(session, requestId)) return;
                set({ summaries: result.projects, summaryTotal: result.total, summaryPage: result.page, summaryPageSize: result.pageSize, summaryKeyword: keyword, summaryBusy: false, hydrated: true, hydratedUserId: userId });
            })
            .catch((error) => {
                if (isActiveHydrate(session, requestId)) set({ summaries: [], hydrated: false, summaryBusy: false, hydratedUserId: userId, summaryKeyword: keyword, syncError: error instanceof Error ? error.message : "画布项目加载失败" });
            })
            .finally(() => {
                if (hydrateRequest?.requestId === requestId) hydrateRequest = null;
            });
        hydrateRequest = { ...session, requestId, promise };
        return promise;
    },
    searchProjects: async (keyword) => {
        const next = keyword.trim();
        if (next === get().summaryKeyword) return;
        await get().hydrate(true, 1, next);
    },
    loadProject: async (id, force = false) => {
        const session = requireSession();
        const current = get().projects.find((project) => project.id === id);
        if (!force && current) return current;
        const key = sessionEpoch.key(session, id);
        const pending = projectRequests.get(key);
        if (!force && pending) return pending;
        const request = getCanvasProject(id)
            .then((project) => {
                assertCurrent(session);
                if (projectRequests.get(key) !== request) return project;
                latestProjectTimes.set(key, Date.parse(project.updatedAt) || Date.now());
                persistedProjectSnapshots.set(key, project);
                set((state) => ({
                    projects: [project, ...state.projects.filter((item) => item.id !== project.id)],
                    summaries: upsertSummary(state.summaries, project),
                    saveStateByProject: { ...state.saveStateByProject, [project.id]: { status: "saved" } },
                    syncError: undefined,
                }));
                return project;
            })
            .finally(() => {
                if (projectRequests.get(key) === request) projectRequests.delete(key);
            });
        projectRequests.set(key, request);
        return request;
    },
    createProject: async (title = "未命名画布", options) => {
        const session = requireSession();
        const project = await createCanvasProject({ title });
        assertCurrent(session);
        /* 建完就跳进画布的入口（新建 / 导入后进入）不该把卡片插进列表：
         * 插进去只会让列表在跳转前一帧多出一个「空画布」，看着像点了没反应又冒了个卡片。 */
        const insertIntoList = options?.insertIntoList !== false;
        set((state) => ({
            projects: [project, ...state.projects.filter((item) => item.id !== project.id)],
            summaries: insertIntoList && state.summaryPage === 1 ? upsertSummary(state.summaries, project).slice(0, state.summaryPageSize) : state.summaries,
            summaryTotal: insertIntoList ? state.summaryTotal + (state.summaries.some((item) => item.id === project.id) ? 0 : 1) : state.summaryTotal,
            saveStateByProject: { ...state.saveStateByProject, [project.id]: { status: "saved" } },
            syncError: undefined,
        }));
        persistedProjectSnapshots.set(sessionEpoch.key(session, project.id), project);
        return project.id;
    },
    importProject: async (project, sourceHandoffId) => {
        const session = requireSession();
        const created = await createCanvasProject({ title: project.title || "导入画布", sourceHandoffId, project });
        assertCurrent(session);
        set((state) => ({
            projects: [created, ...state.projects.filter((item) => item.id !== created.id)],
            summaries: state.summaryPage === 1 ? upsertSummary(state.summaries, created).slice(0, state.summaryPageSize) : state.summaries,
            summaryTotal: state.summaryTotal + (state.summaries.some((item) => item.id === created.id) ? 0 : 1),
            saveStateByProject: { ...state.saveStateByProject, [created.id]: { status: "saved" } },
            syncError: undefined,
        }));
        persistedProjectSnapshots.set(sessionEpoch.key(session, created.id), created);
        return created.id;
    },
    renameProject: (id, title) => {
        const nextTitle = title.trim();
        if (!nextTitle) return;
        if (get().projects.some((project) => project.id === id)) {
            mutateProject(id, (project) => (project.title === nextTitle ? project : { ...project, title: nextTitle }));
            return;
        }
        void get()
            .loadProject(id)
            .then(() => mutateProject(id, (project) => (project.title === nextTitle ? project : { ...project, title: nextTitle })))
            .catch((error) => set({ syncError: error instanceof Error ? error.message : "画布项目重命名失败" }));
    },
    deleteProjects: async (ids) => {
        const session = requireSession();
        const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
        if (!uniqueIds.length) return;
        uniqueIds.forEach((id) => {
            clearProjectSave(session, id);
            cancelProjectSaveRetry(session, id);
        });
        await Promise.all(uniqueIds.map((id) => saveQueues.get(sessionEpoch.key(session, id))?.catch(() => undefined)));
        assertCurrent(session);
        const result = await deleteCanvasProjectsRequest(uniqueIds);
        if (!sessionEpoch.isCurrent(session)) return;
        uniqueIds.forEach((id) => latestProjectTimes.delete(sessionEpoch.key(session, id)));
        uniqueIds.forEach((id) => persistedProjectSnapshots.delete(sessionEpoch.key(session, id)));
        mutationIdsByVersion.forEach((_, versionKey) => {
            if (uniqueIds.some((id) => versionKey.startsWith(`${id}:`))) mutationIdsByVersion.delete(versionKey);
        });
        set((state) => ({
            projects: state.projects.filter((project) => !uniqueIds.includes(project.id)),
            summaries: state.summaries.filter((project) => !uniqueIds.includes(project.id)),
            summaryTotal: Math.max(0, state.summaryTotal - result.deleted),
            saveStateByProject: Object.fromEntries(Object.entries(state.saveStateByProject).filter(([id]) => !uniqueIds.includes(id))),
            syncError: undefined,
        }));
        const state = get();
        const lastPage = Math.max(1, Math.ceil(state.summaryTotal / state.summaryPageSize));
        await get().hydrate(true, Math.min(state.summaryPage, lastPage));
    },
    updateProject: (id, patch) =>
        mutateProject(id, (project) => {
            const changed = Object.entries(patch).some(([key, value]) => !Object.is(project[key as keyof CanvasProject], value));
            return changed ? { ...project, ...patch } : project;
        }),
    flushProjectSave: async (id, keepalive = false) => {
        const session = sessionEpoch.capture();
        const project = get().projects.find((item) => item.id === id);
        if (!session.userId || !project) return;
        clearProjectSave(session, id);
        if (keepalive) {
            /* 页面即将卸载：在进队列之前同步写本地草稿。
             * 断网时前一笔保存还卡在静默重试的等待里，keepalive 这笔排在它后面，
             * 放在队列回调里写草稿的话页面卸载前根本轮不到（qa Q12：关页后改动丢失、也不提示恢复）。 */
            writeLeavingDraft(session, project);
            cancelProjectSaveRetry(session, id);
        }
        setProjectSaveState(id, { status: "saving" });
        await startProjectSave(session, project, keepalive);
    },
    retryProjectSave: (id) => {
        const session = sessionEpoch.capture();
        const project = get().projects.find((item) => item.id === id);
        if (!session.userId || !project) return;
        clearAutoRetry(session, id);
        queueSave(session, project, "retry");
    },
    reloadProjectFromServer: async (id) => {
        const session = requireSession();
        const key = sessionEpoch.key(session, id);
        clearProjectSave(session, id);
        clearAutoRetry(session, id);
        cancelProjectSaveRetry(session, id);
        await saveQueues.get(key)?.catch(() => undefined);
        assertCurrent(session);
        setProjectSaveState(id, { status: "saving", message: "正在载入最新版本", phase: "reload" });
        try {
            await get().loadProject(id, true);
        } catch (error) {
            setProjectSaveState(id, { status: "conflict", message: error instanceof Error ? error.message : "载入最新版本失败" });
            throw error;
        }
        autoRetryAttempts.delete(key);
        clearCanvasProjectDraft(session.userId, id);
        bumpProjectRevision(id);
    },
    overwriteProjectWithLocal: async (id) => {
        const session = requireSession();
        const key = sessionEpoch.key(session, id);
        clearProjectSave(session, id);
        clearAutoRetry(session, id);
        cancelProjectSaveRetry(session, id);
        await saveQueues.get(key)?.catch(() => undefined);
        assertCurrent(session);
        setProjectSaveState(id, { status: "saving", message: "正在用本地版本覆盖", phase: "overwrite" });
        let latest: CanvasProject;
        try {
            latest = await getCanvasProject(id);
        } catch (error) {
            setProjectSaveState(id, { status: "conflict", message: error instanceof Error ? error.message : "获取服务端版本失败" });
            throw error;
        }
        assertCurrent(session);
        /* 基线换成服务端最新版本：diff 出来的 mutation 会把本地内容整体写回（含删除服务端多出来的节点）。
         * 视口不参与：沿用服务端的值，避免把只属于本标签页的平移缩放写回去。 */
        persistedProjectSnapshots.set(key, latest);
        latestProjectTimes.set(key, Math.max(latestProjectTimes.get(key) || 0, Date.parse(latest.updatedAt) || 0));
        const local = get().projects.find((item) => item.id === id);
        if (!local) return;
        /* 上一次 409 的请求已为这个版本登记过 mutationId；覆盖写的内容不同，必须换新 id，否则会命中服务端幂等去重 */
        mutationIdsByVersion.delete(`${id}:${local.updatedAt}`);
        await startProjectSave(session, { ...local, viewport: latest.viewport });
    },
    saveProjectAsCopy: async (id) => {
        const local = get().projects.find((item) => item.id === id);
        if (!local) throw new Error("画布项目尚未加载");
        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, creativeConversationId: _conversationId, sourceHandoffId: _handoff, ...content } = local;
        void _id;
        void _createdAt;
        void _updatedAt;
        void _conversationId;
        void _handoff;
        return get().importProject({ ...content, title: `${local.title || "未命名画布"}（副本）` });
    },
    restoreProjectDraft: (id, draft) => {
        const session = sessionEpoch.capture();
        if (!session.userId) return;
        clearCanvasProjectDraft(session.userId, id);
        clearAutoRetry(session, id);
        /* 草稿里的生成状态/结果可能比服务端旧（拍快照时还在生成中）：先变基到当前版本，结果不倒退 */
        mutateProject(id, (project) => ({ ...project, ...draft.project, nodes: rebaseDraftNodesOnServer(draft.project.nodes, project.nodes, draft) }), { force: true });
        bumpProjectRevision(id);
    },
    hasPendingProjectSave: (id) => {
        const session = sessionEpoch.capture();
        if (!session.userId) return false;
        const key = sessionEpoch.key(session, id);
        const status = get().saveStateByProject[id]?.status;
        return saveTimers.has(key) || saveQueues.has(key) || (status !== undefined && status !== "saved");
    },
    reset: () => {
        invalidateSession();
        set({ hydrated: false, hydratedUserId: "", summaries: [], summaryTotal: 0, summaryPage: 1, summaryKeyword: "", summaryBusy: false, projects: [], saveStateByProject: {}, projectRevisionById: {}, syncError: undefined });
    },
}));

function bumpProjectRevision(projectId: string) {
    useCanvasStore.setState((state) => ({ projectRevisionById: { ...state.projectRevisionById, [projectId]: (state.projectRevisionById[projectId] || 0) + 1 } }));
}

function mutateProject(projectId: string, updater: (project: CanvasProject) => CanvasProject, options?: { force?: boolean }) {
    const session = sessionEpoch.capture();
    if (!session.userId) return;
    let nextProject: CanvasProject | undefined;
    useCanvasStore.setState((state) => {
        const projects = state.projects.map((project) => {
            if (project.id !== projectId) return project;
            const updated = updater(project);
            if (updated === project) return project;
            nextProject = { ...updated, updatedAt: nextUpdatedAt(session, project) };
            return nextProject;
        });
        return { projects, summaries: nextProject ? upsertSummary(state.summaries, nextProject) : state.summaries };
    });
    if (!nextProject) return;
    /* 冲突未处理前不再往服务端发：每次都会同样 409，还会把顶栏的「冲突」闪成「保存中」。
     * 改动留在本地，等用户在顶栏选择「载入最新 / 覆盖 / 另存副本」。 */
    if (!options?.force && useCanvasStore.getState().saveStateByProject[projectId]?.status === "conflict") return;
    queueSave(session, nextProject);
}

function queueSave(session: ClientSessionStamp, project: CanvasProject, phase?: CanvasProjectSavePhase) {
    const key = sessionEpoch.key(session, project.id);
    clearProjectSave(session, project.id);
    setProjectSaveState(project.id, phase ? { status: "saving", phase } : { status: "saving" });
    saveTimers.set(
        key,
        setTimeout(() => {
            saveTimers.delete(key);
            if (!sessionEpoch.isCurrent(session)) return;
            void startProjectSave(session, project);
        }, 250),
    );
}

function startProjectSave(session: ClientSessionStamp, project: CanvasProject, keepalive = false) {
    const key = sessionEpoch.key(session, project.id);
    const previous = saveQueues.get(key) || Promise.resolve();
    const operation = previous.then(async () => {
        if (!sessionEpoch.isCurrent(session)) return;
        try {
            const base = persistedProjectSnapshots.get(key);
            if (!base) throw new Error("画布项目版本尚未加载，请刷新后重试");
            const mutationKey = `${project.id}:${project.updatedAt}`;
            const mutationId = mutationIdsByVersion.get(mutationKey) || nanoid();
            mutationIdsByVersion.set(mutationKey, mutationId);
            const mutation = createCanvasProjectMutation(base, project, mutationId);
            if (!hasCanvasProjectMutationChanges(mutation)) {
                if (mutationIdsByVersion.get(mutationKey) === mutationId) mutationIdsByVersion.delete(mutationKey);
                acknowledgeProjectSnapshot(project, base);
                return;
            }
            let useKeepalive = keepalive;
            if (keepalive) {
                /* 页面即将卸载：先同步写一份本地草稿兜底（下次打开时若服务端已一致会静默清掉）。
                 * 浏览器对 keepalive 请求体有 64KB 上限，超限会直接失败且不重试，这时降级为普通 fetch 尽力发送。 */
                writeCanvasProjectDraft(session.userId, project, base.updatedAt, base);
                if (estimateMutationBodyBytes(mutation) > KEEPALIVE_BODY_LIMIT) useKeepalive = false;
            }
            const saved = await saveProjectMutationWithRetry(session, project.id, mutation, useKeepalive, keepalive);
            if (!saved) return;
            if (!sessionEpoch.isCurrent(session)) return;
            const acknowledged = applyCanvasProjectMutation(base, mutation, saved.updatedAt);
            if (mutationIdsByVersion.get(mutationKey) === mutationId) mutationIdsByVersion.delete(mutationKey);
            persistedProjectSnapshots.set(key, acknowledged);
            acknowledgeProjectSnapshot(project, acknowledged);
        } catch (error) {
            if (!sessionEpoch.isCurrent(session)) return;
            const latest = useCanvasStore.getState().projects.find((item) => item.id === project.id);
            if (latest?.updatedAt === project.updatedAt) {
                const isConflict = error instanceof CanvasProjectRequestError && error.status === 409;
                const offline = isBrowserOffline();
                const message = isConflict ? (error as Error).message || "画布已在其他页面或设备上更新" : offline ? "网络已断开，恢复连接后会自动保存" : saveErrorMessage(error);
                /* 失败的改动先落一份本地草稿：就算用户直接关掉页面，下次打开也能提示恢复，不会静默丢失 */
                const base = persistedProjectSnapshots.get(key);
                if (base) writeCanvasProjectDraft(session.userId, project, base.updatedAt, base);
                const nextRetryAt = !isConflict && isRetryableSaveError(error) ? scheduleAutoRetry(session, project.id) : undefined;
                const saveState: CanvasProjectSaveState = isConflict ? { status: "conflict", message } : { status: "error", message, ...(nextRetryAt ? { nextRetryAt } : {}), ...(offline ? { offline } : {}) };
                useCanvasStore.setState((state) => ({ syncError: message, saveStateByProject: { ...state.saveStateByProject, [project.id]: saveState } }));
            }
        }
    });
    saveQueues.set(key, operation);
    void operation.finally(() => {
        if (saveQueues.get(key) === operation) saveQueues.delete(key);
    });
    return operation;
}

/** 同步写「离开前」草稿：只有相对已确认的服务端版本确实有改动时才写，避免留下无意义的草稿 */
function writeLeavingDraft(session: ClientSessionStamp, project: CanvasProject | undefined) {
    if (!project || !session.userId || !sessionEpoch.isCurrent(session)) return;
    const base = persistedProjectSnapshots.get(sessionEpoch.key(session, project.id));
    if (!base) return;
    if (!hasCanvasProjectMutationChanges(createCanvasProjectMutation(base, project, "leaving-draft"))) return;
    writeCanvasProjectDraft(session.userId, project, base.updatedAt, base);
}

function acknowledgeProjectSnapshot(requested: CanvasProject, acknowledged: CanvasProject) {
    if (useCanvasStore.getState().projects.find((item) => item.id === acknowledged.id)?.updatedAt === requested.updatedAt) onProjectFullySaved(acknowledged.id);
    useCanvasStore.setState((state) => {
        const current = state.projects.find((item) => item.id === acknowledged.id);
        const isLatest = current?.updatedAt === requested.updatedAt;
        const visibleProject = isLatest ? acknowledged : current || acknowledged;
        return {
            projects: state.projects.map((item) => (item.id === acknowledged.id && isLatest ? acknowledged : item)),
            summaries: upsertSummary(state.summaries, visibleProject),
            saveStateByProject: isLatest ? { ...state.saveStateByProject, [requested.id]: { status: "saved" } } : state.saveStateByProject,
            syncError: undefined,
        };
    });
}

function setProjectSaveState(projectId: string, saveState: CanvasProjectSaveState) {
    useCanvasStore.setState((state) => ({ saveStateByProject: { ...state.saveStateByProject, [projectId]: saveState }, syncError: saveState.status === "saving" ? undefined : state.syncError }));
}

function nextUpdatedAt(session: ClientSessionStamp, project: CanvasProject) {
    const key = sessionEpoch.key(session, project.id);
    const previous = Math.max(Date.parse(project.updatedAt) || 0, latestProjectTimes.get(key) || 0);
    const next = Math.max(Date.now(), previous + 1);
    latestProjectTimes.set(key, next);
    return new Date(next).toISOString();
}

function clearProjectSave(session: ClientSessionStamp, projectId: string) {
    const key = sessionEpoch.key(session, projectId);
    const timer = saveTimers.get(key);
    if (timer) clearTimeout(timer);
    saveTimers.delete(key);
}

async function saveProjectMutationWithRetry(session: ClientSessionStamp, projectId: string, mutation: ReturnType<typeof createCanvasProjectMutation>, keepalive: boolean, leaving = keepalive) {
    for (let attempt = 0; ; attempt += 1) {
        try {
            return keepalive ? await saveCanvasProjectMutation(projectId, mutation, { keepalive: true }) : await saveCanvasProjectMutation(projectId, mutation);
        } catch (error) {
            if (leaving || !isRetryableSaveError(error) || attempt >= SAVE_RETRY_DELAYS.length) throw error;
            /* 进入静默重试（多半是断网）：先把这份改动落到本地草稿，用户这时直接关页也不会丢 */
            writeLeavingDraft(session, useCanvasStore.getState().projects.find((item) => item.id === projectId));
            /* 静默重试不改顶栏主文案：首次保存仍显示「保存中…」，用户发起的重试仍是「重试中…」 */
            const phase = useCanvasStore.getState().saveStateByProject[projectId]?.phase;
            setProjectSaveState(projectId, { status: "saving", message: "网络波动，正在重新保存", ...(phase ? { phase } : {}) });
            if (!(await waitForProjectSaveRetry(session, projectId, SAVE_RETRY_DELAYS[attempt]))) return null;
            if (!sessionEpoch.isCurrent(session)) return null;
        }
    }
}

function waitForProjectSaveRetry(session: ClientSessionStamp, projectId: string, delay: number) {
    const key = sessionEpoch.key(session, projectId);
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (retry: boolean) => {
            if (settled) return;
            settled = true;
            if (saveRetryCancellations.get(key) === cancel) saveRetryCancellations.delete(key);
            resolve(retry);
        };
        const timer = setTimeout(() => finish(true), delay);
        const cancel = () => {
            clearTimeout(timer);
            finish(false);
        };
        saveRetryCancellations.set(key, cancel);
    });
}

function cancelProjectSaveRetry(session: ClientSessionStamp, projectId: string) {
    const key = sessionEpoch.key(session, projectId);
    saveRetryCancellations.get(key)?.();
}

function isRetryableSaveError(error: unknown) {
    return !(error instanceof CanvasProjectRequestError) || error.status === 408 || error.status === 429 || error.status >= 500;
}

function isActiveHydrate(session: ClientSessionStamp, requestId: number) {
    return sessionEpoch.isCurrent(session) && hydrateRequest?.requestId === requestId;
}

function requireSession() {
    const session = sessionEpoch.capture();
    if (!session.userId) throw new Error("请先登录");
    return session;
}

function assertCurrent(session: ClientSessionStamp) {
    if (!sessionEpoch.isCurrent(session)) throw new Error("登录会话已变更，请重试");
}

function invalidateSession() {
    sessionEpoch.invalidate();
    hydrateRequest = null;
    saveTimers.forEach((timer) => clearTimeout(timer));
    saveTimers.clear();
    saveRetryCancellations.forEach((cancel) => cancel());
    saveRetryCancellations.clear();
    autoRetryTimers.forEach((timer) => clearTimeout(timer));
    autoRetryTimers.clear();
    autoRetryAttempts.clear();
    latestProjectTimes.clear();
    persistedProjectSnapshots.clear();
    mutationIdsByVersion.clear();
    projectRequests.clear();
}

const SAVE_RETRY_DELAYS = [1_000, 2_500, 5_000] as const;

/* ---------- 失败后的自动重试（指数退避） ---------- */

const autoRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const autoRetryAttempts = new Map<string, number>();
/** 自动重试的退避：5s → 10s → 20s → 40s → 60s 封顶 */
export const SAVE_AUTO_RETRY_BASE_MS = 5_000;
export const SAVE_AUTO_RETRY_MAX_MS = 60_000;

export function saveAutoRetryDelay(attempt: number) {
    return Math.min(SAVE_AUTO_RETRY_MAX_MS, SAVE_AUTO_RETRY_BASE_MS * 2 ** Math.max(0, attempt));
}

function scheduleAutoRetry(session: ClientSessionStamp, projectId: string) {
    const key = sessionEpoch.key(session, projectId);
    const existing = autoRetryTimers.get(key);
    if (existing) clearTimeout(existing);
    autoRetryTimers.delete(key);
    /* 离线时不空转：等 online 事件（详情页监听）再立即重试 */
    if (isBrowserOffline()) return undefined;
    const attempt = autoRetryAttempts.get(key) || 0;
    const delay = saveAutoRetryDelay(attempt);
    autoRetryAttempts.set(key, attempt + 1);
    autoRetryTimers.set(
        key,
        setTimeout(() => {
            autoRetryTimers.delete(key);
            if (!sessionEpoch.isCurrent(session)) return;
            if (useCanvasStore.getState().saveStateByProject[projectId]?.status !== "error") return;
            const project = useCanvasStore.getState().projects.find((item) => item.id === projectId);
            if (project) queueSave(session, project, "retry");
        }, delay),
    );
    return Date.now() + delay;
}

function clearAutoRetry(session: ClientSessionStamp, projectId: string) {
    const key = sessionEpoch.key(session, projectId);
    const timer = autoRetryTimers.get(key);
    if (timer) clearTimeout(timer);
    autoRetryTimers.delete(key);
}

function onProjectFullySaved(projectId: string) {
    const session = sessionEpoch.capture();
    if (!session.userId) return;
    clearAutoRetry(session, projectId);
    autoRetryAttempts.delete(sessionEpoch.key(session, projectId));
    clearCanvasProjectDraft(session.userId, projectId);
}

function isBrowserOffline() {
    return typeof navigator !== "undefined" && navigator.onLine === false;
}

function saveErrorMessage(error: unknown) {
    if (error instanceof CanvasProjectRequestError) {
        if (error.status === 401) return "登录已失效，请重新登录后重试";
        if (error.status === 413) return "画布内容过大，保存失败";
        return error.message || "画布保存失败";
    }
    /* fetch 抛的 TypeError（Failed to fetch 等）对用户没意义 */
    if (error instanceof TypeError) return "网络异常，画布保存失败";
    return error instanceof Error && error.message ? error.message : "画布保存失败";
}

/* ---------- 页面卸载兜底：keepalive 体积估算 + 本地草稿 ---------- */

/** 浏览器对所有在途 keepalive 请求体合计 64KiB 上限，留出余量 */
export const KEEPALIVE_BODY_LIMIT = 60 * 1024;

export function estimateMutationBodyBytes(mutation: unknown) {
    const body = JSON.stringify({ mutation });
    return typeof TextEncoder === "undefined" ? body.length * 3 : new TextEncoder().encode(body).length;
}

const DRAFT_STORAGE_PREFIX = "rainmind:canvas-draft:";
const VIEWPORT_STORAGE_PREFIX = "rainmind:canvas-viewport:";

type CanvasProjectDraftContent = Pick<CanvasProject, "title" | "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo">;
export type CanvasProjectDraft = { version: 1; projectId: string; userId: string; savedAt: number; baseUpdatedAt: string; project: CanvasProjectDraftContent } & CanvasDraftBase;

function safeStorage(): Storage | null {
    try {
        return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
    } catch {
        return null;
    }
}

function draftStorageKey(userId: string, projectId: string) {
    return `${DRAFT_STORAGE_PREFIX}${userId}:${projectId}`;
}

/** 同步写本地草稿（页面卸载时也能完成）；超出配额等失败返回 false */
export function writeCanvasProjectDraft(userId: string, project: CanvasProject, baseUpdatedAt: string, base?: CanvasProject) {
    const storage = safeStorage();
    if (!storage || !userId) return false;
    /* 记下草稿基于的服务端版本：哪些节点在基线里、用户改过的节点原来什么样。
     * 下次打开时据此三方合并，服务端之后推进的内容（生成结果、别处新增节点）不会被旧快照盖掉。 */
    let baseInfo: CanvasDraftBase = {};
    if (base) {
        const baseById = new Map(base.nodes.map((node) => [node.id, node]));
        const baseNodes = project.nodes.map((node) => baseById.get(node.id)).filter((node, index): node is CanvasProject["nodes"][number] => Boolean(node) && !canvasValuesEqual(node, project.nodes[index]));
        baseInfo = { baseNodeIds: base.nodes.map((node) => node.id), baseNodes };
    }
    const draft: CanvasProjectDraft = {
        ...baseInfo,
        version: 1,
        projectId: project.id,
        userId,
        savedAt: Date.now(),
        baseUpdatedAt,
        project: { title: project.title, nodes: project.nodes, connections: project.connections, chatSessions: project.chatSessions, activeChatId: project.activeChatId, backgroundMode: project.backgroundMode, showImageInfo: project.showImageInfo },
    };
    try {
        storage.setItem(draftStorageKey(userId, project.id), JSON.stringify(draft));
        return true;
    } catch (error) {
        console.warn("[canvas] 本地草稿写入失败（可能超出存储配额）", error);
        return false;
    }
}

export function readCanvasProjectDraft(userId: string, projectId: string): CanvasProjectDraft | null {
    const storage = safeStorage();
    if (!storage || !userId) return null;
    try {
        const raw = storage.getItem(draftStorageKey(userId, projectId));
        if (!raw) return null;
        const draft = JSON.parse(raw) as CanvasProjectDraft;
        if (draft?.version !== 1 || draft.projectId !== projectId || draft.userId !== userId || !draft.project || !Array.isArray(draft.project.nodes)) return null;
        return draft;
    } catch {
        return null;
    }
}

export function clearCanvasProjectDraft(userId: string, projectId: string) {
    try {
        safeStorage()?.removeItem(draftStorageKey(userId, projectId));
    } catch {
        /* ignore */
    }
}

/** 草稿相对服务端版本是否还有没保存的内容（keepalive 其实已成功时，这里会是 false） */
export function canvasDraftHasChanges(draft: CanvasProjectDraft, server: CanvasProject) {
    /* 比较前先把草稿变基到服务端：服务端推进的生成状态/结果不算用户改动；比较本身是键序无关的深比较 */
    const rebased = { ...server, ...draft.project, nodes: rebaseDraftNodesOnServer(draft.project.nodes, server.nodes, draft) };
    const mutation = createCanvasProjectMutation(server, rebased, "draft-check");
    return hasCanvasProjectMutationChanges(mutation);
}

/** 恢复草稿会覆盖的、在草稿之后服务端也改过的节点数；老草稿没有基线信息时返回 null */
export function canvasDraftConflictCount(draft: CanvasProjectDraft, server: CanvasProject) {
    if (draft.baseUpdatedAt === server.updatedAt) return 0;
    return draftConflictingNodeIds(draft.project.nodes, server.nodes, draft)?.length ?? null;
}

/**
 * 恢复草稿弹窗的正文。只有真的会覆盖草稿之后的改动时才提「覆盖」；
 * 单标签页里 updatedAt 被本页自己的关页保存或生成结果推进，不能说成「在别处也有更新」。
 */
export function canvasDraftRestorePromptText(savedAt: string, conflictCount: number | null) {
    const lead = `${savedAt} 的一些改动没能保存到服务器，已在本机保留了一份。`;
    if (conflictCount === null) return `${lead}之后画布内容也有更新（可能来自生成结果或其他标签页），恢复会用本地改动覆盖对应的内容。要恢复吗？`;
    if (conflictCount > 0) return `${lead}其中 ${conflictCount} 个节点在那之后又被改过（可能来自其他标签页或设备），恢复会用本地版本覆盖这些节点。要恢复吗？`;
    return `${lead}要恢复这些改动吗？`;
}

/* ---------- 视口只存本地（按画布 id），不再写服务端，避免多标签页互相 409 ---------- */

export function readCanvasViewport(projectId: string): CanvasProject["viewport"] | null {
    const storage = safeStorage();
    if (!storage) return null;
    try {
        const raw = storage.getItem(`${VIEWPORT_STORAGE_PREFIX}${projectId}`);
        if (!raw) return null;
        const value = JSON.parse(raw) as Partial<CanvasProject["viewport"]>;
        if (![value?.x, value?.y, value?.k].every((item) => typeof item === "number" && Number.isFinite(item)) || (value.k as number) <= 0) return null;
        return { x: value.x as number, y: value.y as number, k: value.k as number };
    } catch {
        return null;
    }
}

export function writeCanvasViewport(projectId: string, viewport: CanvasProject["viewport"]) {
    try {
        safeStorage()?.setItem(`${VIEWPORT_STORAGE_PREFIX}${projectId}`, JSON.stringify({ x: viewport.x, y: viewport.y, k: viewport.k }));
    } catch {
        /* ignore */
    }
}

function upsertSummary(summaries: CanvasProjectSummary[], project: CanvasProject) {
    const summary = summarizeCanvasProjectRecord(project);
    return [summary, ...summaries.filter((item) => item.id !== project.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

async function loadSummaryPage(page: number, pageSize: number, keyword = "") {
    // 空关键词不往 query 里塞，保证没搜索时的请求形状和以前一致
    const query = keyword ? { page, pageSize, keyword } : { page, pageSize };
    const result = await listCanvasProjectSummaries(query);
    const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize));
    return result.page > lastPage ? listCanvasProjectSummaries({ ...query, page: lastPage, pageSize: result.pageSize }) : result;
}
