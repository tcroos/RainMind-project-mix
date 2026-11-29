"use client";

import { useEffect, useState } from "react";

/**
 * 顶部公告栏的活动倒计时（参照即梦 / Lovart 的数字块）。
 * 目标时间来自后端公告的 endsAt（后台「结束时间」输入），不再是前端写死的 10 小时。
 * 格式 天:时:分:秒，每个数字单独一块粉底白字（参考设计：00:00:30:31）。
 */
function split(ms: number) {
    const total = Math.max(0, Math.floor(ms / 1000));
    return [Math.floor(total / 86400), Math.floor((total % 86400) / 3600), Math.floor((total % 3600) / 60), total % 60].map((part) => String(part).padStart(2, "0"));
}

export function AnnouncementCountdown({ endsAt }: { endsAt: string }) {
    const [parts, setParts] = useState<string[]>(() => split(Math.max(0, Date.parse(endsAt) - Date.now())));

    useEffect(() => {
        const target = Date.parse(endsAt);
        const tick = () => setParts(split(Number.isFinite(target) ? target - Date.now() : 0));
        tick();
        const timer = window.setInterval(tick, 1000);
        return () => window.clearInterval(timer);
    }, [endsAt]);

    return (
        <span className="announcement-countdown" aria-label="活动剩余时间">
            {parts.map((part, groupIndex) => (
                <span key={groupIndex} className="contents">
                    {groupIndex > 0 ? <span className="announcement-countdown-colon">:</span> : null}
                    {part.split("").map((digit, digitIndex) => (
                        <span key={digitIndex} className="announcement-countdown-digit">
                            {digit}
                        </span>
                    ))}
                </span>
            ))}
        </span>
    );
}
