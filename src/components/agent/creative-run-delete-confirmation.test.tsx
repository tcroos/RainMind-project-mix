import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CreativeRunDeleteConfirmation } from "./creative-run-delete-confirmation";

describe("CreativeRunDeleteConfirmation", () => {
    it("只有删除时保持原样：标题、按钮与说明不变", () => {
        const html = renderToStaticMarkup(<CreativeRunDeleteConfirmation nodes={[{ title: "旧草稿", type: "text", ref: "n1" }]} onConfirm={vi.fn()} onCancel={vi.fn()} />);
        expect(html).toContain("确认删除画布节点");
        expect(html).toContain("确认删除 1 个节点");
        expect(html).toContain("不删除");
        expect(html).toContain('data-agent-destructive-kind="delete"');
        expect(html).not.toContain(">覆盖<");
    });

    it("覆盖用户自己的节点：逐个标出删除 / 覆盖，按钮按操作改写", () => {
        const html = renderToStaticMarkup(
            <CreativeRunDeleteConfirmation
                nodes={[
                    { title: "旧草稿", type: "text", ref: "n1" },
                    { title: "我的文案", type: "text", ref: "n2", action: "overwrite" },
                ]}
                message="将删除 1 个节点：「旧草稿」；将覆盖 1 个你自己的节点的内容：「我的文案」。"
                onConfirm={vi.fn()}
                onCancel={vi.fn()}
            />,
        );
        expect(html).toContain("确认删除并覆盖画布节点");
        expect(html).toContain('data-agent-node-action="overwrite"');
        expect(html).toContain('data-agent-node-action="delete"');
        expect(html).toContain(">覆盖<");
        expect(html).toContain("确认修改 2 个节点");
        expect(html).toContain("不修改");
        const onlyOverwrite = renderToStaticMarkup(<CreativeRunDeleteConfirmation nodes={[{ title: "我的文案", type: "text", action: "overwrite" }]} onConfirm={vi.fn()} onCancel={vi.fn()} />);
        expect(onlyOverwrite).toContain("确认覆盖你的节点内容");
        expect(onlyOverwrite).toContain("确认覆盖 1 个节点");
    });
});
