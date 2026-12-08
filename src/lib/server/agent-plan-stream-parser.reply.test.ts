import { describe, expect, it } from "vitest";

import { createJsonStringFieldStreamer } from "./agent-plan-stream-parser";

/** 把 json 按给定大小切块推入，返回每次输出与最终文本。 */
function stream(json: string, size: number, field = "reply") {
    const deltas: string[] = [];
    const streamer = createJsonStringFieldStreamer(field, (delta) => deltas.push(delta));
    for (let index = 0; index < json.length; index += size) streamer.push(json.slice(index, index + size));
    return { deltas, text: streamer.text(), finished: streamer.finished() };
}

const sample = { intent: "generation", decisions: [{ reply: "嵌套的不算" }], reply: "好的！我会做 3 张\n「海报」，带 \"引号\" 和 \\ 反斜杠 \t 制表符 😀 与 é。", deliverables: [{ title: "主视觉" }] };

describe("计划 JSON 的 reply 字段流式输出", () => {
    it.each([1, 2, 3, 5, 7, 64, 10_000])("任意切块（%i 字符一块）都得到与 JSON.parse 相同的文本", (size) => {
        const json = JSON.stringify(sample);
        const result = stream(json, size);
        expect(result.text).toBe(sample.reply);
        expect(result.deltas.join("")).toBe(sample.reply);
        expect(result.finished).toBe(true);
    });

    it("\\uXXXX 转义与代理对跨块拼接，不会输出半个代理对", () => {
        const json = '{"reply":"A\\ud83d\\ude00B\\u4f60\\u597d"}';
        for (let size = 1; size <= json.length; size += 1) {
            const result = stream(json, size);
            expect(result.text).toBe("A😀B你好");
            for (const delta of result.deltas) {
                const last = delta.charCodeAt(delta.length - 1);
                expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
            }
        }
    });

    it("原样的代理对字符在块边界被切开时也不输出半个", () => {
        const json = JSON.stringify({ reply: "😀😀" });
        // JS 字符串切片按 UTF-16 码元：size=1 时 😀 被切成两半
        const result = stream(json, 1);
        expect(result.text).toBe("😀😀");
        result.deltas.forEach((delta) => expect(/[\ud800-\udbff]$/u.test(delta)).toBe(false));
    });

    it("只认根对象的直接字段；字段值不是字符串时什么都不输出", () => {
        expect(stream('{"a":{"reply":"x"},"b":["reply","y"]}', 3).text).toBe("");
        expect(stream('{"reply":null,"x":"reply"}', 2).text).toBe("");
        expect(stream('{"reply":{"reply":"z"}}', 2).text).toBe("");
    });

    it("键名里有转义也能识别；字段结束后不再输出", () => {
        const result = stream('{"re\\u0070ly":"hi","after":"no"}', 4);
        expect(result.text).toBe("hi");
        expect(result.finished).toBe(true);
    });

    it("字段值还没写完时 finished=false，已输出的部分可见", () => {
        const result = stream('{"intent":"x","reply":"正在写', 3);
        expect(result.text).toBe("正在写");
        expect(result.finished).toBe(false);
    });

    it("JSON 前有杂质（如代码围栏）时从第一个 { 开始解析", () => {
        expect(stream('```json\n{"reply":"ok"}\n```', 5).text).toBe("ok");
    });

    it("其他字段名", () => {
        expect(stream('{"reply":"a","summary":"b"}', 2, "summary").text).toBe("b");
    });
});
