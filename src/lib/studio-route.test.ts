import { expect, it } from "vitest";
import { studioHostRoute, studioRoute } from "./studio-route";

it("maps the asset entry route to the embedded studio while keeping the native project editor separate", () => {
    expect(studioRoute("/assets")).toMatchObject({ host: "/studio/assets", child: "/assets", module: "assets", fullscreen: false });
    expect(studioHostRoute("/assets")).toMatchObject({ child: "/assets" });
    expect(studioHostRoute("/studio/assets")).toMatchObject({ host: "/studio/assets", child: "/assets" });
    expect(studioHostRoute("/canvas/native123")).toBeNull();
});

it.each(["//example.com", "/login", "/admin", "/canvas/../admin", "/canvas/%2e%2e", "/assets?next=/admin"])("rejects unexpected navigation %s", (path) => {
    expect(studioRoute(path)).toBeNull();
});
