import { NextResponse } from "next/server";

import { getCurrentUser } from "@/next-lib/userData/session";
import { getAllTags, createTag } from "@/next-lib/userData/visibilityTags";

export const runtime = "nodejs";

export async function GET() {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  return NextResponse.json({ tags: getAllTags() });
}

export async function POST(request: Request) {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await request.json().catch(() => null);
  if (typeof body?.name !== "string") {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }

  try {
    const tag = createTag(body.name);
    return NextResponse.json({ tag });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed to create tag" }, { status: 400 });
  }
}
