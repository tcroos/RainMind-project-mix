import { expect, it } from "vitest";

import { workspaceReferrerPath, workspaceReturnPath } from "./workspace-return";

it("only accepts known local workspace paths for the return button", () => {
    expect(workspaceReturnPath("/studio/marketing")).toBe("/studio/marketing");
    expect(workspaceReturnPath(["/studio/drama/project-1", "/"])).toBe("/studio/drama/project-1");
    expect(workspaceReturnPath("/")).toBe("/");
    for (const path of ["//example.com", "/\\example.com", "https://example.com/create", "/announcements", "/partner", "/create/../login"]) {
        expect(workspaceReturnPath(path)).toBeUndefined();
    }
    expect(workspaceReferrerPath("http://localhost:3100/studio/drama", "localhost:3100")).toBe("/studio/drama");
    expect(workspaceReferrerPath("https://example.com/create", "localhost:3100")).toBeUndefined();
});
