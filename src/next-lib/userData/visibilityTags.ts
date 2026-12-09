import path from "path";
import crypto from "crypto";

import { getUserDataDir } from "./publicationsConfig";
import { readJsonFile, writeJsonFileAtomic } from "./jsonStore";

// CLAUDE-ADDED: Per-user library scoping -- an admin creates named tags, assigns one or more to a
// user (UserRecord.tagIds), and assigns one or more to a series or an individual book (either can
// be tagged, not just series, since a standalone book has no series to tag). The tags scope the
// *user*, not the item:
//
//   - A user with no tags sees the entire library, tagged items included. This is the default and
//     the behavior every existing users.json entry keeps without being touched.
//   - A user with one or more tags sees only series/books carrying at least one of those same tags
//     (any-of, not all-of). Everything else -- including untagged items -- is hidden from them.
//   - Admins bypass the whole thing and always see the full library (see /api/books).
//
// So a tag is a whitelist from the restricted user's side, and assigning tags to content is how
// you let a tagged user reach it. Note this is the inverse of a Discord-style role gate, where an
// untagged item is public and a tag locks it down: here an untagged item is what a *scoped* user
// cannot reach.
//
// Two separate, independent stores: the tag roster itself (visibilityTags.json) and which
// series/books carry which tags (visibilityAssignments.json) -- deleting a tag only removes it
// from the roster, it deliberately does NOT cascade into every assignment that referenced it (see
// deleteTag below), so this never needs to touch/rewrite the books list or any other user's data.
// User-held tag ids are reconciled against the live roster on read instead, which is what keeps a
// deleted tag from silently blanking a user's library -- see effectiveUserTagIds.

export interface VisibilityTag {
  id: string;
  name: string;
  createdAt: number;
}

export interface VisibilityAssignments {
  // Keyed by seriesVisibilityKey/bookVisibilityKey -- value is the list of tag ids restricting it.
  [targetKey: string]: string[];
}

function getTagsPath(): string {
  return path.join(getUserDataDir(), "visibilityTags.json");
}

function getAssignmentsPath(): string {
  return path.join(getUserDataDir(), "visibilityAssignments.json");
}

export function getAllTags(): VisibilityTag[] {
  return readJsonFile<VisibilityTag[]>(getTagsPath()) ?? [];
}

export function createTag(name: string): VisibilityTag {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Tag name can't be empty");

  const tags = getAllTags();
  if (tags.some((t) => t.name.toLowerCase() === trimmed.toLowerCase())) {
    throw new Error("A tag with this name already exists");
  }

  const tag: VisibilityTag = { id: crypto.randomUUID(), name: trimmed, createdAt: Date.now() };
  writeJsonFileAtomic(getTagsPath(), [...tags, tag]);
  return tag;
}

export function renameTag(id: string, name: string): VisibilityTag {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Tag name can't be empty");

  const tags = getAllTags();
  const tag = tags.find((t) => t.id === id);
  if (!tag) throw new Error("Tag not found");
  if (tags.some((t) => t.id !== id && t.name.toLowerCase() === trimmed.toLowerCase())) {
    throw new Error("A tag with this name already exists");
  }

  tag.name = trimmed;
  writeJsonFileAtomic(getTagsPath(), tags);
  return tag;
}

/** Removes the tag from the roster only -- any user.tagIds or assignment entry that referenced it
 *  is left exactly as-is (see this file's own top comment). It simply stops matching anything. */
export function deleteTag(id: string): void {
  const tags = getAllTags().filter((t) => t.id !== id);
  writeJsonFileAtomic(getTagsPath(), tags);
}

export function getAssignments(): VisibilityAssignments {
  return readJsonFile<VisibilityAssignments>(getAssignmentsPath()) ?? {};
}

export function getAssignmentFor(targetKey: string): string[] {
  return getAssignments()[targetKey] ?? [];
}

/** Replaces the full tag list for one series/book. An empty list removes the entry entirely
 *  (back to unrestricted) rather than leaving a stale empty array around. */
export function setAssignment(targetKey: string, tagIds: string[]): void {
  const assignments = getAssignments();
  if (tagIds.length === 0) {
    delete assignments[targetKey];
  } else {
    assignments[targetKey] = tagIds;
  }
  writeJsonFileAtomic(getAssignmentsPath(), assignments);
}

/** Mirrors the website's own seriesKey (StatefulSeriesView.tsx) / the Android app's seriesKey --
 *  same `${name}::${audiobook|ebook}` format, so a tag assigned here lines up with however the
 *  rest of the app already groups books into series slots. Duplicated rather than imported since
 *  that copy lives in a "use client" component file this server-only module shouldn't pull in. */
export function seriesVisibilityKey(name: string, isAudiobook: boolean): string {
  return `series:${name}::${isAudiobook ? "audiobook" : "ebook"}`;
}

export function bookVisibilityKey(manifestUrl: string): string {
  return `book:${manifestUrl}`;
}

/** Drops any tag id a user still carries that no longer exists in the roster, so [isVisibleToUser]
 *  only ever sees live tags. This matters because [deleteTag] deliberately doesn't cascade: a user
 *  whose only tag was deleted would otherwise still count as scoped, match nothing, and find their
 *  whole library empty. Reconciling here means a deleted tag correctly drops them back to the
 *  unscoped "sees everything" default without rewriting users.json. Always run a user's tagIds
 *  through this before handing them to [isVisibleToUser]. */
export function effectiveUserTagIds(userTagIds: string[] | undefined): string[] {
  if (!userTagIds || userTagIds.length === 0) return [];
  const liveTagIds = new Set(getAllTags().map((t) => t.id));
  return userTagIds.filter((id) => liveTagIds.has(id));
}

/** True if a user holding [userTagIds] (already reconciled through [effectiveUserTagIds]) should
 *  see an item whose own visibility tags are [itemTagIds]. A user with no tags is unscoped and
 *  sees everything; a user with tags sees only items sharing at least one of them (any-of match,
 *  not all-of), which means an untagged item is hidden from them. See this file's top comment for
 *  why it's oriented this way round. */
export function isVisibleToUser(itemTagIds: string[] | undefined, userTagIds: string[] | undefined): boolean {
  if (!userTagIds || userTagIds.length === 0) return true;
  if (!itemTagIds || itemTagIds.length === 0) return false;
  return itemTagIds.some((id) => userTagIds.includes(id));
}
