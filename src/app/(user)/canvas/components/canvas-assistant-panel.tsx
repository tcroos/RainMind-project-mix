"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, Bot, Files, History, ImagePlus, Layers3, LayoutPanelTop, PanelRightClose, PanelRightOpen, Pause, X, PenLine, Play, Plus, MessageCirclePlus, Sparkles, Square, WandSparkles } from "lucide-react";
import { App, Button, Modal, Tooltip } from "antd";
import { motion } from "motion/react";

import { canvasZ } from "@/lib/canvas-layers";
import { canvasThemes } from "@/lib/canvas-theme";
import { nanoid } from "nanoid";
import { answerCreativeAgentRunQuestion, steerCreativeAgentRun } from "@/services/api/creative";
import { requoteCreativeAgentRunVideo } from "@/services/api/creative";
import { confirmCreativeAgentRun, controlCreativeAgentRun, createCreativeAgentRun, getCreativeAgentRun, listCreativeAgentRuns, reportCreativeAgentCanvasApplied, reportCreativeAgentLiveCanvas, retryCreativeAgentTask } from "@/services/api/creative";
import { updateCreativeConversation } from "@/services/api/creative";
import { deleteCanvasAssistantConversations } from "@/services/api/canvas-projects";
import { refreshUserPointsIfSystem } from "@/services/api/points";
import { useThemeStore } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { CREATIVE_RUN_MODEL_LIMIT, type CreativeGenerationPreferences } from "@/lib/creative-runtime-contract";
import { CreativeAgentControls, CreativeAgentSkillCard, type CreativeAgentModelOption } from "@/components/agent/creative-agent-controls";
import { useCreativeAgentOptions } from "@/hooks/use-creative-agent-options";
import { canvasAgentConfirmationStageText, watchCanvasAgentRun } from "./canvas-agent-run-client";
import { CanvasAgentBudgetConfirmCard, CanvasAgentBudgetControl, CanvasAgentRunFooter } from "./canvas-agent-run-extras";
import { readCanvasAgentDefaultBudget, resolveCanvasAgentRunBudget, writeCanvasAgentDefaultBudget } from "./canvas-agent-budget";
import { CanvasAgentUndoEmptyError, hasLocalCanvasAgentChanges, undoCanvasAgentRunInBrowser } from "../utils/canvas-agent-run-undo-client";
import { createCanvasLiveReporter, planningCanvasRunIds } from "./canvas-agent-live-canvas";
import { withCanvasAgentRunWatch } from "./canvas-agent-run-watch-guard";
import type { CanvasAgentRunStage } from "./canvas-agent-progress";
import { friendlyAgentError } from "@/components/agent/agent-message-format";
import { canvasAgentTimelineScrollSignature, canSteerCanvasAgentProcess, compactCanvasAgentProcess, pendingCanvasAgentQuestion, type CanvasAgentProcessQuestion, type CanvasAgentQuestionAnswer } from "./canvas-agent-process";
import { estimateCreativeVideoCost } from "@/lib/creative-video-estimate";
import type { CreativeModelCapabilityOption } from "@/lib/creative-model-capabilities";
import { CanvasAgentQuestionCard } from "./canvas-agent-question-card";
import { AgentChatComposer, AgentChatMessage, canvasAgentComposerPlaceholder, dropRepeatedStageDividers } from "./canvas-agent-chat-ui";
import { useCanvasAgentAttachments } from "./use-canvas-agent-attachments";
import { useCanvasAgentMessageScroll } from "./use-canvas-agent-message-scroll";
import { CANVAS_AGENT_PANEL_MOTION_MS } from "./canvas-agent-panel-motion";
import { readCanvasAgentPanelPreference, recentCanvasAgentToggleIntent, resolveCanvasAgentPanelMount, shouldRememberCanvasAgentClose, writeCanvasAgentPanelPreference } from "./canvas-agent-panel-preference";
import { reconcileCreativeGenerationPreferences } from "@/lib/creative-model-capabilities";
import { clearCanvasAssistantRun, patchCanvasAssistantRun, restoreCanvasAssistantRunSession, setCanvasAssistantRun, type CanvasAssistantRunState, type CanvasAssistantRunStates } from "./canvas-assistant-run-state";
import { estimateCanvasPlanTaskPoints } from "./canvas-agent-plan-points";
import { canvasAgentResultCard, canvasAgentResultMedia } from "./canvas-agent-result-media";
import { canvasAgentRevealIds } from "../utils/canvas-agent-viewport";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { CanvasNodeType, isCanvasImageNodeType, type CanvasAssistantMessage, type CanvasAssistantReference, type CanvasAssistantSession, type CanvasConnection, type CanvasNodeData } from "../types";
import type { CanvasAgentOp, CanvasAgentSnapshot } from "../utils/canvas-agent-ops";
import { canvasAgentReferenceAliases, collectCanvasAgentMentionAssets, remapCanvasAgentReferences } from "./canvas-agent-mention";
import { CanvasAgentGenerationSettings } from "./canvas-agent-generation-settings";
import { CanvasAgentAutoExecute } from "./canvas-agent-auto-execute";
import { canvasAgentRunRiskPolicy } from "./canvas-agent-risk-policy";
import { CanvasAgentVideoConfirmCard, type CanvasAgentVideoRequote } from "./canvas-agent-video-confirm-card";
import { CreativeRunDeleteConfirmation } from "@/components/agent/creative-run-delete-confirmation";

const PANEL_MOTION_SECONDS = CANVAS_AGENT_PANEL_MOTION_MS / 1000;
/**
 * 浮层面板的位置：底边落在 Dock（含呼吸球）上沿之上。Dock 是 bottom-5 + h-14，顶在 76px，
 * 呼吸球顶在约 72px，面板底边留到 92px，和球之间约 20px；顶边不进顶栏（80px）再留 12px。
 */
export const CANVAS_AGENT_FLOAT_BOTTOM = 92;
export const CANVAS_AGENT_FLOAT_TOP_SAFE = 80 + 12;
export const CANVAS_AGENT_FLOAT_MAX_HEIGHT = 680;
export const canvasAgentFloatFrameStyle = {
    bottom: CANVAS_AGENT_FLOAT_BOTTOM,
    height: `min(${CANVAS_AGENT_FLOAT_MAX_HEIGHT}px, calc(100dvh - ${CANVAS_AGENT_FLOAT_TOP_SAFE + CANVAS_AGENT_FLOAT_BOTTOM}px))`,
} as const;
const DEFAULT_PANEL_WIDTH = 420;
const MIN_PANEL_WIDTH = 360;
const MAX_PANEL_WIDTH = 640;
type OnlineAgentTab = "chat" | "history";

type CanvasAssistantPanelProps = {
    /** 首页「Agent 画布」带过来的需求：面板挂载后自动发送一次 */
    initialPrompt?: string;
    initialSkillId?: string;
    /** 首页选的规划（对话）模型：首轮请求沿用，之后沿用面板里选中的规划模型。 */
    initialPlannerModelId?: string;
    onInitialPromptSent?: () => void;
    nodes: CanvasNodeData[];
    selectedNodeIds: Set<string>;
    snapshot: CanvasAgentSnapshot;
    sessions: CanvasAssistantSession[];
    activeSessionId: string | null;
    onSelectNodeIds: (ids: Set<string>) => void;
    onSessionsChange: (sessions: CanvasAssistantSession[], activeSessionId: string | null) => void;
    /** options.runId：这批 ops 属于哪个 run（记进该 run 的改动日志，「撤销本次」用） */
    onApplyOps: (ops?: CanvasAgentOp[], options?: { runId?: string }) => CanvasAgentSnapshot;
    /** 「撤销本次」：换上回退后的节点与连线 */
    onRestoreCanvas?: (nodes: CanvasNodeData[], connections: CanvasConnection[]) => void;
    /** options.avoid：Agent 面板的窗口坐标，定位时让开它；reveal：只在看不见时平移且不改选中 */
    onLocateNode: (nodeId: string, options?: { avoid?: { left: number; top: number; right: number; bottom: number } | null; includeIds?: string[]; reveal?: boolean }) => void;
    onPasteImage: (file: File) => Promise<string>;
    closing: boolean;
    onCollapse: () => void;
    /** dock：挤在画布右侧；float：浮在画布右下角（工具栏球点开后的形态） */
    presentation?: "dock" | "float";
    docked?: boolean;
    onDock?: () => void;
};

import { AssistantHistory, AssistantReferenceChip, assistantMessageToChatMessage, buildAssistantReferences, compactSnapshot, canvasRunSelectedNodeIds, createSession, removeCanvasAssistantSessions } from "./canvas-assistant-elements";

export function CanvasAssistantPanel({
    initialPrompt,
    initialSkillId,
    initialPlannerModelId,
    onInitialPromptSent,
    nodes,
    selectedNodeIds,
    snapshot,
    sessions,
    activeSessionId,
    onSelectNodeIds,
    onSessionsChange,
    onApplyOps,
    onRestoreCanvas,
    onLocateNode,
    onPasteImage,
    closing,
    onCollapse,
    presentation = "dock",
    docked = false,
    onDock,
}: CanvasAssistantPanelProps) {
    const floating = presentation === "float";
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const user = useUserStore((state) => state.user);
    const { skills, skillsLoading, models } = useCreativeAgentOptions("canvas");
    /* 记住上次开/关：挂载时判断这次是种子带入、用户点开还是自动展开；自动展开且上次关着就立刻收起（不闪一下） */
    const [mountDecision] = useState(() => resolveCanvasAgentPanelMount({ hasInitialPrompt: Boolean(initialPrompt?.trim()), preference: readCanvasAgentPanelPreference(user?.id), recentIntent: recentCanvasAgentToggleIntent() }));
    const suppressed = !mountDecision.keepOpen;
    const explicitCloseRef = useRef(false);
    const userIdRef = useRef(user?.id);
    userIdRef.current = user?.id;
    useEffect(() => {
        if (mountDecision.remember) writeCanvasAgentPanelPreference(mountDecision.remember, userIdRef.current);
        if (suppressed) onCollapse();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时执行一次
    }, []);
    const wasClosingRef = useRef(closing);
    useEffect(() => {
        if (closing && !wasClosingRef.current && shouldRememberCanvasAgentClose({ explicit: explicitCloseRef.current, recentIntent: recentCanvasAgentToggleIntent(), suppressed })) {
            writeCanvasAgentPanelPreference("closed", userIdRef.current);
        }
        wasClosingRef.current = closing;
    }, [closing, suppressed]);
    const [width, setWidth] = useState(DEFAULT_PANEL_WIDTH);
    const [view, setView] = useState<OnlineAgentTab>("chat");
    const [prompt, setPrompt] = useState("");
    const [selectedSkillId, setSelectedSkillId] = useState<string>();
    const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
    const [smartPlanning, setSmartPlanning] = useState(true);
    /* 规划（对话）模型：undefined = 后台默认文本模型。首轮可由首页带入。 */
    const [plannerModelId, setPlannerModelId] = useState<string | undefined>(undefined);
    /* 本次预算：默认值记在本机（按用户），对话里单独设的记在对话上 */
    const [defaultBudget, setDefaultBudget] = useState<number | undefined>(() => readCanvasAgentDefaultBudget(user?.id));
    useEffect(() => setDefaultBudget(readCanvasAgentDefaultBudget(user?.id)), [user?.id]);
    /* 还没有对话时设的预算：发出第一句、对话建立后写到对话上 */
    const [draftBudget, setDraftBudget] = useState<number | null | undefined>(undefined);
    /* 「撤销本次」进行中 / 失败提示（按 run） */
    const [undoState, setUndoState] = useState<Record<string, { undoing?: boolean; error?: string }>>({});
    const [generationPreferences, setGenerationPreferences] = useState<CreativeGenerationPreferences>({});
    /** 还没有对话时设置的「自动执行」（第一条消息创建对话时带上）。 */
    const [draftRiskPolicy, setDraftRiskPolicy] = useState<CanvasAssistantSession["riskPolicy"]>();
    const [runStatesBySession, setRunStatesBySession] = useState<CanvasAssistantRunStates>({});
    const runStatesRef = useRef(runStatesBySession);
    runStatesRef.current = runStatesBySession;
    const [deleteChatIds, setDeleteChatIds] = useState<string[]>([]);
    const [deletingChats, setDeletingChats] = useState(false);
    const [resizing, setResizing] = useState(false);
    const [removedReferenceIds, setRemovedReferenceIds] = useState<Set<string>>(new Set());
    const [localSessions, setLocalSessions] = useState<CanvasAssistantSession[]>(sessions);
    const [localActiveSessionId, setLocalActiveSessionId] = useState<string | null>(activeSessionId);
    const snapshotRef = useRef(snapshot);
    const localSessionsRef = useRef(localSessions);
    const localActiveSessionIdRef = useRef(localActiveSessionId);
    const restoredProjectRef = useRef("");
    const restoredRunIdsRef = useRef(new Set<string>());
    const watchingRunIdsRef = useRef(new Set<string>());
    const runWatchControllersRef = useRef(new Map<string, AbortController>());
    const previousMediaReferenceIdsRef = useRef<string[]>([]);

    const commitSessionState = useCallback(
        (nextSessions: CanvasAssistantSession[], nextActiveSessionId: string | null) => {
            localSessionsRef.current = nextSessions;
            localActiveSessionIdRef.current = nextActiveSessionId;
            setLocalSessions(nextSessions);
            setLocalActiveSessionId(nextActiveSessionId);
            onSessionsChange(nextSessions, nextActiveSessionId);
        },
        [onSessionsChange],
    );

    useEffect(() => {
        localSessionsRef.current = sessions;
        localActiveSessionIdRef.current = activeSessionId;
        setLocalSessions(sessions);
        setLocalActiveSessionId(activeSessionId);
    }, [activeSessionId, sessions]);

    useEffect(() => {
        snapshotRef.current = snapshot;
    }, [snapshot]);

    /* 中途读画布：规划阶段画布有改动（哪怕还没自动保存）就同步给规划中的 run，规划只读工具读到的是最新内容 */
    const liveCanvasReporterRef = useRef<ReturnType<typeof createCanvasLiveReporter> | null>(null);
    if (!liveCanvasReporterRef.current) liveCanvasReporterRef.current = createCanvasLiveReporter({ post: reportCreativeAgentLiveCanvas });
    useEffect(() => {
        liveCanvasReporterRef.current?.update(planningCanvasRunIds(runStatesBySession), () => compactSnapshot(snapshotRef.current));
    }, [runStatesBySession, snapshot]);
    useEffect(() => () => liveCanvasReporterRef.current?.dispose(), []);

    const activeSession = useMemo(() => localSessions.find((session) => session.id === localActiveSessionId) || localSessions[0] || null, [localActiveSessionId, localSessions]);
    const activeRunState = activeSession ? runStatesBySession[activeSession.id] : undefined;
    const isRunning = Boolean(activeRunState);
    const effectiveConfig = useEffectiveConfig();
    const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const panelRef = useRef<HTMLElement>(null);
    /** 浮层面板压在画布上的区域（窗口坐标）；收起/隐藏时为 null */
    const panelAvoidRect = () => {
        if (closing || suppressed) return null;
        const rect = panelRef.current?.getBoundingClientRect();
        return rect && rect.width > 0 && rect.height > 0 ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } : null;
    };
    /* Agent 往画布加节点时，新节点若被面板挡住或在屏幕外，平移到面板旁边的空处（只在看不见时动，不改选中） */
    const revealAgentNodes = (ops?: CanvasAgentOp[]) => {
        const ids = canvasAgentRevealIds(ops);
        if (!ids.length) return;
        onLocateNode(ids[0], { includeIds: ids, avoid: panelAvoidRect(), reveal: true });
    };
    const locateResultNode = (nodeId: string) => onLocateNode(nodeId, { avoid: panelAvoidRect() });
    const resolveResultMedia = useCallback((nodeId: string) => canvasAgentResultMedia(nodesById.get(nodeId)), [nodesById]);
    const resolveResultCard = useCallback((nodeId: string) => canvasAgentResultCard(nodesById.get(nodeId)), [nodesById]);
    const planTaskPoints = useMemo(
        () =>
            activeRunState?.run?.status === "awaiting_confirmation"
                ? estimateCanvasPlanTaskPoints(activeRunState.run.tasks || [], { apiSource: effectiveConfig.apiSource, modelPointCosts: effectiveConfig.modelPointCosts, logicalModels: effectiveConfig.logicalModels, imageTiers: effectiveConfig.imageTiers, generationPointMultipliers: effectiveConfig.generationPointMultipliers })
                : undefined,
        [activeRunState?.run, effectiveConfig.apiSource, effectiveConfig.generationPointMultipliers, effectiveConfig.imageTiers, effectiveConfig.logicalModels, effectiveConfig.modelPointCosts],
    );
    /* 分镜卡的预计积分：用第一个可用视频模型按每镜时长估价（与创作页视频估价同一套规则；实际以生成前的报价为准） */
    const estimateShotPoints = useMemo(() => {
        const videoModel = models.find((model) => model.capability === "video");
        if (!videoModel) return undefined;
        return (seconds: number) => estimateCreativeVideoCost(effectiveConfig, [videoModel as CreativeModelCapabilityOption], { video: { seconds } });
    }, [effectiveConfig, models]);
    const runPaused = Boolean(activeRunState?.paused);
    const runStage = activeRunState?.stage || ({ key: "planning", text: "正在理解你的需求" } satisfies CanvasAgentRunStage);
    const historySessions = localSessions.filter((session) => session.messages.length > 0);
    const messages = activeSession?.messages || [];
    /* 运行中插话 / 反问：以当前 run 的过程区为准；过程区还没有内容时按 run 状态判断（规划阶段 = 还没有任务） */
    const activeProcess = isRunning ? messages.find((item) => item.id === activeRunState?.assistantMessageId)?.process : undefined;
    const activeRunPlanning = Boolean(activeRunState?.run && !activeRunState.paused && (activeRunState.run.status === "planning" || activeRunState.run.status === "running") && !(activeRunState.run.tasks || []).length);
    const canSteer = isRunning && !runPausedState(activeRunState) && (activeProcess ? canSteerCanvasAgentProcess(activeProcess) : activeRunPlanning);
    const pendingQuestion: CanvasAgentProcessQuestion | undefined =
        isRunning && canSteer
            ? pendingCanvasAgentQuestion(activeProcess) || (activeRunState?.run?.pendingQuestion && !activeProcess?.question ? { ...activeRunState.run.pendingQuestion, status: "pending" } : undefined)
            : undefined;
    const [questionAction, setQuestionAction] = useState<{ id: string; kind: "answer" | "skip"; error?: string }>();
    /* 后端 onPlan/onAssistant 会各自推一次相同的确认语，本地也有一条乐观回执，
     * 结果同一条内容渲染两次。这里按「相邻 assistant 文本相同」折叠，保留后一条（带 run 状态）。 */
    const visibleMessages = useMemo(() => {
        return dropRepeatedStageDividers(messages).filter((message, index, list) => {
            const next = list[index + 1];
            if (!next) return true;
            if (message.role === "assistant" && next.role === "assistant" && message.text.trim() === next.text.trim()) return false;
            return true;
        });
    }, [messages]);
    const selectedNodeKey = useMemo(() => Array.from(selectedNodeIds).sort().join(","), [selectedNodeIds]);
    const allSelectedReferences = useMemo(() => buildAssistantReferences(nodes, selectedNodeIds), [nodes, selectedNodeIds]);
    const selectedReferences = useMemo(() => allSelectedReferences.filter((item) => !removedReferenceIds.has(item.id)), [allSelectedReferences, removedReferenceIds]);
    const mentionAssets = useMemo(() => collectCanvasAgentMentionAssets(nodes), [nodes]);
    const selectedMediaReferences = useMemo(() => selectedReferences.filter((item) => item.dataUrl && (isCanvasImageNodeType(item.type) || item.type === CanvasNodeType.Video)), [selectedReferences]);
    const selectedMediaReferenceIds = useMemo(() => selectedMediaReferences.map((item) => item.id), [selectedMediaReferences]);
    const referenceAliases = useMemo(() => canvasAgentReferenceAliases(mentionAssets, selectedMediaReferenceIds), [mentionAssets, selectedMediaReferenceIds]);
    const selectedTextReferences = selectedReferences.filter((item) => !item.dataUrl);
    const readyReferenceIds = useMemo(() => allSelectedReferences.map((item) => item.id), [allSelectedReferences]);
    const { uploads, addFiles, retryUpload, removeUpload } = useCanvasAgentAttachments(onPasteImage, readyReferenceIds);
    const composerAttachments = [
        ...selectedMediaReferences.map((item) => ({ id: item.id, name: item.title, url: item.dataUrl!, type: item.type === CanvasNodeType.Video ? ("video" as const) : ("image" as const), label: referenceAliases.get(item.id), status: "ready" as const })),
        ...uploads.filter((item) => !item.nodeId || !readyReferenceIds.includes(item.nodeId)),
    ];
    /* 时间线（流式正文、任务卡、建议）变化也要跟随到底部 */
    const messageScrollKey = messages.map((item) => `${item.id}:${item.text.length}:${canvasAgentTimelineScrollSignature(item.process)}`).join("|") + `:${isRunning}:${runStage.key}:${activeRunState?.run?.status || ""}`;
    const { scrollRef, showLatestButton, requestLatest, scrollToLatest, handleScroll } = useCanvasAgentMessageScroll(view === "chat", messageScrollKey, messages.length ? "latest" : "top");
    const selectedSkill = skills.find((skill) => skill.id === selectedSkillId);
    const selectedModels = models.filter((model) => selectedModelIds.includes(model.id));
    const iconButtonStyle = { color: theme.node.muted };
    const controlTheme = { panel: theme.toolbar.panel, border: theme.node.stroke, text: theme.node.text, muted: theme.node.muted, activeBackground: theme.toolbar.activeBg, activeText: theme.toolbar.activeText };

    useEffect(() => {
        setRemovedReferenceIds(new Set());
    }, [selectedNodeKey]);

    useEffect(() => {
        const previousIds = previousMediaReferenceIdsRef.current;
        const nextIds = selectedMediaReferenceIds;
        if (previousIds.join("|") !== nextIds.join("|")) {
            setPrompt((current) => remapCanvasAgentReferences(current, mentionAssets, previousIds, nextIds));
            previousMediaReferenceIdsRef.current = nextIds;
        }
    }, [mentionAssets, selectedMediaReferenceIds]);

    const updateSession = (sessionId: string, updater: (session: CanvasAssistantSession) => CanvasAssistantSession) => {
        const nextSessions = localSessionsRef.current.map((session) => (session.id === sessionId ? updater(session) : session));
        commitSessionState(nextSessions, localActiveSessionIdRef.current);
    };

    const appendMessage = (sessionId: string, message: CanvasAssistantMessage) => {
        updateSession(sessionId, (session) => ({
            ...session,
            title: session.messages.length ? session.title : message.text.slice(0, 18) || "新对话",
            messages: [...session.messages, message],
            updatedAt: new Date().toISOString(),
        }));
    };

    const upsertMessage = (sessionId: string, message: CanvasAssistantMessage) => {
        updateSession(sessionId, (session) => {
            const exists = session.messages.some((item) => item.id === message.id);
            return {
                ...session,
                title: session.messages.length ? session.title : message.text.slice(0, 18) || "新对话",
                messages: exists ? session.messages.map((item) => (item.id === message.id ? { ...item, ...message } : item)) : [...session.messages, message],
                updatedAt: new Date().toISOString(),
            };
        });
    };

    /* 给计划回执（assistantId 那条消息）挂决策摘要 / 复盘建议；消息还没出现时先建一条空正文的回执，后续文案 upsert 会合并保留这些字段 */
    const attachRunNotes = (sessionId: string, assistantId: string, runId: string, notes: Pick<CanvasAssistantMessage, "decisions" | "review" | "process" | "reply">) => {
        updateSession(sessionId, (session) => {
            const exists = session.messages.some((item) => item.id === assistantId);
            return {
                ...session,
                messages: exists ? session.messages.map((item) => (item.id === assistantId ? { ...item, ...notes } : item)) : [...session.messages, { id: assistantId, runId, role: "assistant", text: "", ...notes }],
                updatedAt: new Date().toISOString(),
            };
        });
    };

    const bindSessionRun = useCallback((sessionId: string, run: CanvasAssistantRunState) => {
        setRunStatesBySession((current) => setCanvasAssistantRun(current, sessionId, run));
    }, []);

    const updateSessionRun = useCallback((sessionId: string, runId: string, patch: Partial<CanvasAssistantRunState>) => {
        setRunStatesBySession((current) => patchCanvasAssistantRun(current, sessionId, runId, patch));
    }, []);

    const releaseSessionRun = useCallback((sessionId: string, identity: string) => {
        setRunStatesBySession((current) => clearCanvasAssistantRun(current, sessionId, identity));
    }, []);

    const startChatSession = () => {
        requestLatest();
        setSelectedSkillId(undefined);
        setSelectedModelIds([]);
        setSmartPlanning(true);
        if (activeSession && activeSession.messages.length === 0) {
            commitSessionState(localSessionsRef.current, activeSession.id);
            return;
        }
        const session = createSession();
        commitSessionState([session, ...localSessionsRef.current], session.id);
    };

    const removeSessions = async (ids: string[]) => {
        const runningIds = ids.filter((id) => runStatesBySession[id]);
        if (runningIds.length) message.warning("运行中的对话需先取消任务再删除");
        const removableIds = ids.filter((id) => !runStatesBySession[id]);
        if (!removableIds.length) return false;
        const currentSessions = localSessionsRef.current;
        const removableSessions = currentSessions.filter((session) => removableIds.includes(session.id));
        const conversationIds = removableSessions.filter((session) => session.conversationId).map((session) => session.conversationId!);
        let persistedState: Awaited<ReturnType<typeof deleteCanvasAssistantConversations>> | undefined;
        try {
            if (conversationIds.length) persistedState = await deleteCanvasAssistantConversations(snapshotRef.current.projectId, conversationIds);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "Agent 对话删除失败");
            return false;
        }
        const removedActiveSession = Boolean(activeSession && removableIds.includes(activeSession.id));
        let next = removeCanvasAssistantSessions(currentSessions, localActiveSessionIdRef.current, removableIds);
        const removedLocalOnlySession = removableSessions.some((session) => !session.conversationId);
        const createdLocalReplacement = next.sessions.length === 1 && !currentSessions.some((session) => session.id === next.sessions[0].id);
        if (persistedState && createdLocalReplacement && !removedLocalOnlySession && persistedState.chatSessions.length) {
            next = { sessions: persistedState.chatSessions, activeSessionId: persistedState.activeChatId || persistedState.chatSessions[0].id };
        }
        commitSessionState(next.sessions, next.activeSessionId);
        if (removedActiveSession || removableIds.length >= currentSessions.length) {
            setView("chat");
            requestLatest();
        }
        return true;
    };

    const clearSessions = () => {
        return removeSessions(localSessionsRef.current.map((session) => session.id));
    };

    const renameSession = async (id: string, title: string) => {
        const session = localSessionsRef.current.find((item) => item.id === id);
        if (!session) return;
        try {
            if (session.conversationId) await updateCreativeConversation(session.conversationId, { title });
            updateSession(id, (current) => ({ ...current, title, updatedAt: new Date().toISOString() }));
        } catch (error) {
            message.error(error instanceof Error ? error.message : "对话标题修改失败");
        }
    };

    const sendMessage = async (text: string, savedReferences?: CanvasAssistantReference[], skillIdOverride?: string, plannerModelOverride?: string) => {
        const skillId = skillIdOverride ?? selectedSkillId;
        // 还没有对话时先设的「本次预算」与打开的「自动执行」记在 draft* 上，随新对话一起保存。
        const session = activeSession || { ...createSession(), ...(draftBudget !== undefined ? { budgetPoints: draftBudget } : {}), ...(draftRiskPolicy ? { riskPolicy: draftRiskPolicy } : {}) };
        if (!activeSession) {
            commitSessionState([session], session.id);
            setDraftBudget(undefined);
        }

        const refs = savedReferences || selectedReferences;
        const submittedReferenceIds = new Set(refs.map((item) => item.id));
        const runSnapshot = compactSnapshot(snapshotRef.current);
        const userMessage: CanvasAssistantMessage = { id: nanoid(), role: "user", text, references: refs };
        const assistantId = nanoid();
        const planningStage = { key: "planning" as const, text: "正在理解你的需求" };
        requestLatest();
        appendMessage(session.id, userMessage);
        if (submittedReferenceIds.size) {
            setRemovedReferenceIds((current) => new Set([...current, ...submittedReferenceIds]));
            onSelectNodeIds(new Set(Array.from(selectedNodeIds).filter((id) => !submittedReferenceIds.has(id))));
        }
        bindSessionRun(session.id, { assistantMessageId: assistantId, paused: false, stage: planningStage });
        let createdRunId = "";
        try {
            const payload = await createCreativeAgentRun({
                clientRequestId: nanoid(),
                surface: "canvas",
                conversationId: session.conversationId,
                projectId: snapshotRef.current.projectId,
                prompt: text,
                snapshot: { ...runSnapshot, selectedNodeIds: canvasRunSelectedNodeIds(snapshotRef.current, submittedReferenceIds) },
                assetIds: [],
                skillIds: skillId ? [skillId] : [],
                modelIds: smartPlanning ? [] : selectedModelIds,
                // 面板关掉「智能规划」并选了模型 = 用户显式要求直选，保持原有绕过规划语义（没选模型时不能绕过）。
                ...(smartPlanning || !selectedModelIds.length ? {} : { bypassPlanning: true }),
                /* 首轮用首页带入的规划模型（override 优先于面板状态，避免 setState 异步导致首轮发不出去）。 */
                ...(plannerModelOverride || plannerModelId ? { plannerModelId: plannerModelOverride || plannerModelId } : {}),
                preferences: generationPreferences.mode ? generationPreferences : undefined,
                ...resolveCanvasAgentRunBudget(session.budgetPoints, defaultBudget),
                riskPolicy: canvasAgentRunRiskPolicy(session.riskPolicy),
            });
            const run = payload.run;
            createdRunId = run.id;
            liveCanvasReporterRef.current?.markSubmitted(run.id, runSnapshot);
            restoredRunIdsRef.current.add(run.id);
            updateSession(session.id, (current) => ({ ...current, conversationId: run.conversationId }));
            bindSessionRun(session.id, { runId: run.id, assistantMessageId: assistantId, paused: false, stage: planningStage, run });
            setSelectedSkillId(undefined);
            await waitForBackendAgent(run.id, session.id, assistantId);
        } catch (error) {
            if (createdRunId) {
                upsertMessage(session.id, { id: assistantId, runId: createdRunId, role: "assistant", text: "实时连接暂时不可用，任务仍会在后台继续运行。" });
                updateSessionRun(session.id, createdRunId, { stage: { key: "reconnecting", resumeKey: "planning", text: "实时连接暂时不可用，任务仍在后台运行" } });
            } else {
                upsertMessage(session.id, { id: assistantId, role: "error", title: "Agent 执行失败", text: friendlyAgentError(error) });
                releaseSessionRun(session.id, assistantId);
            }
        }
    };

    const waitForBackendAgent = async (runId: string, sessionId: string, assistantId: string, retryTaskId?: string, replaceFirstFailure = false) => {
        let continueWorkflow = "";
        await withCanvasAgentRunWatch(watchingRunIdsRef.current, runId, async () => {
            const controller = new AbortController();
            runWatchControllersRef.current.set(runId, controller);
            try {
                await watchCanvasAgentRun(
                    runId,
                    {
                        onPlan: (ops, reply) => {
                            /* 计划阶段把 ops 落到画布；规划模型写的回复（打算怎么做、为什么）作为这条助手消息的正文开头保留，
                             * 不再丢掉——以前对话里只剩模板「已完成 N 个」，看不到 Agent 的思路。 */
                            onApplyOps(ops, { runId });
                            revealAgentNodes(ops);
                            if (reply) attachRunNotes(sessionId, assistantId, runId, { reply });
                        },
                        onAssistant: (text, detail) => {
                            if (detail?.runId && detail.taskId) {
                                const replace = detail.taskId === retryTaskId || (replaceFirstFailure && !retryTaskId);
                                const failure = { id: replace ? assistantId : nanoid(), role: "error" as const, title: detail.title || "创作任务失败", text, detail };
                                if (replace) upsertMessage(sessionId, failure);
                                else appendMessage(sessionId, failure);
                                return;
                            }
                            /* 同一条助手消息被重复推送时（plan 与 assistant 都带同一句回执），
                             * 文案没变就不再写一次，避免同内容渲染两层。 */
                            const currentAssistant = localSessionsRef.current.find((item) => item.id === sessionId)?.messages.find((item) => item.id === assistantId);
                            if (!detail?.taskId && currentAssistant?.text?.trim() === text?.trim()) return;
                            upsertMessage(sessionId, { id: assistantId, role: detail?.runId ? "error" : "assistant", title: detail?.title, text, ...(detail?.nodeIds?.length || detail?.runId ? { detail } : {}) });
                        },
                        onStage: (stage) => updateSessionRun(sessionId, runId, { stage }),
                        onPaused: (paused) => updateSessionRun(sessionId, runId, { paused }),
                        onRunUpdate: (run) =>
                            updateSessionRun(sessionId, runId, {
                                run,
                                paused: run.status === "paused",
                                stage:
                                    run.status === "awaiting_confirmation"
                                        ? { key: "plan", text: canvasAgentConfirmationStageText(run) }
                                        : run.status === "paused"
                                          ? { key: "paused", text: "任务仍在后台保存，当前处于暂停状态" }
                                          : run.status === "planning"
                                            ? { key: "planning", text: "正在理解你的需求" }
                                            : { key: "executing", text: "任务仍在后台运行，正在恢复连接" },
                            }),
                        onOps: (ops) => {
                            const next = onApplyOps(ops, { runId });
                            revealAgentNodes(ops);
                            return next;
                        },
                        onDecisions: (decisions) => attachRunNotes(sessionId, assistantId, runId, { decisions }),
                        onReview: (review) => attachRunNotes(sessionId, assistantId, runId, { review }),
                        /* 过程区整体替换：断线续传 / 刷新重放得到同一份状态，不会重复追加思考 */
                        onProcess: (process) => attachRunNotes(sessionId, assistantId, runId, { process: compactCanvasAgentProcess(process) }),
                        /* 断点续看：游标之前的事件只补齐画布上缺失的节点，不重复写对话、不覆盖已有节点 */
                        onReplayOps: (ops) => {
                            onApplyOps(ops, { runId });
                        },
                        hasNode: (id) => snapshotRef.current.nodes.some((node) => node.id === id),
                        /* 视频引导创作：本阶段完成且还有下一阶段时，等这一轮释放后自动发「继续」开启下一阶段 */
                        onCompleted: (data) => {
                            const next = data.videoWorkflow?.continuePrompt?.trim();
                            if (next) continueWorkflow = next;
                        },
                        /* 结果已按顺序应用到画布，由自动保存落库：告诉服务端不必再做画布写回 */
                        onTerminalApplied: () => {
                            void reportCreativeAgentCanvasApplied(runId).catch(() => undefined);
                        },
                    },
                    { signal: controller.signal, resumeFromCursor: true },
                );
            } finally {
                if (runWatchControllersRef.current.get(runId) === controller) runWatchControllersRef.current.delete(runId);
                if (!controller.signal.aborted) {
                    await refreshUserPointsIfSystem("system");
                    releaseSessionRun(sessionId, runId);
                }
            }
        });
        if (continueWorkflow) scheduleWorkflowContinue(sessionId, continueWorkflow);
    };

    /* 视频引导创作的自动续跑：只在这个对话仍是当前对话、且没有别的 run 在跑时发送（用户中途换对话或已手动发了消息就不抢） */
    const sendMessageRef = useRef<typeof sendMessage | null>(null);
    sendMessageRef.current = sendMessage;
    const scheduleWorkflowContinue = (sessionId: string, text: string) => {
        window.setTimeout(() => {
            if (localActiveSessionIdRef.current !== sessionId || runStatesRef.current[sessionId]) return;
            void sendMessageRef.current?.(text, []);
        }, 600);
    };

    useEffect(() => {
        const projectId = snapshot.projectId;
        if (!projectId || restoredProjectRef.current === projectId) return;
        runWatchControllersRef.current.forEach((controller) => controller.abort());
        runWatchControllersRef.current.clear();
        watchingRunIdsRef.current.clear();
        restoredRunIdsRef.current.clear();
        setRunStatesBySession({});
        restoredProjectRef.current = projectId;
        let cancelled = false;
        let settled = false;
        void listCreativeAgentRuns("canvas", { activeOnly: true, projectId })
            .then((runs) => {
                if (cancelled) return;
                settled = true;

                let nextSessions = localSessionsRef.current;
                let nextActiveSessionId = localActiveSessionIdRef.current;
                const watches: Array<{ runId: string; sessionId: string; assistantId: string }> = [];
                const nextRunStates: CanvasAssistantRunStates = {};
                runs.forEach((run) => {
                    if (restoredRunIdsRef.current.has(run.id)) return;
                    restoredRunIdsRef.current.add(run.id);
                    /* 待确认阶段对话里只有用户那句话：在原对话里续上，而不是另起一个看不见的会话（N-c4） */
                    const restored = restoreCanvasAssistantRunSession(nextSessions, nextActiveSessionId, run, nanoid, createSession);
                    nextSessions = restored.sessions;
                    nextActiveSessionId = restored.activeSessionId;
                    const session = { id: restored.sessionId };
                    const assistantId = restored.assistantId;
                    nextRunStates[session.id] = {
                        runId: run.id,
                        assistantMessageId: assistantId,
                        run,
                        paused: run.status === "paused",
                        stage:
                            run.status === "awaiting_confirmation"
                                ? { key: "plan", text: canvasAgentConfirmationStageText(run) }
                                : run.status === "paused"
                                  ? { key: "paused", text: "任务已暂停" }
                                  : run.status === "planning"
                                    ? { key: "planning", text: "正在理解你的需求" }
                                    : { key: "executing", text: "任务仍在后台运行，正在恢复连接" },
                    };
                    watches.push({ runId: run.id, sessionId: session.id, assistantId });
                });
                if (!watches.length) return;
                commitSessionState(nextSessions, nextActiveSessionId || nextSessions[0]?.id || null);
                setRunStatesBySession((current) => ({ ...current, ...nextRunStates }));
                watches.forEach(({ runId, sessionId, assistantId }) => {
                    void waitForBackendAgent(runId, sessionId, assistantId).catch((error) => appendMessage(sessionId, { id: nanoid(), role: "error", title: "恢复失败", text: friendlyAgentError(error, "Agent 任务恢复失败，请稍后重试。") }));
                });
            })
            .catch((error) => {
                if (cancelled) return;
                settled = true;
                message.error(friendlyAgentError(error, "Agent 任务恢复失败，请稍后重试。"));
            });
        return () => {
            cancelled = true;
            /* 请求还没回来就被清理（开发模式 StrictMode 的挂载→卸载→再挂载、或 message 引用变化）：
             * 放开项目标记，让下一次 effect 重新拉取；否则恢复结果被丢弃、也不会再拉，待确认的报价卡刷新后就没了（N-c4） */
            if (!settled && restoredProjectRef.current === projectId) restoredProjectRef.current = "";
        };
    }, [message, snapshot.projectId]);

    useEffect(
        () => () => {
            runWatchControllersRef.current.forEach((controller) => controller.abort());
            runWatchControllersRef.current.clear();
            watchingRunIdsRef.current.clear();
        },
        [],
    );

    const initialSentRef = useRef("");
    useEffect(() => {
        const text = initialPrompt?.trim();
        if (!text || initialSentRef.current === text || isRunning) return;
        initialSentRef.current = text;
        onInitialPromptSent?.();
        if (initialSkillId) setSelectedSkillId(initialSkillId);
        /* 首页选的规划模型：落到面板状态供后续轮次沿用，并显式传给首轮（setState 是异步的，不能靠状态读回）。 */
        if (initialPlannerModelId) setPlannerModelId(initialPlannerModelId);
        void sendMessage(text, undefined, initialSkillId, initialPlannerModelId);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应首页带入的那一条需求
    }, [initialPrompt]);

    const submit = async () => {
        const text = prompt.trim();
        if (!text) return;
        if (isRunning) {
            if (canSteer) await steerRun(text);
            return;
        }
        setPrompt("");
        await sendMessage(text);
    };

    /* 运行中插话：规划阶段追加要求；在等反问回答时，这段话会被当作回答 */
    const steerRun = async (text: string) => {
        const session = activeSession;
        const runId = activeRunState?.runId;
        if (!session || !runId) return;
        if (composerAttachments.length) message.info("运行中的补充只发送文字，附件请在这一轮结束后再发");
        setPrompt("");
        try {
            const result = await steerCreativeAgentRun(runId, text, session.conversationId);
            updateSessionRun(session.id, runId, { run: result.run });
        } catch (error) {
            setPrompt((current) => current || text);
            message.warning(friendlyAgentError(error, "补充要求没有发送成功，请稍后重试。"));
        }
    };

    const answerRunQuestion = async (question: CanvasAgentProcessQuestion, answers: CanvasAgentQuestionAnswer[], skip = false) => {
        const session = activeSession;
        const runId = activeRunState?.runId;
        if (!session || !runId || questionAction) return;
        setQuestionAction({ id: question.id, kind: skip ? "skip" : "answer" });
        try {
            const run = await answerCreativeAgentRunQuestion(runId, question.id, answers, { skip, expectedConversationId: session.conversationId });
            updateSessionRun(session.id, runId, { run });
            setQuestionAction(undefined);
        } catch (error) {
            setQuestionAction({ id: question.id, kind: skip ? "skip" : "answer", error: friendlyAgentError(error, "回答没有发送成功，请稍后重试。") });
        }
    };

    /* 输入框的停止键：等报价 / 删除确认时走取消确认，其余直接取消这一轮 */
    const [stoppingRun, setStoppingRun] = useState(false);
    const stopRun = async () => {
        if (stoppingRun) return;
        setStoppingRun(true);
        try {
            if (activeRunState?.run?.status === "awaiting_confirmation") await cancelRunQuote();
            else await controlRun("cancel");
        } finally {
            setStoppingRun(false);
        }
    };

    const controlRun = async (action: "pause" | "resume" | "cancel") => {
        const session = activeSession;
        const run = activeRunState;
        if (!session || !run?.runId) return;
        try {
            const result = await controlCreativeAgentRun(run.runId, action, session.conversationId);
            updateSessionRun(session.id, run.runId, { run: result.run });
            if (action === "pause") updateSessionRun(session.id, run.runId, { paused: true, stage: { key: "paused", text: "任务已暂停" } });
            if (action === "resume") updateSessionRun(session.id, run.runId, { paused: false, stage: { key: "executing", text: "任务已恢复，正在继续执行" } });
        } catch (error) {
            appendMessage(session.id, { id: nanoid(), role: "error", title: "控制失败", text: friendlyAgentError(error, "Agent 任务控制失败，请稍后重试。") });
        }
    };

    const confirmRunQuote = async () => {
        const session = activeSession;
        const runState = activeRunState;
        const run = runState?.run;
        if (!session || !runState?.runId || run?.status !== "awaiting_confirmation" || !run.videoQuoteDigest || runState.quoteAction) return;
        updateSessionRun(session.id, run.id, { quoteAction: "confirm", quoteActionError: undefined });
        try {
            const confirmedRun = await confirmCreativeAgentRun(run.id, run.videoQuoteDigest, session.conversationId);
            updateSessionRun(session.id, run.id, { run: confirmedRun, quoteAction: undefined, quoteActionError: undefined, previousQuoteTotal: undefined, stage: { key: "executing", text: "报价已确认，正在安排生成任务" } });
        } catch (error) {
            const latestRun = await getCreativeAgentRun(run.id).catch(() => undefined);
            /* 报价真的变了：留在原卡片上显示新旧价格，一键按新报价确认，不当成失败（N-c2 UX） */
            const quoteChanged = latestRun?.status === "awaiting_confirmation" && Boolean(latestRun.videoQuoteDigest) && latestRun.videoQuoteDigest !== run.videoQuoteDigest;
            updateSessionRun(session.id, run.id, {
                ...(latestRun ? { run: latestRun } : {}),
                quoteAction: undefined,
                /* 新旧价对比的「旧」= 用户刚刚点确认时看到的那个价 */
                previousQuoteTotal: quoteChanged ? (run.videoQuoteTotalPoints ?? 0) : runState.previousQuoteTotal,
                quoteActionError: quoteChanged ? undefined : error instanceof Error ? error.message : "报价确认失败，请刷新后重试。",
            });
        }
    };

    /* 视频确认卡改参数：服务端按新参数重新报价，卡片换成新报价（仍需再点确认） */
    const requoteRunVideo = async (patch: CanvasAgentVideoRequote) => {
        const session = activeSession;
        const runState = activeRunState;
        const run = runState?.run;
        if (!session || !runState?.runId || run?.status !== "awaiting_confirmation" || runState.quoteAction || runState.requotingTaskId) return;
        updateSessionRun(session.id, run.id, { requotingTaskId: patch.taskId, quoteActionError: undefined });
        try {
            const requoted = await requoteCreativeAgentRunVideo(run.id, patch, session.conversationId);
            updateSessionRun(session.id, run.id, { run: requoted, requotingTaskId: undefined, previousQuoteTotal: undefined });
        } catch (error) {
            const latestRun = await getCreativeAgentRun(run.id).catch(() => undefined);
            updateSessionRun(session.id, run.id, { ...(latestRun ? { run: latestRun } : {}), requotingTaskId: undefined, quoteActionError: error instanceof Error ? error.message : "重新报价失败，请稍后再试。" });
        }
    };

    /* 点击收尾发言下的下一步建议：空闲时直接发送；运行中只填进输入框 */
    const sendSuggestion = (text: string) => {
        if (isRunning) {
            setPrompt(text);
            return;
        }
        setPrompt("");
        void sendMessage(text, []);
    };

    /* 删除节点二次确认：带上服务端下发的 deleteDigest（绑定节点 ID + 名称）；同一计划还有视频报价时一并带上报价 digest */
    const confirmRunDelete = async () => {
        const session = activeSession;
        const runState = activeRunState;
        const run = runState?.run;
        if (!session || !runState?.runId || run?.status !== "awaiting_confirmation" || !run.deleteConfirmation || runState.quoteAction) return;
        updateSessionRun(session.id, run.id, { quoteAction: "confirm", quoteActionError: undefined });
        try {
            const confirmedRun = await confirmCreativeAgentRun(run.id, run.videoQuoteDigest, session.conversationId, run.deleteConfirmation.digest);
            updateSessionRun(session.id, run.id, { run: confirmedRun, quoteAction: undefined, quoteActionError: undefined, stage: { key: "executing", text: "已确认删除，正在更新画布" } });
        } catch (error) {
            const latestRun = await getCreativeAgentRun(run.id).catch(() => undefined);
            updateSessionRun(session.id, run.id, { ...(latestRun ? { run: latestRun } : {}), quoteAction: undefined, quoteActionError: error instanceof Error ? error.message : "删除确认失败，请刷新后重试。" });
        }
    };

    /* 超出本次预算的确认：带回服务端下发的 budgetDigest（绑定预算与预计金额）；同一计划还要删节点时服务端会接着要删除确认 */
    const confirmRunBudget = async () => {
        const session = activeSession;
        const runState = activeRunState;
        const run = runState?.run;
        if (!session || !runState?.runId || run?.status !== "awaiting_confirmation" || !run.budgetConfirmation || runState.quoteAction) return;
        updateSessionRun(session.id, run.id, { quoteAction: "confirm", quoteActionError: undefined });
        try {
            const confirmedRun = await confirmCreativeAgentRun(run.id, undefined, session.conversationId, undefined, run.budgetConfirmation.digest);
            updateSessionRun(session.id, run.id, { run: confirmedRun, quoteAction: undefined, quoteActionError: undefined, stage: confirmedRun.status === "awaiting_confirmation" ? { key: "plan", text: canvasAgentConfirmationStageText(confirmedRun) } : { key: "executing", text: "已确认预算，继续执行" } });
        } catch (error) {
            const latestRun = await getCreativeAgentRun(run.id).catch(() => undefined);
            updateSessionRun(session.id, run.id, { ...(latestRun ? { run: latestRun } : {}), quoteAction: undefined, quoteActionError: error instanceof Error ? error.message : "预算确认失败，请刷新后重试。" });
        }
    };

    /* 撤销本次：按改动日志在本地画布上回退这一轮 Agent 的改动，用户之后改过的节点跳过 */
    const undoRun = async (runId: string, messageId: string) => {
        const session = activeSession;
        if (!session || !onRestoreCanvas || undoState[runId]?.undoing) return;
        setUndoState((current) => ({ ...current, [runId]: { undoing: true } }));
        try {
            const result = await undoCanvasAgentRunInBrowser({ runId, current: () => ({ nodes: snapshotRef.current.nodes, connections: snapshotRef.current.connections }), onRestore: onRestoreCanvas });
            updateSession(session.id, (current) => ({
                ...current,
                messages: current.messages.map((item) => (item.id === messageId ? { ...item, canvasUndo: { revertedCount: result.revertedNodeIds.length, conflicts: result.conflicts.map(({ title, reason }) => ({ title, reason })) } } : item)),
                updatedAt: new Date().toISOString(),
            }));
            setUndoState((current) => ({ ...current, [runId]: {} }));
        } catch (error) {
            const text = error instanceof CanvasAgentUndoEmptyError ? error.message : error instanceof Error ? error.message : "撤销失败，请稍后再试。";
            setUndoState((current) => ({ ...current, [runId]: { error: text } }));
        }
    };

    const cancelRunQuote = async () => {
        const session = activeSession;
        const runState = activeRunState;
        const run = runState?.run;
        if (!session || !runState?.runId || run?.status !== "awaiting_confirmation" || runState.quoteAction) return;
        updateSessionRun(session.id, run.id, { quoteAction: "cancel", quoteActionError: undefined });
        try {
            const result = await controlCreativeAgentRun(run.id, "cancel", session.conversationId);
            updateSessionRun(session.id, run.id, { run: result.run, quoteAction: undefined, quoteActionError: undefined });
        } catch (error) {
            updateSessionRun(session.id, run.id, { quoteAction: undefined, quoteActionError: error instanceof Error ? error.message : "取消任务失败，请稍后重试。" });
        }
    };

    const retryFailedTask = async (runId: string, taskId: string | undefined, failedMessageId: string) => {
        const session = activeSession || localSessions[0];
        if (!session) return;
        const activeRun = runStatesBySession[session.id];
        if (activeRun) {
            // 同一轮还在跑（其他分路未完成）：单独重试失败的那一路，正在进行的事件流会继续带回这一路的进度。
            if (!taskId || activeRun.runId !== runId) return;
            try {
                await retryCreativeAgentTask(runId, taskId, session.conversationId);
            } catch (error) {
                message.error(friendlyAgentError(error, "这一路重试失败，请稍后再试。"));
            }
            return;
        }
        const assistantId = failedMessageId;
        bindSessionRun(session.id, { runId, assistantMessageId: assistantId, paused: false, stage: { key: "executing", text: "正在重新执行失败任务" } });
        upsertMessage(session.id, { id: assistantId, runId, role: "assistant", title: undefined, text: "正在重新执行失败任务…", detail: undefined });
        try {
            if (taskId) await retryCreativeAgentTask(runId, taskId, session.conversationId);
            else await controlCreativeAgentRun(runId, "retry", session.conversationId);
            await waitForBackendAgent(runId, session.id, assistantId, taskId, !taskId);
        } catch (error) {
            upsertMessage(session.id, { id: assistantId, runId, role: "error", title: "重试失败", text: friendlyAgentError(error, "任务重试失败，请稍后再试。"), detail: { runId, taskId } });
            releaseSessionRun(session.id, runId);
        }
    };

    const toggleModel = (model: CreativeAgentModelOption) => {
        setSelectedModelIds((current) => {
            if (!current.includes(model.id) && current.length >= CREATIVE_RUN_MODEL_LIMIT) {
                message.warning(`一次最多选择 ${CREATIVE_RUN_MODEL_LIMIT} 个模型`);
                return current;
            }
            const next = current.includes(model.id) ? current.filter((id) => id !== model.id) : [...current, model.id];
            setSmartPlanning(next.length === 0);
            setGenerationPreferences((preferences) =>
                reconcileCreativeGenerationPreferences(
                    preferences,
                    models.filter((option) => next.includes(option.id)),
                ),
            );
            return next;
        });
    };

    const enableSmartPlanning = () => {
        setSelectedModelIds([]);
        setSmartPlanning(true);
    };

    const selectMentionReference = (id: string) => {
        const nextReferenceIds = selectedMediaReferenceIds.includes(id) ? selectedMediaReferenceIds : [...selectedMediaReferenceIds, id];
        previousMediaReferenceIdsRef.current = nextReferenceIds;
        setRemovedReferenceIds((current) => {
            if (!current.has(id)) return current;
            const next = new Set(current);
            next.delete(id);
            return next;
        });
        if (!selectedNodeIds.has(id)) onSelectNodeIds(new Set([...selectedNodeIds, id]));
    };

    const removeMediaReference = (id: string) => {
        const nextReferenceIds = selectedMediaReferenceIds.filter((nodeId) => nodeId !== id);
        setPrompt((current) => remapCanvasAgentReferences(current, mentionAssets, selectedMediaReferenceIds, nextReferenceIds));
        previousMediaReferenceIdsRef.current = nextReferenceIds;
        setRemovedReferenceIds((current) => new Set(current).add(id));
        if (selectedNodeIds.has(id)) onSelectNodeIds(new Set(Array.from(selectedNodeIds).filter((nodeId) => nodeId !== id)));
    };

    const startResize = () => {
        const move = (event: MouseEvent) => setWidth(Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, window.innerWidth - event.clientX)));
        const stop = () => {
            setResizing(false);
            document.body.style.cursor = "";
            document.body.style.userSelect = "";
            document.removeEventListener("mousemove", move);
            document.removeEventListener("mouseup", stop);
        };
        setResizing(true);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", stop);
    };

    const collapse = () => {
        explicitCloseRef.current = true;
        onCollapse();
    };

    const suggestionItems = [
        { icon: <ImagePlus className="size-4" />, title: "生成一套新品发布海报", description: "营造促销氛围，突出产品亮点", prompt: "生成一套新品发布海报，突出产品亮点并保持统一视觉。" },
        { icon: <LayoutPanelTop className="size-4" />, title: "优化当前画布布局", description: "提升对齐与信息效率", prompt: "优化当前画布布局，让层级、间距和信息关系更清晰。" },
        { icon: <PenLine className="size-4" />, title: "撰写一段产品宣传文案", description: "突出卖点，吸引用户", prompt: "为当前画布撰写一段简洁有力的产品宣传文案。" },
        { icon: <WandSparkles className="size-4" />, title: "增强画面质感", description: "提升细节与光影表现", prompt: "增强当前画面的质感、光影和细节表现。" },
        { icon: <Files className="size-4" />, title: "批量替换文案与图片", description: "保持风格一致，批量应用", prompt: "批量替换当前画布中的文案与图片，同时保持整体风格一致。" },
    ];

    const onlineContent = (
        <>
            <div className="relative h-0 min-h-0 w-full flex-1 overflow-hidden">
                <div ref={scrollRef} data-canvas-agent-scroll className="thin-scrollbar h-full space-y-4 overflow-y-auto px-4 pb-16 pt-4" onScroll={handleScroll}>
                    {view === "history" ? (
                        <AssistantHistory
                            sessions={historySessions}
                            activeSession={activeSession}
                            onOpen={(id) => {
                                requestLatest();
                                commitSessionState(localSessionsRef.current, id);
                                setView("chat");
                            }}
                            onDelete={(ids) => setDeleteChatIds(ids)}
                            onRename={(id, title) => void renameSession(id, title)}
                        />
                    ) : visibleMessages.length ? (
                        <>
                            {visibleMessages.map((message) => (
                                <div key={message.id} className="space-y-1">
                                    <AgentChatMessage
                                        item={assistantMessageToChatMessage(message, { liveProcess: Boolean(isRunning && activeRunState?.assistantMessageId === message.id) })}
                                        theme={theme}
                                        user={user}
                                        onLocateNode={locateResultNode}
                                        resolveResultMedia={resolveResultMedia}
                                        resolveResultCard={resolveResultCard}
                                        onSuggestion={sendSuggestion}
                                        onRetryTask={(runId, taskId) => void retryFailedTask(runId, taskId, message.id)}
                                        onEditMessage={() => {
                                            setPrompt(message.text);
                                            setRemovedReferenceIds(new Set());
                                            onSelectNodeIds(new Set((message.references || []).map((item) => item.id).filter((id) => nodes.some((node) => node.id === id))));
                                        }}
                                    />
                                    {message.role === "assistant" && message.runId && message.process && activeRunState?.runId !== message.runId ? (
                                        <CanvasAgentRunFooter
                                            usage={message.process.usage}
                                            canUndo={Boolean(onRestoreCanvas) && !message.canvasUndo && (hasLocalCanvasAgentChanges(message.runId) || Boolean(message.process.timeline?.some((item) => item.kind === "task")))}
                                            undoing={undoState[message.runId]?.undoing}
                                            undo={message.canvasUndo}
                                            undoError={undoState[message.runId]?.error}
                                            theme={theme}
                                            onUndo={() => void undoRun(message.runId!, message.id)}
                                        />
                                    ) : null}
                                </div>
                            ))}
                            {isRunning ? (
                                <>
                                    {activeRunState?.run?.status === "awaiting_confirmation" && activeRunState.run.budgetConfirmation ? (
                                        <CanvasAgentBudgetConfirmCard
                                            confirmation={activeRunState.run.budgetConfirmation}
                                            theme={theme}
                                            confirming={activeRunState.quoteAction === "confirm"}
                                            cancelling={activeRunState.quoteAction === "cancel"}
                                            error={activeRunState.quoteActionError}
                                            onConfirm={() => void confirmRunBudget()}
                                            onCancel={() => void cancelRunQuote()}
                                        />
                                    ) : activeRunState?.run?.status === "awaiting_confirmation" && activeRunState.run.deleteConfirmation ? (
                                        <CreativeRunDeleteConfirmation
                                            nodes={activeRunState.run.deleteConfirmation.nodes}
                                            message={activeRunState.run.deleteConfirmation.message}
                                            quotePoints={activeRunState.run.videoQuoteDigest ? activeRunState.run.videoQuoteTotalPoints : undefined}
                                            confirming={activeRunState.quoteAction === "confirm"}
                                            cancelling={activeRunState.quoteAction === "cancel"}
                                            error={activeRunState.quoteActionError}
                                            onConfirm={() => void confirmRunDelete()}
                                            onCancel={() => void cancelRunQuote()}
                                        />
                                    ) : activeRunState?.run?.status === "awaiting_confirmation" ? (
                                        <CanvasAgentVideoConfirmCard
                                            run={activeRunState.run}
                                            models={models}
                                            theme={theme}
                                            taskPoints={planTaskPoints}
                                            previousTotalPoints={activeRunState.previousQuoteTotal}
                                            requotingTaskId={activeRunState.requotingTaskId}
                                            confirming={activeRunState.quoteAction === "confirm"}
                                            cancelling={activeRunState.quoteAction === "cancel"}
                                            error={activeRunState.quoteActionError}
                                            onRequote={(patch) => void requoteRunVideo(patch)}
                                            onConfirm={() => void confirmRunQuote()}
                                            onCancel={() => void cancelRunQuote()}
                                        />
                                    ) : pendingQuestion ? (
                                        <CanvasAgentQuestionCard
                                            question={pendingQuestion}
                                            theme={theme}
                                            submitting={questionAction?.id === pendingQuestion.id && !questionAction.error ? questionAction.kind : undefined}
                                            error={questionAction?.id === pendingQuestion.id ? questionAction.error : undefined}
                                            estimateShotPoints={estimateShotPoints}
                                            onSubmit={(answers) => void answerRunQuestion(pendingQuestion, answers)}
                                            onSkip={() => void answerRunQuestion(pendingQuestion, [], true)}
                                        />
                                    ) : (
                                        /* 运行态只留一行淡文字 + 文字按钮：不再用步骤卡片（太占位、显得廉价） */
                                        <div className="mt-2 flex min-w-0 items-center gap-2 text-[12px]" style={{ color: theme.node.muted }}>
                                            <span className="size-1.5 shrink-0 animate-pulse rounded-full" style={{ background: runPaused ? theme.node.muted : "#e2671f" }} aria-hidden="true" />
                                            <span className="min-w-0 flex-1 truncate">{runPaused ? (runStage?.key === "paused" && runStage.text && runStage.text !== "任务已暂停" ? `已暂停：${runStage.text}` : "已暂停") : runStage?.text || "正在处理…"}</span>
                                            <button type="button" className="shrink-0 rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => void controlRun(runPaused ? "resume" : "pause")}>
                                                {runPaused ? "继续" : "暂停"}
                                            </button>
                                            <button type="button" className="shrink-0 rounded-md px-1.5 py-0.5 transition hover:bg-black/5 hover:text-[#b91c1c] dark:hover:bg-white/10" onClick={() => void controlRun("cancel")}>
                                                取消
                                            </button>
                                        </div>
                                    )}
                                </>
                            ) : null}
                        </>
                    ) : (
                        <div className="canvas-agent-empty space-y-6 pb-4">
                            {/* 欢迎区不套卡片：留白 + 一行说明，比堆边框卡片干净 */}
                            <section data-canvas-agent-welcome className="min-w-0 px-1">
                                <h2 className="text-[16px] font-semibold leading-6 tracking-tight" style={{ color: theme.node.text }}>
                                    你好，我是你的画布助手
                                </h2>
                                <p className="mt-1.5 text-[13px] leading-5" style={{ color: theme.node.muted }}>
                                    生成图像、优化布局、撰写文案、梳理思路，都能在画布上直接完成。
                                </p>
                                <button type="button" className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium transition hover:opacity-75" style={{ color: "#e2671f" }} onClick={() => setPrompt("请介绍一下你能如何协助我完成当前画布。")}>
                                    了解 Agent 能做什么 <ArrowRight className="size-3.5 shrink-0" />
                                </button>
                            </section>
                            <section data-canvas-agent-suggestions>
                                <h3 className="mb-1 px-1 text-[11px] font-medium uppercase tracking-wide" style={{ color: theme.node.muted }}>
                                    你可以试试
                                </h3>
                                <div className="flex flex-col">
                                    {suggestionItems.map((item) => (
                                        <button
                                            key={item.title}
                                            type="button"
                                            className="group flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-2.5 text-left transition hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                                            onClick={() => setPrompt(item.prompt)}
                                        >
                                            <span className="shrink-0" style={{ color: theme.node.muted }}>
                                                {item.icon}
                                            </span>
                                            <span className="min-w-0 flex-1 truncate text-xs" style={{ color: theme.node.text }}>
                                                {item.title}
                                            </span>
                                            <ArrowRight className="size-3.5 shrink-0 opacity-0 transition group-hover:opacity-40" />
                                        </button>
                                    ))}
                                </div>
                            </section>
                        </div>
                    )}
                </div>
                {view === "chat" && showLatestButton ? (
                    <Tooltip title="回到最新消息">
                        <Button
                            type="default"
                            shape="circle"
                            className="absolute bottom-10 left-1/2 z-10 !h-8 !w-8 !min-w-8 -translate-x-1/2 shadow-sm"
                            style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                            icon={<ArrowDown className="size-3.5" />}
                            onClick={scrollToLatest}
                            aria-label="回到最新消息"
                        />
                    </Tooltip>
                ) : null}
            </div>

            {view === "chat" ? (
                <>
                    {selectedTextReferences.length ? (
                        <div className="thin-scrollbar flex max-w-full gap-1.5 overflow-x-auto px-3 pb-1">
                            {selectedTextReferences.map((item) => (
                                <AssistantReferenceChip
                                    key={item.id}
                                    item={item}
                                    onRemove={() => {
                                        setRemovedReferenceIds((prev) => new Set(prev).add(item.id));
                                        if (selectedNodeIds.has(item.id)) onSelectNodeIds(new Set(Array.from(selectedNodeIds).filter((nodeId) => nodeId !== item.id)));
                                    }}
                                />
                            ))}
                        </div>
                    ) : null}
                    <AgentChatComposer
                        prompt={prompt}
                        attachments={composerAttachments}
                        mentionAssets={mentionAssets}
                        selectedReferenceIds={selectedMediaReferenceIds}
                        sending={isRunning && !canSteer}
                        running={isRunning}
                        stopping={stoppingRun}
                        onStop={() => void stopRun()}
                        placeholder={canvasAgentComposerPlaceholder({ running: isRunning, canSteer, answering: Boolean(pendingQuestion), awaitingConfirmation: activeRunState?.run?.status === "awaiting_confirmation", destructive: Boolean(activeRunState?.run?.deleteConfirmation), budget: Boolean(activeRunState?.run?.budgetConfirmation) })}
                        theme={theme}
                        onPromptChange={setPrompt}
                        onSubmit={submit}
                        onAddFiles={addFiles}
                        onRetryAttachment={retryUpload}
                        onRemoveAttachment={(id) => {
                            const reference = selectedMediaReferences.find((item) => item.id === id);
                            if (!reference) return removeUpload(id);
                            removeMediaReference(id);
                        }}
                        onSelectReference={selectMentionReference}
                        onRemoveReference={removeMediaReference}
                        beforeInput={selectedSkill ? <CreativeAgentSkillCard skill={selectedSkill} onRemove={() => setSelectedSkillId(undefined)} theme={controlTheme} className="pb-1" /> : null}
                        left={
                            <CreativeAgentControls
                                compact
                                skills={skills}
                                skillsLoading={skillsLoading}
                                selectedSkill={selectedSkill}
                                models={models}
                                selectedModels={selectedModels}
                                smartPlanning={smartPlanning}
                                middle={
                                    <div className="flex min-w-0 items-center gap-1.5">
                                        <CanvasAgentGenerationSettings preferences={generationPreferences} models={selectedModels} onChange={setGenerationPreferences} />
                                        <CanvasAgentAutoExecute policy={activeSession ? activeSession.riskPolicy : draftRiskPolicy} onChange={(riskPolicy) => (activeSession ? updateSession(activeSession.id, (current) => ({ ...current, riskPolicy })) : setDraftRiskPolicy(riskPolicy))} />
                                    </div>
                                }
                                onSelectSkill={(skill) => setSelectedSkillId(skill.id)}
                                onToggleModel={toggleModel}
                                onClearModels={enableSmartPlanning}
                                onSmartPlanningChange={(enabled) => (enabled ? enableSmartPlanning() : setSmartPlanning(false))}
                                theme={controlTheme}
                            />
                        }
                    />
                </>
            ) : null}

            <Modal
                title="删除对话记录？"
                open={deleteChatIds.length > 0}
                centered
                onCancel={() => setDeleteChatIds([])}
                footer={
                    <>
                        <Button onClick={() => setDeleteChatIds([])}>取消</Button>
                        <Button
                            danger
                            type="primary"
                            loading={deletingChats}
                            onClick={async () => {
                                setDeletingChats(true);
                                try {
                                    const removed = deleteChatIds.length === historySessions.length ? await clearSessions() : await removeSessions(deleteChatIds);
                                    if (removed) setDeleteChatIds([]);
                                } finally {
                                    setDeletingChats(false);
                                }
                            }}
                        >
                            删除
                        </Button>
                    </>
                }
            >
                <p className="text-sm opacity-60">将删除 {deleteChatIds.length} 条对话记录，此操作不可撤销。</p>
            </Modal>
        </>
    );

    return (
        <motion.div
            className={floating ? "canvas-agent-panel-frame canvas-agent-popover fixed right-4 flex w-[min(420px,calc(100vw-24px))] flex-col overflow-hidden rounded-[18px] border" : "canvas-agent-panel-frame flex shrink-0"}
            data-canvas-agent-suppressed={suppressed ? "true" : undefined}
            /* 浮层从右下角的小球位置"长"出来：origin 对齐左下，起点小而低 */
            initial={floating ? { opacity: 0, y: 26, x: -12, scale: 0.42 } : false}
            animate={floating ? { opacity: closing ? 0 : 1, y: 0, x: 0, scale: 1 } : { width: closing ? 0 : width + 1, opacity: closing ? 0 : 1 }}
            transition={{ duration: resizing ? 0 : PANEL_MOTION_SECONDS, ease: [0.22, 1, 0.36, 1] }}
            style={
                floating
                    ? ({
                          ...canvasAgentFloatFrameStyle,
                          zIndex: canvasZ("agent"),
                          transformOrigin: "left bottom",
                          pointerEvents: closing || suppressed ? "none" : undefined,
                          visibility: suppressed ? "hidden" : undefined,
                          /* 不透明底：背后的彩色视频/图片不能透到建议文字下面（覆盖 .canvas-agent-popover 的半透明玻璃底） */
                          "--canvas-agent-panel-bg": theme.node.panel,
                          background: theme.node.panel,
                          borderColor: theme.node.stroke,
                          color: theme.node.text,
                      } as React.CSSProperties)
                    : { overflow: "clip", pointerEvents: closing || suppressed ? "none" : undefined, visibility: suppressed ? "hidden" : undefined }
            }
        >
            <motion.aside
                ref={panelRef}
                className={floating ? "canvas-agent-panel relative flex min-h-0 flex-1 flex-col" : "canvas-agent-panel canvas-agent-docked relative flex shrink-0 flex-col"}
                aria-label="Canvas Agent 对话面板"
                initial={false}
                animate={floating ? { x: 0 } : { x: closing ? 28 : 0 }}
                transition={{ duration: resizing ? 0 : PANEL_MOTION_SECONDS, ease: [0.22, 1, 0.36, 1] }}
                style={floating ? { background: "transparent", color: theme.node.text } : { width, background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            >
                {!floating ? <button type="button" className="canvas-agent-resize-handle absolute inset-y-0 left-0 z-40 w-4 -translate-x-1/2 cursor-col-resize" onMouseDown={startResize} aria-label="调整右侧面板宽度" /> : null}
                <header className="flex h-12 shrink-0 items-center justify-between px-3">
                    <div className="flex min-w-0 items-center gap-1">
                        {view === "history" ? (
                            <Tooltip title="返回对话">
                                <Button type="text" shape="circle" className="!h-7 !w-7 !min-w-7" style={iconButtonStyle} icon={<ArrowLeft className="size-4" />} onClick={() => setView("chat")} aria-label="返回对话" />
                            </Tooltip>
                        ) : null}
                        <span className="text-[14px] font-semibold tracking-tight" style={{ color: theme.node.text }}>
                            {view === "history" ? "历史对话" : "Agent"}
                        </span>
                        {view === "chat" ? (
                            <Tooltip title="历史对话">
                                <Button type="text" shape="circle" className="!h-7 !w-7 !min-w-7" style={iconButtonStyle} icon={<History className="size-4" />} onClick={() => setView("history")} aria-label="历史对话" />
                            </Tooltip>
                        ) : null}
                        {view === "chat" ? (
                            <CanvasAgentBudgetControl
                                conversationBudget={activeSession ? activeSession.budgetPoints : draftBudget}
                                defaultBudget={defaultBudget}
                                theme={theme}
                                onChange={(value) => {
                                    if (!activeSession) return setDraftBudget(value);
                                    updateSession(activeSession.id, (current) => {
                                        const { budgetPoints: _previous, ...rest } = current;
                                        void _previous;
                                        return value === undefined ? rest : { ...rest, budgetPoints: value };
                                    });
                                }}
                                onChangeDefault={(value) => {
                                    setDefaultBudget(value);
                                    writeCanvasAgentDefaultBudget(value, user?.id);
                                }}
                            />
                        ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                        <Tooltip title="新建对话">
                            <Button
                                type="text"
                                shape="circle"
                                className="!h-7 !w-7 !min-w-7"
                                style={iconButtonStyle}
                                icon={<MessageCirclePlus className="size-4" />}
                                onClick={() => {
                                    startChatSession();
                                    setView("chat");
                                }}
                                aria-label="新建对话"
                            />
                        </Tooltip>
                        {onDock ? (
                            <Tooltip title={docked ? "恢复浮层" : "停靠到右侧"}>
                                <Button
                                    type="text"
                                    shape="circle"
                                    className="!h-7 !w-7 !min-w-7"
                                    style={iconButtonStyle}
                                    icon={docked ? <PanelRightOpen className="size-4" /> : <PanelRightClose className="size-4" />}
                                    onClick={onDock}
                                    aria-label={docked ? "恢复浮层" : "停靠到右侧"}
                                />
                            </Tooltip>
                        ) : null}
                        <Tooltip title="关闭">
                            <Button type="text" shape="circle" className="!h-7 !w-7 !min-w-7" style={iconButtonStyle} icon={<X className="size-4" />} onClick={collapse} aria-label="关闭 Agent 对话面板" />
                        </Tooltip>
                    </div>
                </header>
                {onlineContent}
            </motion.aside>
        </motion.div>
    );
}

function runPausedState(state: CanvasAssistantRunState | undefined) {
    return Boolean(state?.paused);
}
