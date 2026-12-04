export const maxDuration = 60;

import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { requireAuth } from "@/lib/authGuard";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { allowedRoles: ["mentor", "cm", "kam", "admin"] });
    if (errorResponse || !auth) return errorResponse!;
    const actor = auth.user;
    const db = await getDb();
    const resolvedParams = await params;
    const requestId = resolvedParams.id;

    if (!requestId) {
      return NextResponse.json({ success: false, message: "Missing request ID" }, { status: 400 });
    }

    const req = await db.get("SELECT * FROM handover_requests WHERE id = ?", requestId);
    
    if (!req) {
      return NextResponse.json({ success: false, message: "Request not found" }, { status: 404 });
    }

    if (actor.role === "mentor" && req.requestorId !== actor.reference_id && req.requestorId !== actor.id) {
      return NextResponse.json({ success: false, message: "Forbidden: You can only cancel your own requests." }, { status: 403 });
    }
    if (actor.role === "cm" && actor.college_id) {
      const mentor = await db.get("SELECT college_id FROM mentors WHERE id = ?", req.requestorId);
      if (mentor?.college_id && mentor.college_id !== actor.college_id) {
        return NextResponse.json({ success: false, message: "Forbidden: outside your campus scope." }, { status: 403 });
      }
    }

    if (req.status !== "pending") {
      return NextResponse.json({ success: false, message: "Only pending requests can be cancelled" }, { status: 400 });
    }

    await db.run("DELETE FROM handover_requests WHERE id = ?", requestId);

    return NextResponse.json({ success: true, message: "Request cancelled successfully" });
  } catch (error: any) {
    console.error("Failed to delete request:", error);
    return NextResponse.json(
      { success: false, message: "Failed to delete request", error: error.message },
      { status: 500 }
    );
  }
}
