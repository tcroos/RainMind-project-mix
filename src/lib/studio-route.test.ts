import { expect, it } from "vitest";
import { studioHostRoute, studioRoute } from "./studio-route";

it("maps list and editor routes without confusing native and embedded project IDs", () => {
    expect(studioRoute("/canvas")).toMatchObject({ child: "/canvases", fullscreen: false });
    expect(studioRoute("/studio/canvas/abc123")).toMatchObject({ host: "/studio/canvas/abc123", child: "/canvas/abc123", fullscreen: true });
    expect(studioRoute("/studio/marketing")).toMatchObject({ child: "/marketing", fullscreen: false });
    expect(studioHostRoute("/canvas/native123")).toBeNull();
});

it.each(["//example.com", "/login", "/admin", "/canvas/../admin", "/canvas/%2e%2e", "/assets?next=/admin"])("rejects unexpected navigation %s", (path) => {
    expect(studioRoute(path)).toBeNull();
});
