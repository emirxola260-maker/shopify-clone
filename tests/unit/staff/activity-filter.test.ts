import { describe, expect, it } from "vitest";
import { APP_FILTER_PREFIX, parseWhoFilter } from "@/server/modules/staff/activity-subjects";

/**
 * The activity log's "Made by" filter, at the seam where its two halves meet: the select builds the
 * option value, the page parses it back into the `where` clause, and nothing else stands between
 * them. The seam had no test and was broken in exactly the way an untested seam breaks — the prefix
 * lived in a `"use client"` module, so the server's `startsWith` compared against a client reference
 * instead of "app:", never took the app branch, and searched for a *user id* of `app:<title>`, which
 * matches nothing. These cases are the contract the page depends on.
 */

describe("the activity log's who filter", () => {
  it("reads an app's option value as a title, not as a user id", () => {
    expect(parseWhoFilter(`${APP_FILTER_PREFIX}Nightly Sync (Admin API)`)).toEqual({ appTitle: "Nightly Sync (Admin API)" });
    // the two halves are mutually exclusive: an event carries a user or an app, never both
    expect(parseWhoFilter(`${APP_FILTER_PREFIX}Online Store`).userId).toBeUndefined();
  });

  it("builds the value the select offers", () => {
    const title = "Campaigns";
    expect(parseWhoFilter(`${APP_FILTER_PREFIX}${title}`)).toEqual({ appTitle: title });
  });

  it("keeps a title's own punctuation, colons included", () => {
    expect(parseWhoFilter("app:Warehouse: North (Admin API)")).toEqual({ appTitle: "Warehouse: North (Admin API)" });
  });

  it("reads everything else as the staff half", () => {
    expect(parseWhoFilter("usr_1")).toEqual({ userId: "usr_1" });
    // the "system" bucket is a user-side value, and listActivity knows what it means
    expect(parseWhoFilter("system")).toEqual({ userId: "system" });
    expect(parseWhoFilter("  usr_1  ")).toEqual({ userId: "usr_1" });
  });

  it("filters by nothing when nothing was asked for", () => {
    expect(parseWhoFilter(undefined)).toEqual({});
    expect(parseWhoFilter(null)).toEqual({});
    expect(parseWhoFilter("")).toEqual({});
    expect(parseWhoFilter("   ")).toEqual({});
    // an app filter with no title names no app: show everything rather than nothing
    expect(parseWhoFilter(APP_FILTER_PREFIX)).toEqual({});
  });
});
