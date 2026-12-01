import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CanvasProject } from "@/lib/canvas-project-contract";

const mocks = vi.hoisted(() => ({
    listCanvasProjectSummaries: vi.fn(),
    getCanvasProject: vi.fn(),
    createCanvasProject: vi.fn(),
    saveCanvasProjectMutation: vi.fn(),
    deleteCanvasProjects: vi.fn(),
}));

vi.mock("@/services/api/canvas-projects", () => ({
    CanvasProjectRequestError: class extends Error {
        constructor(
            message: string,
            readonly status: number,
        ) {
            super(message);
        }
    },
    listCanvasProjectSummaries: mocks.listCanvasProjectSummaries,
    getCanvasProject: mocks.getCanvasProject,
    createCanvasProject: mocks.createCanvasProject,
    saveCanvasProjectMutation: mocks.saveCanvasProjectMutation,
    deleteCanvasProjects: mocks.deleteCanvasProjects,
}));

import {
    KEEPALIVE_BODY_LIMIT,
    canvasDraftHasChanges,
    readCanvasProjectDraft,
    readCanvasViewport,
    saveAutoRetryDelay,
    useCanvasStore,
    writeCanvasProjectDraft,
    writeCanvasViewport,
} from "./use-canvas-store";
import { CanvasProjectRequestError } from "@/services/api/canvas-projects";
import { useUserStore } from "@/stores/use-user-store";

const ACK_TIME = "2026-11-30T12:00:00.000Z";

class MemoryStorage {
    private data = new Map<string, string>();
    getItem(key: string) {
        return this.data.has(key) ? (this.data.get(key) as string) : null;
    }
    setItem(key: string, value: string) {
        this.data.set(key, String(value));
    }
    removeItem(key: string) {
        this.data.delete(key);
    }
    clear() {
        this.data.clear();
    }
    key(index: number) {
        return Array.from(this.data.keys())[index] ?? null;
    }
    get length() {
        return this.data.size;
    }
}

let storage: MemoryStorage;
let online = true;

function project(id: string, overrides: Partial<CanvasProject> = {}): CanvasProject {
    return {
        id,
        creativeConversationId: `conversation-${id}`,
        title: "保存测试",
        createdAt: "2026-11-30T10:00:00.000Z",
        updatedAt: "2026-11-30T10:00:00.000Z",
        nodes: [],
        connections: [],
        chatSessions: [],
        activeChatId: null,
        backgroundMode: "lines",
        showImageInfo: false,
        viewport: { x: 0, y: 0, k: 1 },
        ...overrides,
    } as CanvasProject;
}

function node(id: string, extra: Record<string, unknown> = {}) {
    return { id, type: "text", title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { ...extra } } as unknown as CanvasProject["nodes"][number];
}

function login() {
    useUserStore.getState().setUser({ id: "user-a", username: "user-a", role: "user", status: "active", name: "User A" } as never);
}

describe("canvas save reliability", () => {
    beforeEach(() => {
        storage = new MemoryStorage();
        online = true;
        vi.stubGlobal("window", { localStorage: storage });
        vi.stubGlobal("navigator", {
            get onLine() {
                return online;
            },
        });
        vi.clearAllMocks();
        useUserStore.getState().setUser(null);
        useCanvasStore.getState().reset();
        login();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("backs off exponentially and caps automatic retries at 60s", () => {
        expect([0, 1, 2, 3, 4, 5].map(saveAutoRetryDelay)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    });

    it("surfaces a failure, keeps a local draft, then retries automatically and clears the draft", async () => {
        vi.useFakeTimers();
        const base = project("canvas-auto-retry");
        mocks.getCanvasProject.mockResolvedValue(base);
        mocks.saveCanvasProjectMutation.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ projectId: base.id, updatedAt: ACK_TIME, mutationId: "ok" });
        await useCanvasStore.getState().loadProject(base.id);

        useCanvasStore.getState().updateProject(base.id, { showImageInfo: true });
        await vi.advanceTimersByTimeAsync(250 + 1_000 + 2_500 + 5_000);

        const failed = useCanvasStore.getState().saveStateByProject[base.id];
        expect(failed).toMatchObject({ status: "error", message: "网络异常，画布保存失败" });
        expect(failed.nextRetryAt).toBeGreaterThan(Date.now());
        expect(readCanvasProjectDraft("user-a", base.id)?.project.showImageInfo).toBe(true);
        expect(useCanvasStore.getState().hasPendingProjectSave(base.id)).toBe(true);

        await vi.advanceTimersByTimeAsync(5_000 + 250);
        expect(mocks.saveCanvasProjectMutation).toHaveBeenCalledTimes(5);
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "saved" });
        expect(readCanvasProjectDraft("user-a", base.id)).toBeNull();
        expect(useCanvasStore.getState().hasPendingProjectSave(base.id)).toBe(false);
    });

    it("保存中文案阶段：首次保存（含静默重试）无 phase，失败后的手动/自动重试标 retry", async () => {
        vi.useFakeTimers();
        const base = project("canvas-save-phase");
        mocks.getCanvasProject.mockResolvedValue(base);
        mocks.saveCanvasProjectMutation.mockRejectedValue(new TypeError("Failed to fetch"));
        await useCanvasStore.getState().loadProject(base.id);

        useCanvasStore.getState().updateProject(base.id, { showImageInfo: true });
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "saving" });
        await vi.advanceTimersByTimeAsync(250);
        /* 首次保存的第一次失败 → 静默重试：有说明文案，但没有 retry 阶段，顶栏仍是「保存中…」 */
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "saving", message: "网络波动，正在重新保存" });
        await vi.advanceTimersByTimeAsync(1_000 + 2_500 + 5_000);
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toMatchObject({ status: "error" });

        useCanvasStore.getState().retryProjectSave(base.id);
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "saving", phase: "retry" });
        await vi.advanceTimersByTimeAsync(250);
        /* 重试过程中的静默重试保留 retry 阶段 */
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "saving", message: "网络波动，正在重新保存", phase: "retry" });
    });

    it("does not spin retries while offline and saves on a manual/online retry", async () => {
        vi.useFakeTimers();
        const base = project("canvas-offline");
        mocks.getCanvasProject.mockResolvedValue(base);
        mocks.saveCanvasProjectMutation.mockRejectedValue(new TypeError("Failed to fetch"));
        await useCanvasStore.getState().loadProject(base.id);

        online = false;
        useCanvasStore.getState().updateProject(base.id, { backgroundMode: "dots" });
        await vi.advanceTimersByTimeAsync(250 + 1_000 + 2_500 + 5_000);
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "error", message: "网络已断开，恢复连接后会自动保存", offline: true });

        await vi.advanceTimersByTimeAsync(120_000);
        expect(mocks.saveCanvasProjectMutation).toHaveBeenCalledTimes(4);

        online = true;
        mocks.saveCanvasProjectMutation.mockReset().mockResolvedValue({ projectId: base.id, updatedAt: ACK_TIME, mutationId: "ok" });
        useCanvasStore.getState().retryProjectSave(base.id);
        await vi.advanceTimersByTimeAsync(250);
        expect(mocks.saveCanvasProjectMutation).toHaveBeenCalledWith(base.id, expect.objectContaining({ backgroundMode: "dots", baseUpdatedAt: base.updatedAt }));
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "saved" });
    });

    it("holds edits during a conflict and reloads the latest server version on request", async () => {
        vi.useFakeTimers();
        const base = project("canvas-conflict-reload");
        const latest = project(base.id, { title: "别处改过", updatedAt: "2026-11-30T11:00:00.000Z", nodes: [node("remote")] });
        mocks.getCanvasProject.mockResolvedValueOnce(base).mockResolvedValueOnce(latest);
        mocks.saveCanvasProjectMutation.mockRejectedValue(new CanvasProjectRequestError("画布项目已在其他页面更新，请刷新后重试", 409));
        await useCanvasStore.getState().loadProject(base.id);

        useCanvasStore.getState().updateProject(base.id, { showImageInfo: true });
        await vi.advanceTimersByTimeAsync(250);
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toMatchObject({ status: "conflict" });

        useCanvasStore.getState().updateProject(base.id, { backgroundMode: "blank" });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(mocks.saveCanvasProjectMutation).toHaveBeenCalledTimes(1);
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toMatchObject({ status: "conflict" });

        await useCanvasStore.getState().reloadProjectFromServer(base.id);
        expect(useCanvasStore.getState().projects.find((item) => item.id === base.id)).toEqual(latest);
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "saved" });
        expect(useCanvasStore.getState().projectRevisionById[base.id]).toBe(1);
        expect(readCanvasProjectDraft("user-a", base.id)).toBeNull();
    });

    it("overwrites the server with the local version against the latest base and a fresh mutation id", async () => {
        vi.useFakeTimers();
        const base = project("canvas-conflict-overwrite", { nodes: [node("shared")] });
        const latest = project(base.id, { updatedAt: "2026-11-30T11:00:00.000Z", nodes: [node("shared"), node("remote")], viewport: { x: 5, y: 5, k: 2 } });
        mocks.getCanvasProject.mockResolvedValueOnce(base).mockResolvedValueOnce(latest);
        mocks.saveCanvasProjectMutation.mockRejectedValueOnce(new CanvasProjectRequestError("conflict", 409)).mockResolvedValueOnce({ projectId: base.id, updatedAt: ACK_TIME, mutationId: "overwrite" });
        await useCanvasStore.getState().loadProject(base.id);

        useCanvasStore.getState().updateProject(base.id, { nodes: [node("shared", { prompt: "本地改动" }), node("local")] });
        await vi.advanceTimersByTimeAsync(250);
        const conflictedMutation = mocks.saveCanvasProjectMutation.mock.calls[0][1];

        await useCanvasStore.getState().overwriteProjectWithLocal(base.id);
        const overwrite = mocks.saveCanvasProjectMutation.mock.calls[1][1];
        expect(overwrite.baseUpdatedAt).toBe(latest.updatedAt);
        expect(overwrite.mutationId).not.toBe(conflictedMutation.mutationId);
        expect(overwrite.nodeDeletes).toEqual(["remote"]);
        expect(overwrite.nodeUpserts.map((item: { id: string }) => item.id).sort()).toEqual(["local", "shared"]);
        expect(overwrite.viewport).toBeUndefined();
        expect(useCanvasStore.getState().saveStateByProject[base.id]).toEqual({ status: "saved" });
    });

    it("falls back from keepalive to a plain request when the body exceeds the 64KB budget, keeping a draft", async () => {
        const base = project("canvas-keepalive-big");
        mocks.getCanvasProject.mockResolvedValue(base);
        mocks.saveCanvasProjectMutation.mockImplementation(() => new Promise(() => undefined));
        await useCanvasStore.getState().loadProject(base.id);

        const bigPrompt = "长".repeat(KEEPALIVE_BODY_LIMIT);
        useCanvasStore.getState().updateProject(base.id, { nodes: [node("big", { prompt: bigPrompt })] });
        void useCanvasStore.getState().flushProjectSave(base.id, true);
        await vi.waitFor(() => expect(mocks.saveCanvasProjectMutation).toHaveBeenCalledTimes(1));

        expect(mocks.saveCanvasProjectMutation.mock.calls[0][2]).toBeUndefined();
        expect(readCanvasProjectDraft("user-a", base.id)?.project.nodes[0].id).toBe("big");
    });

    it("keeps small leaving saves on keepalive", async () => {
        const base = project("canvas-keepalive-small");
        mocks.getCanvasProject.mockResolvedValue(base);
        mocks.saveCanvasProjectMutation.mockResolvedValue({ projectId: base.id, updatedAt: ACK_TIME, mutationId: "k" });
        await useCanvasStore.getState().loadProject(base.id);

        useCanvasStore.getState().updateProject(base.id, { showImageInfo: true });
        await useCanvasStore.getState().flushProjectSave(base.id, true);
        expect(mocks.saveCanvasProjectMutation).toHaveBeenCalledWith(base.id, expect.objectContaining({ showImageInfo: true }), { keepalive: true });
        expect(readCanvasProjectDraft("user-a", base.id)).toBeNull();
    });

    it("restores a draft on top of the server version and saves it", async () => {
        vi.useFakeTimers();
        const base = project("canvas-draft-restore");
        mocks.getCanvasProject.mockResolvedValue(base);
        mocks.saveCanvasProjectMutation.mockResolvedValue({ projectId: base.id, updatedAt: ACK_TIME, mutationId: "r" });
        await useCanvasStore.getState().loadProject(base.id);

        writeCanvasProjectDraft("user-a", { ...base, nodes: [node("from-draft")] }, base.updatedAt);
        const draft = readCanvasProjectDraft("user-a", base.id);
        expect(draft).not.toBeNull();
        expect(canvasDraftHasChanges(draft!, base)).toBe(true);
        expect(canvasDraftHasChanges(draft!, { ...base, nodes: [node("from-draft")] })).toBe(false);

        useCanvasStore.getState().restoreProjectDraft(base.id, draft!);
        expect(readCanvasProjectDraft("user-a", base.id)).toBeNull();
        expect(useCanvasStore.getState().projectRevisionById[base.id]).toBe(1);
        await vi.advanceTimersByTimeAsync(250);
        expect(mocks.saveCanvasProjectMutation).toHaveBeenCalledWith(base.id, expect.objectContaining({ nodeUpserts: [expect.objectContaining({ id: "from-draft" })] }));
    });

    it("saves the local content as a new copy", async () => {
        const base = project("canvas-copy", { nodes: [node("n1")] });
        mocks.getCanvasProject.mockResolvedValue(base);
        mocks.createCanvasProject.mockResolvedValue(project("canvas-copy-2", { title: "保存测试（副本）", nodes: [node("n1")] }));
        await useCanvasStore.getState().loadProject(base.id);

        const id = await useCanvasStore.getState().saveProjectAsCopy(base.id);
        expect(id).toBe("canvas-copy-2");
        const input = mocks.createCanvasProject.mock.calls[0][0];
        expect(input.title).toBe("保存测试（副本）");
        expect(input.project.nodes).toEqual([node("n1")]);
        expect(input.project.id).toBeUndefined();
        expect(input.project.creativeConversationId).toBeUndefined();
    });

    it("stores the viewport locally per canvas and rejects malformed values", () => {
        expect(readCanvasViewport("canvas-v")).toBeNull();
        writeCanvasViewport("canvas-v", { x: -120, y: 48, k: 0.5 });
        expect(readCanvasViewport("canvas-v")).toEqual({ x: -120, y: 48, k: 0.5 });
        expect(readCanvasViewport("canvas-other")).toBeNull();
        storage.setItem("rainmind:canvas-viewport:canvas-bad", JSON.stringify({ x: 1, y: "2", k: 1 }));
        expect(readCanvasViewport("canvas-bad")).toBeNull();
        storage.setItem("rainmind:canvas-viewport:canvas-zero", JSON.stringify({ x: 1, y: 2, k: 0 }));
        expect(readCanvasViewport("canvas-zero")).toBeNull();
    });
});
