import { NextResponse } from "next/server";

import { getCurrentUser } from "@/next-lib/userData/session";
import { renameTag, deleteTag } from "@/next-lib/userData/visibilityTags";

export const runtime = "nodejs";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  const body = await request.json().catch(() => null);
  if (typeof body?.name !== "string") {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }

  try {
    const tag = renameTag(id, body.name);
    return NextResponse.json({ tag });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed to rename tag" }, { status: 400 });
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  deleteTag(id);
  return NextResponse.json({ ok: true });
}
