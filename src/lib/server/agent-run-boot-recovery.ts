/**
 * 服务重启后的自动续跑（每个服务进程只做一次）。
 *
 * 执行器跑在 Next 服务进程里：进程被杀掉时，正在规划 / 等用户回答 / 轮询子任务的 Agent run 仍是 running，
 * 但它的租约要等最长 90 秒才过期，期间没人推进。worker 第一次调用维护接口时先调用这里：
 * - 释放上一个进程留下的租约（见 releaseOrphanedGenerationLeases），排到现在，worker 随后立即重新认领；
 * - Agent run 重新认领后：已有任务 → executeTasks 继续轮询已提交的子任务（不重复提交，沿用原有恢复逻辑）；
 *   规划中 → 从规划检查点续跑（planningCheckpoint，见 agent-planning-loop.ts），等用户回答的提问继续等同一个问题；
 *   计划只在落库时才发 canvas.ops，所以中断的规划不会产生半截节点，续跑也不会重复建节点。
 * - 子任务（图片 / 视频等）同样释放租约，由各自的恢复逻辑继续查询上游。
 *
 * 幂等：同一进程只执行一次；被释放的只是「心跳早于本进程启动」的租约，重复调用不会抢走本进程自己的租约。
 */
import { releaseOrphanedGenerationLeases } from "./generation-task-scheduler";

type BootRecoveryState = { promise?: Promise<BootRecoveryResult> };
export type BootRecoveryResult = { released: Array<{ id: string; type: string }>; at: number; error?: string };

const runtime = globalThis as typeof globalThis & { __vozebProAgentBootRecovery?: BootRecoveryState };
const state = (runtime.__vozebProAgentBootRecovery ??= {});

/** 本进程启动时刻（不是模块加载时刻：模块可能在第一次请求时才加载）。 */
export function serverProcessStartedAt(now = Date.now(), uptimeSeconds = process.uptime()) {
    return Math.floor(now - uptimeSeconds * 1000);
}

export function recoverInterruptedGenerationWorkOnce(options: { release?: typeof releaseOrphanedGenerationLeases; processStartedAt?: number } = {}) {
    state.promise ??= recoverInterruptedGenerationWork(options).catch((error: unknown) => {
        // 失败不阻塞 worker：租约仍会按原有机制过期后被认领。下次调用再试一次。
        state.promise = undefined;
        const message = error instanceof Error ? error.message : String(error);
        console.warn("Generation boot recovery failed", message);
        return { released: [], at: Date.now(), error: message };
    });
    return state.promise;
}

export async function recoverInterruptedGenerationWork(options: { release?: typeof releaseOrphanedGenerationLeases; processStartedAt?: number } = {}): Promise<BootRecoveryResult> {
    const release = options.release || releaseOrphanedGenerationLeases;
    const released = await release({ processStartedAt: options.processStartedAt ?? serverProcessStartedAt() });
    if (released.length) {
        console.log(
            "Generation boot recovery released orphaned leases",
            JSON.stringify(released.map((item) => ({ id: item.id, type: item.type }))),
        );
    }
    return { released: released.map((item) => ({ id: item.id, type: item.type })), at: Date.now() };
}

/** 测试用：清掉「本进程已恢复过」的标记。 */
export function resetBootRecoveryForTests() {
    state.promise = undefined;
}
