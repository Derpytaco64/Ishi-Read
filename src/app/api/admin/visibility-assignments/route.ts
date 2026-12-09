import { NextResponse } from "next/server";

import { getCurrentUser } from "@/next-lib/userData/session";
import { getAssignments, setAssignment } from "@/next-lib/userData/visibilityTags";

export const runtime = "nodejs";

export async function GET() {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  return NextResponse.json({ assignments: getAssignments() });
}

export async function POST(request: Request) {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await request.json().catch(() => null);
  if (typeof body?.targetKey !== "string" || !body.targetKey) {
    return NextResponse.json({ error: "targetKey is required" }, { status: 400 });
  }
  if (!Array.isArray(body.tagIds) || !body.tagIds.every((t: unknown) => typeof t === "string")) {
    return NextResponse.json({ error: "tagIds must be an array of strings" }, { status: 400 });
  }

  setAssignment(body.targetKey, body.tagIds);
  return NextResponse.json({ ok: true });
}
