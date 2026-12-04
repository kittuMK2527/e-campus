export const maxDuration = 60;

import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { canActOnCollege, StaleStateError } from "@/lib/requestScope";
import { requireAuth } from "@/lib/authGuard";
import { generateId } from "@/lib/id";
import { dispatchSystemNotification } from "@/lib/notifications";

export async function GET(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { allowedRoles: ["cm", "kam", "admin", "L and D", "mentor", "sme", "hr", "fee_manager", "program_ops"] });
    if (errorResponse || !auth) return errorResponse!;
    const user = auth.user;
    const db = await getDb();
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get("userId");
    const collegeId = searchParams.get("collegeId");
    const moduleType = searchParams.get("moduleType");
    const status = searchParams.get("status");

    let query = "SELECT * FROM approvals WHERE 1=1";
    const params: any[] = [];

    if (moduleType) {
      query += " AND module_type = ?";
      params.push(moduleType);
    }
    if (status) {
      query += " AND current_status = ?";
      params.push(status);
    }
    if (collegeId) {
      if (user.role !== "admin" && user.role !== "L and D" && user.role !== "program_ops") {
        const allowed = await canActOnCollege(db, user, collegeId);
        if (!allowed) {
          return NextResponse.json({ success: false, error: "Unauthorized college scope" }, { status: 403 });
        }
      }
      query += " AND college_id = ?";
      params.push(collegeId);
    } else if (user.role === "cm" || user.role === "mentor") {
      if (user.college_id) {
        query += " AND (college_id = ? OR requester_id = ? OR approver_id = ?)";
        params.push(user.college_id, user.id, user.id);
      } else {
        query += " AND (requester_id = ? OR approver_id = ?)";
        params.push(user.id, user.id);
      }
    } else if (user.role === "sme" || user.role === "hr" || user.role === "fee_manager") {
      query += " AND (requester_id = ? OR approver_id = ?)";
      params.push(user.id, user.id);
    }
    if (userId) {
      query += " AND (requester_id = ? OR approver_id = ?)";
      params.push(userId, userId);
    }

    query += " ORDER BY created_at DESC LIMIT 200";

    const rows = await db.all(query, ...params);
    return NextResponse.json({ success: true, approvals: rows });
  } catch (error: any) {
    console.error("GET /api/approvals error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch approvals" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, {
      allowedRoles: ["admin", "cm", "kam", "L and D", "mentor", "sme", "hr", "fee_manager", "program_ops"]
    });
    if (errorResponse || !auth) return errorResponse!;
    const user = auth.user;
    const db = await getDb();
    const body = await request.json();
    const { module_type, request_id, action_type, title, description, remarks, college_id } = body;

    if (!module_type || !(request_id || action_type || title)) {
      return NextResponse.json({ success: false, error: "Missing required fields" }, { status: 400 });
    }

    if (college_id) {
      const allowed = await canActOnCollege(db, user, college_id);
      if (!allowed) {
        return NextResponse.json({ success: false, error: "Unauthorized college scope" }, { status: 403 });
      }
    }

    const id = generateId("appr");
    const nowIso = new Date().toISOString();
    const resolvedRequestId = String(request_id || id);
    const resolvedRemarks = remarks || description || title || null;

    await db.run(
      `INSERT INTO approvals (id, module_type, request_id, requester_id, requester_name, current_status, remarks, college_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      [
        id,
        module_type,
        resolvedRequestId,
        user.id,
        user.name,
        resolvedRemarks,
        college_id || null,
        nowIso,
        nowIso
      ]
    );

    await dispatchSystemNotification(db, {
      roles: college_id ? ["cm"] : ["admin"],
      collegeId: college_id || undefined,
      title: `New Approval Request: ${title || module_type}`,
      message: `${user.name} requested approval for ${module_type}${action_type ? `: ${action_type}` : ""}.`,
      link: `/admin/approvals?id=${encodeURIComponent(id)}`,
      type: "info",
      domain: "approvals",
      action: "submitted",
      dedupeKey: `approval:${id}:submitted`,
      payload: { approvalId: id, collegeId: college_id || null }
    }).catch(() => {});

    return NextResponse.json({ success: true, id, message: "Approval request submitted successfully" });
  } catch (error: any) {
    if (error instanceof StaleStateError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 409 });
    }
    console.error("POST /api/approvals error:", error);
    return NextResponse.json({ success: false, error: "Failed to submit approval" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { allowedRoles: ["admin", "cm", "kam"] });
    if (errorResponse || !auth) return errorResponse!;
    const user = auth.user;
    const db = await getDb();
    const body = await request.json();
    const id = body.id || body.approval_id;
    const status = body.status;
    const decision_notes = body.decision_notes || body.remarks || body.rejection_reason;

    if (!id || !status || !["approved", "rejected"].includes(status)) {
      return NextResponse.json({ success: false, error: "Valid id and status ('approved' | 'rejected') are required" }, { status: 400 });
    }

    const existing = await db.get("SELECT * FROM approvals WHERE id = ?", [id]);
    if (!existing) {
      return NextResponse.json({ success: false, error: "Approval request not found" }, { status: 404 });
    }

    if (existing.college_id) {
      const allowed = await canActOnCollege(db, user, existing.college_id);
      if (!allowed) {
        return NextResponse.json({ success: false, error: "Unauthorized college scope" }, { status: 403 });
      }
    }

    const nowIso = new Date().toISOString();
    await db.run(
      `UPDATE approvals
       SET current_status = ?, remarks = ?, rejection_reason = ?, approver_id = ?, approver_name = ?, updated_at = ?, approved_at = ?
       WHERE id = ?`,
      [
        status,
        status === "approved" ? (decision_notes || existing.remarks || null) : (existing.remarks || null),
        status === "rejected" ? (decision_notes || null) : null,
        user.id,
        user.name,
        nowIso,
        status === "approved" ? nowIso : existing.approved_at || null,
        id
      ]
    );

    await dispatchSystemNotification(db, {
      userIds: [existing.requester_id].filter(Boolean),
      title: `Approval Request ${status === "approved" ? "Approved" : "Rejected"}`,
      message: `Your ${existing.module_type || "approval"} request was ${status} by ${user.name}.${decision_notes ? ` Note: ${decision_notes}` : ""}`,
      link: `/admin/approvals?id=${encodeURIComponent(id)}`,
      type: status === "approved" ? "success" : "warning",
      domain: "approvals",
      action: status,
      dedupeKey: `approval:${id}:${status}`,
      payload: { approvalId: id, status, collegeId: existing.college_id || null }
    }).catch(() => {});

    return NextResponse.json({ success: true, message: `Approval ${status} successfully` });
  } catch (error: any) {
    console.error("PATCH /api/approvals error:", error);
    return NextResponse.json({ success: false, error: "Failed to update approval" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  return PATCH(request);
}
