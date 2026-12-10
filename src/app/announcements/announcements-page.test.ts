import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("announcements page layout", () => {
  const read = (path: string) => readFile(resolve(process.cwd(), path), "utf8");

  it("uses the selected editorial timeline while preserving return context and pagination", async () => {
    const page = await read("src/app/announcements/page.tsx");
    expect(page).toContain("公告中心");
    expect(page).toContain("共 {announcementPage.total} 条公告");
    expect(page).toContain('aria-labelledby="notice-list-title"');
    expect(page).toContain("<ol");
    expect(page).toContain("<PublicPageReturn href={returnTo} />");
    expect(page).toContain('query.set("from", from)');
    expect(page).toContain("AnnouncementItem");
    expect(page).toContain("paginationWindow");
    expect(page).toContain("Math.min(requestedPage, totalPages)");
    expect(page).not.toContain("grid-cols-[minmax(0,0.8fr)_minmax(0,2fr)]");
  });

  it("collapses long announcements and exposes semantic server-formatted dates", async () => {
    const item = await read("src/app/announcements/announcement-item.tsx");
    expect(item).toContain("CLAMP_LENGTH");
    expect(item).toContain("line-clamp-3");
    expect(item).toContain("展开全文");
    expect(item).toContain("aria-expanded");
    expect(item).toContain("item.latest ?");
    expect(item).toContain("dateTime={item.dateTime}");
    const page = await read("src/app/announcements/page.tsx");
    expect(page).toContain('toLocaleTimeString("zh-CN"');
  });
});
