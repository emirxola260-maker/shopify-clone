import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { BLOG_COMMENT_POLICIES } from "@/lib/schemas/content";
import { getBlog, listBlogs, saveBlog } from "@/server/modules/content";
import { createTestStore } from "../support/fixtures";

/**
 * The half of the blog comment setting that is honest: the admin offers only CLOSED, because no
 * comment is ever collected or shown, while `Blog.commentPolicy` keeps all three values and a row
 * holding one of the other two survives every save the admin makes.
 *
 * That round trip is the whole point of withdrawing the option rather than dropping the column: the
 * day comments are built, a merchant who chose MODERATED before still has MODERATED.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Blog comments");
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("what the blog form offers", () => {
  it("is one policy: comments are off", () => {
    expect(BLOG_COMMENT_POLICIES).toEqual([{ value: "CLOSED", label: "Comments are off" }]);
  });
});

describe("a blog whose row holds a policy the form no longer offers", () => {
  it("keeps it through a save that changes something else", async () => {
    const created = await saveBlog(storeId(), null, { title: "News", handle: "news" });
    expect(created.commentPolicy).toBe("CLOSED");

    // written before the option was withdrawn — the form has no way to produce this today
    await db.blog.update({ where: { id: created.id }, data: { commentPolicy: "MODERATED" } });
    expect((await listBlogs(storeId())).find((b) => b.id === created.id)!.commentPolicy).toBe("MODERATED");

    // the dialog sends back the policy it was given, whatever it is, exactly as the manager does
    const saved = await saveBlog(storeId(), created.id, { title: "Journal", handle: "news", commentPolicy: "MODERATED" });
    expect(saved.title).toBe("Journal");
    expect(saved.commentPolicy).toBe("MODERATED");
    expect((await getBlog(storeId(), created.id))!.commentPolicy).toBe("MODERATED");
  });
});
