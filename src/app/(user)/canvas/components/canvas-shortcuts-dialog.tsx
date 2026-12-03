"use client";

import { Modal } from "antd";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

/* 快捷键说明弹窗。原先是画布顶栏右下角的入口，现在由底部工具栏触发，
 * 所以从 canvas-top-bar 里抽出来独立管理。 */
export function CanvasShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <Modal title="快捷键" open={open} onCancel={onClose} footer={null} centered width={640}>
            <div className="max-h-[min(72vh,620px)] space-y-0.5 overflow-y-auto border-t pt-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                <Shortcut keys={["拖动空白处"]} value="框选多个节点（小手模式下为平移）" theme={theme} />
                <Shortcut keys={["Shift / Ctrl / Cmd", "点击"]} value="追加 / 取消选择节点" theme={theme} />
                <Shortcut keys={["空格", "拖动"]} value="平移视图（也可按住鼠标中键拖动，按在节点上也一样）" theme={theme} />
                <Shortcut keys={["触控板双指滑动"]} value="平移视图（上下左右）" theme={theme} />
                <Shortcut keys={["鼠标滚轮"]} value="以指针为中心缩放" theme={theme} />
                <Shortcut keys={["Shift", "鼠标滚轮"]} value="左右平移视图" theme={theme} />
                <Shortcut keys={["双指捏合 / Ctrl / Cmd", "滚轮"]} value="以指针为中心缩放" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "+ / −"]} value="放大 / 缩小一档" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "0"]} value="缩放到 100%" theme={theme} />
                <Shortcut keys={["缩放滑杆"]} value="精确调整缩放（2%–500%）" theme={theme} />
                <Shortcut keys={["Tab / Shift", "Tab"]} value="在画布上：按位置（从上到下、从左到右）逐个选中节点" theme={theme} />
                <Shortcut keys={["方向键"]} value="选中节点时：移动 8px（按住 Shift 移动 40px）" theme={theme} />
                <Shortcut keys={["单击节点"]} value="选中节点（焦点留在画布）" theme={theme} />
                <Shortcut keys={["Enter"]} value="编辑选中节点：文字节点编辑内容，其它节点输入提示词" theme={theme} />
                <Shortcut keys={["双击节点"]} value="编辑文字 / 打开图片详情 / 输入提示词" theme={theme} />
                <Shortcut keys={["F2"]} value="重命名选中的节点" theme={theme} />
                <Shortcut keys={["双击节点名 / 组名"]} value="重命名节点或组（Enter 确认，Esc 取消）" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "F"]} value="在画布内搜索节点名和提示词（Enter / ↓ 下一个，Shift+Enter / ↑ 上一个）" theme={theme} />
                <Shortcut keys={["Shift", "1"]} value="缩放到全部内容" theme={theme} />
                <Shortcut keys={["Shift", "2"]} value="缩放到选中节点" theme={theme} />
                <Shortcut keys={["Shift", "0"]} value="缩放到 100%（也可点击缩放百分比）" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "A"]} value="全选节点" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "C / V"]} value="复制 / 粘贴节点，或粘贴剪切板文本/图片" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "D"]} value="创建选中节点的副本" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "G"]} value="把选中节点编为一组" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "Shift", "G"]} value="解除选中节点所在的组" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "Z"]} value="撤销" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "Shift", "Z"]} value="重做" theme={theme} />
                <Shortcut keys={["Ctrl / Cmd", "Y"]} value="重做" theme={theme} />
                <Shortcut keys={["Delete / Backspace"]} value="删除选中（可在提示里撤销）" theme={theme} />
                <Shortcut keys={["Esc"]} value="输入框中：退出输入、保留选中；画布上：取消选择并关闭浮层" theme={theme} />
                <Shortcut keys={["拖入图片/视频/音频"]} value="上传到画布" theme={theme} />
            </div>
        </Modal>
    );
}

function Shortcut({ keys, value, theme }: { keys: string[]; value: string; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(120px,190px)] items-start gap-4 rounded-lg px-1.5 py-1.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1">
                {keys.map((key, index) => (
                    <span key={`${key}-${index}`} className="flex items-center gap-1">
                        {index ? <span className="text-xs opacity-35">+</span> : null}
                        <kbd
                            className="min-w-9 rounded-md border px-2 py-1 text-center text-xs font-medium leading-4 shadow-[inset_0_-1px_0_rgba(0,0,0,.08),0_1px_2px_rgba(0,0,0,.06)]"
                            style={{ borderColor: theme.toolbar.border, background: theme.toolbar.itemHover, color: theme.toolbar.item }}
                        >
                            {key}
                        </kbd>
                    </span>
                ))}
            </span>
            <span className="text-left text-xs leading-5" style={{ color: theme.node.muted }}>
                {value}
            </span>
        </div>
    );
}
