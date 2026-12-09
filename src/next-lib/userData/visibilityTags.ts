import path from "path";
import crypto from "crypto";

import { getUserDataDir } from "./publicationsConfig";
import { readJsonFile, writeJsonFileAtomic } from "./jsonStore";

// CLAUDE-ADDED: Discord-role-style access control -- an admin creates named tags, assigns one or
// more to a user (UserRecord.tagIds), and assigns one or more to a series or an individual book
// (restriction can target either, not just series, since a standalone book has no series to tag).
// A series/book with no tags assigned stays visible to everyone (today's behavior, completely
// unchanged for existing libraries) -- only items an admin has explicitly tagged become
// restricted, and then only to users holding at least one matching tag (any-of, not all-of).
// Two separate, independent stores: the tag roster itself (visibilityTags.json) and which
// series/books carry which tags (visibilityAssignments.json) -- deleting a tag only removes it
// from the roster, it deliberately does NOT cascade into every assignment that referenced it (see
// deleteTag below), so this never needs to touch/rewrite the books list or any other user's data.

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

/** True if a user holding [userTagIds] should see an item whose own visibility tags are
 *  [itemTagIds] -- no tags at all means unrestricted/visible to everyone; any tag present means at
 *  least one must be held (any-of match, not all-of, same as Discord roles granting access to a
 *  channel). */
export function isVisibleToUser(itemTagIds: string[] | undefined, userTagIds: string[] | undefined): boolean {
  if (!itemTagIds || itemTagIds.length === 0) return true;
  if (!userTagIds || userTagIds.length === 0) return false;
  return itemTagIds.some((id) => userTagIds.includes(id));
}
