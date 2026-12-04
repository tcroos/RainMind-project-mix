"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/** 与 happyhorse 一致：外层横向 flex，内层等宽纵向列，卡片按最短列优先分配。 */
function useColumnCount() {
    const [count, setCount] = useState(() => (typeof window === "undefined" ? 5 : window.innerWidth >= 1280 ? 5 : window.innerWidth >= 768 ? 3 : 2));
    useEffect(() => {
        const update = () => setCount(window.innerWidth >= 1280 ? 5 : window.innerWidth >= 768 ? 3 : 2);
        update();
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, []);
    return count;
}

export type ColumnMasonryItem = { key: string; ratio: number; node: ReactNode };

export function ColumnMasonry({ items, className, ariaLabel }: { items: ColumnMasonryItem[]; className?: string; ariaLabel: string }) {
    const count = useColumnCount();
    const columns = useMemo(() => {
        const buckets: ColumnMasonryItem[][] = Array.from({ length: count }, () => []);
        const heights = Array.from({ length: count }, () => 0);
        items.forEach((item) => {
            let target = 0;
            for (let index = 1; index < count; index += 1) if (heights[index] < heights[target]) target = index;
            buckets[target].push(item);
            heights[target] += 1 / Math.max(0.2, item.ratio);
        });
        return buckets;
    }, [items, count]);

    return (
        <div className={cn("flex min-w-0 gap-1", className)} aria-label={ariaLabel} role="list">
            {columns.map((column, index) => (
                <div key={index} className="flex min-w-0 flex-1 flex-col gap-1" role="presentation">
                    {column.map((item) => (
                        <div key={item.key} className="min-w-0" role="listitem">
                            {item.node}
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}
