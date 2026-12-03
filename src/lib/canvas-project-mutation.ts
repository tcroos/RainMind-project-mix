import type { CanvasProject, CanvasProjectMutation } from "./canvas-project-contract";

export function createCanvasProjectMutation(previous: CanvasProject, next: CanvasProject, mutationId: string): CanvasProjectMutation {
    const mutation: CanvasProjectMutation = { mutationId, baseUpdatedAt: previous.updatedAt };
    if (previous.title !== next.title) mutation.title = next.title;
    if (previous.creativeConversationId !== next.creativeConversationId) mutation.creativeConversationId = next.creativeConversationId;
    if (previous.activeChatId !== next.activeChatId) mutation.activeChatId = next.activeChatId;
    if (previous.backgroundMode !== next.backgroundMode) mutation.backgroundMode = next.backgroundMode;
    if (previous.showImageInfo !== next.showImageInfo) mutation.showImageInfo = next.showImageInfo;
    if (!sameValue(previous.viewport, next.viewport)) mutation.viewport = next.viewport;

    const nodeChanges = diffEntities(previous.nodes, next.nodes);
    if (nodeChanges.upserts.length) mutation.nodeUpserts = nodeChanges.upserts;
    if (nodeChanges.deletes.length) mutation.nodeDeletes = nodeChanges.deletes;

    const connectionChanges = diffEntities(previous.connections, next.connections);
    if (connectionChanges.upserts.length) mutation.connectionUpserts = connectionChanges.upserts;
    if (connectionChanges.deletes.length) mutation.connectionDeletes = connectionChanges.deletes;

    const sessionChanges = diffEntities(previous.chatSessions, next.chatSessions);
    if (sessionChanges.upserts.length) mutation.chatSessionUpserts = sessionChanges.upserts;
    if (sessionChanges.deletes.length) mutation.chatSessionDeletes = sessionChanges.deletes;
    return mutation;
}

export function applyCanvasProjectMutation(previous: CanvasProject, mutation: CanvasProjectMutation, updatedAt = previous.updatedAt): CanvasProject {
    return {
        ...previous,
        ...(mutation.title === undefined ? {} : { title: mutation.title }),
        ...(mutation.creativeConversationId === undefined ? {} : { creativeConversationId: mutation.creativeConversationId }),
        ...(mutation.activeChatId === undefined ? {} : { activeChatId: mutation.activeChatId }),
        ...(mutation.backgroundMode === undefined ? {} : { backgroundMode: mutation.backgroundMode }),
        ...(mutation.showImageInfo === undefined ? {} : { showImageInfo: mutation.showImageInfo }),
        ...(mutation.viewport === undefined ? {} : { viewport: mutation.viewport }),
        nodes: applyEntityChanges(previous.nodes, mutation.nodeUpserts, mutation.nodeDeletes),
        connections: applyEntityChanges(previous.connections, mutation.connectionUpserts, mutation.connectionDeletes),
        chatSessions: applyEntityChanges(previous.chatSessions, mutation.chatSessionUpserts, mutation.chatSessionDeletes),
        updatedAt,
    };
}

export function hasCanvasProjectMutationChanges(mutation: CanvasProjectMutation) {
    return Object.keys(mutation).some((key) => key !== "mutationId" && key !== "baseUpdatedAt");
}

function diffEntities<T extends { id: string }>(previous: T[], next: T[]) {
    const previousById = new Map(previous.map((item) => [item.id, item]));
    const nextById = new Map(next.map((item) => [item.id, item]));
    const upserts = next.filter((item) => !sameValue(previousById.get(item.id), item));
    const deletes = previous.filter((item) => !nextById.has(item.id)).map((item) => item.id);
    return { upserts, deletes };
}

function applyEntityChanges<T extends { id: string }>(previous: T[], upserts: T[] | undefined, deletes: string[] | undefined) {
    const deleted = new Set(deletes || []);
    const replacements = new Map((upserts || []).map((item) => [item.id, item]));
    const existingIds = new Set(previous.map((item) => item.id));
    const result = previous.filter((item) => !deleted.has(item.id)).map((item) => replacements.get(item.id) || item);
    result.push(...(upserts || []).filter((item) => !deleted.has(item.id) && !existingIds.has(item.id)));
    return result;
}

// Canvas entities are updated immutably (spread + replace), so an entity's serialized
// form can be cached by object identity. This keeps a save proportional to the number
// of changed entities instead of re-serializing every node in a large canvas.
//
// The serialization is canonical (object keys sorted): projects read back from the
// server come out of Postgres jsonb, which reorders object keys, while objects built in
// the browser keep insertion order. Plain JSON.stringify made identical content compare
// as different (false "unsaved changes" prompts after reload, and needless node upserts).
const serializedCache = new WeakMap<object, string>();

function serializeCached(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
    const cached = serializedCache.get(value);
    if (cached !== undefined) return cached;
    const serialized = canonicalJson(value) ?? "undefined";
    serializedCache.set(value, serialized);
    return serialized;
}

/** JSON.stringify with sorted object keys; same omission rules (undefined/functions dropped from objects, null in arrays). */
export function canonicalJson(value: unknown): string | undefined {
    if (value === null) return "null";
    if (value !== null && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
        return canonicalJson((value as { toJSON: () => unknown }).toJSON());
    }
    switch (typeof value) {
        case "string":
        case "number":
        case "boolean":
            return JSON.stringify(value);
        case "object":
            break;
        default:
            return undefined;
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => (item !== null && typeof item === "object" ? serializeCached(item) : (canonicalJson(item) ?? "null"))).join(",")}]`;
    }
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort()) {
        const item = record[key];
        const serialized = item !== null && typeof item === "object" ? serializeCached(item) : canonicalJson(item);
        if (serialized === undefined) continue;
        parts.push(`${JSON.stringify(key)}:${serialized}`);
    }
    return `{${parts.join(",")}}`;
}

/** 键序无关的深比较（undefined 字段视同缺失），与保存 diff 用的是同一套规则 */
export function canvasValuesEqual(left: unknown, right: unknown) {
    return sameValue(left, right);
}

function sameValue(left: unknown, right: unknown) {
    if (Object.is(left, right)) return true;
    return serializeCached(left) === serializeCached(right);
}
