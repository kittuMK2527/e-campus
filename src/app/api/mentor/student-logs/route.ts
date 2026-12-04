export const maxDuration = 30;
export const dynamic = "force-dynamic";
export const revalidate = 0;

import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { requireAuth } from "@/lib/authGuard";
import { ensureMigration } from "@/lib/migrations";
import { generateId } from "@/lib/id";
import { getInstitutionDateStr } from "@/lib/localDate";
import { canActOnCollege } from "@/lib/requestScope";

// GET /api/mentor/student-logs?mentorId=...&studentId=...&collegeId=...&category=...
export async function GET(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, {
      allowedRoles: ["admin", "cm", "kam", "L and D", "hr", "program_ops", "mentor", "sme", "student"]
    });
    if (errorResponse || !auth) return errorResponse!;
    const user = auth.user;

    await ensureMigration("student_concerns_log_table");
    const db = await getDb();

    const { searchParams } = new URL(request.url);
    const mentorId = (searchParams.get("mentorId") || "").trim();
    let studentId = (searchParams.get("studentId") || "").trim();
    let collegeId = (searchParams.get("collegeId") || "").trim();
    const classGroup = (searchParams.get("classGroup") || "").trim();
    const category = (searchParams.get("category") || "").trim();

    if (user.role === "student") {
      studentId = user.reference_id || user.id;
    } else if ((user.role === "cm" || user.role === "mentor") && user.college_id) {
      if (collegeId && collegeId !== "all" && collegeId !== user.college_id) {
        return NextResponse.json({ success: false, message: "Forbidden: outside your campus scope" }, { status: 403 });
      }
      collegeId = user.college_id;
    } else if (user.role === "kam" && collegeId && collegeId !== "all") {
      const allowed = await canActOnCollege(db, user, collegeId);
      if (!allowed) {
        return NextResponse.json({ success: false, message: "Forbidden: outside your assigned portfolio" }, { status: 403 });
      }
    }

    let sql = `
      SELECT id, college_id, mentor_id, mentor_name, student_id, student_name,
             student_reg_no, department, class_group, subject, category, title,
             details, metrics_json, status, created_at, updated_at
      FROM student_concerns_log
      WHERE 1=1
    `;
    const params: any[] = [];

    if (collegeId && collegeId !== "all") {
      sql += ` AND college_id = ?`;
      params.push(collegeId);
    }
    if (mentorId) {
      sql += ` AND mentor_id = ?`;
      params.push(mentorId);
    }
    if (studentId) {
      sql += ` AND student_id = ?`;
      params.push(studentId);
    }
    if (classGroup) {
      sql += ` AND LOWER(class_group) = LOWER(?)`;
      params.push(classGroup);
    }
    if (category && category !== "all") {
      sql += ` AND category = ?`;
      params.push(category);
    }

    sql += ` ORDER BY created_at DESC LIMIT 300`;

    const logs = await db.all(sql, params);
    return NextResponse.json({ success: true, logs: logs || [] });
  } catch (error: any) {
    console.error("GET /api/mentor/student-logs error:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// POST /api/mentor/student-logs
export async function POST(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { checkCsrf: true, allowedRoles: ["mentor", "cm", "kam", "admin"] });
    if (errorResponse) return errorResponse;

    await ensureMigration("student_concerns_log_table");
    const db = await getDb();

    const body = await request.json();
    const {
      college_id,
      mentor_id,
      mentor_name,
      student_id,
      student_name,
      student_reg_no,
      department,
      class_group,
      subject,
      category,
      title,
      details,
      metrics
    } = body;

    if (!student_id || !title || !category) {
      return NextResponse.json(
        { success: false, message: "student_id, category, and title are required" },
        { status: 400 }
      );
    }

    const userRole = (auth?.user?.role || "mentor").toLowerCase();
    const defaultAuthor = userRole === "cm" ? "Campus Manager" : userRole === "kam" ? "Key Account Manager" : "Course Mentor";
    const resolvedMentorId = mentor_id || auth?.user?.id || auth?.user?.reference_id || userRole;
    const resolvedMentorName = mentor_name || (auth?.user?.name ? `${auth.user.name} (${userRole.toUpperCase()})` : defaultAuthor);
    const id = generateId("scl");
    const metricsJson = metrics ? JSON.stringify(metrics) : null;
    const initialStatus = body.status || "active";

    // 1. Insert into student_concerns_log
    await db.run(
      `INSERT INTO student_concerns_log (
        id, college_id, mentor_id, mentor_name, student_id, student_name,
        student_reg_no, department, class_group, subject, category, title,
        details, metrics_json, status, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )`,
      [
        id,
        college_id || auth?.user?.college_id || "",
        resolvedMentorId,
        resolvedMentorName,
        student_id,
        student_name || "Student",
        student_reg_no || "",
        department || "",
        class_group || "",
        subject || "",
        category,
        title,
        details || "",
        metricsJson,
        initialStatus
      ]
    );

    // 2. Backward compatibility: if category is 'achievement', optionally record in student_achievements
    if (category === "achievement" && college_id) {
      try {
        await ensureMigration("student_achievements_table");
        const achId = generateId("ach");
        const dateStr = getInstitutionDateStr(new Date());
        await db.run(
          `INSERT INTO student_achievements (
            id, college_id, title, description, achievement_type, date_str, student_ids, proof_url, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
          [
            achId,
            college_id,
            title,
            details || "",
            metrics?.achievementType || "Academic/Coding",
            metrics?.achievementDate || dateStr,
            JSON.stringify([student_id]),
            metrics?.certUrl || metrics?.proofUrl || ""
          ]
        );
      } catch (err: any) {
        console.warn("Auto-sync to student_achievements note:", err?.message);
      }
    }

    return NextResponse.json({
      success: true,
      message: "Student log recorded successfully",
      id
    });
  } catch (error: any) {
    console.error("POST /api/mentor/student-logs error:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// PUT /api/mentor/student-logs
export async function PUT(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { checkCsrf: true, allowedRoles: ["cm", "kam", "admin", "mentor"] });
    if (errorResponse) return errorResponse;

    await ensureMigration("student_concerns_log_table");
    const db = await getDb();

    const body = await request.json();
    const { id, title, details, category, metrics, status } = body;

    if (!id) {
      return NextResponse.json({ success: false, message: "id is required" }, { status: 400 });
    }

    const existing = await db.get("SELECT * FROM student_concerns_log WHERE id = ?", [id]);
    if (!existing) {
      return NextResponse.json({ success: false, message: "Student log not found" }, { status: 404 });
    }
    if (existing.college_id && auth?.user) {
      const allowed = await canActOnCollege(db, auth.user, existing.college_id);
      if (!allowed) {
        return NextResponse.json({ success: false, message: "Forbidden: outside your campus scope" }, { status: 403 });
      }
    }

    const updatedTitle = title !== undefined ? title.trim() : existing.title;
    const updatedDetails = details !== undefined ? details.trim() : existing.details;
    const updatedCategory = category || existing.category;
    const updatedStatus = status || existing.status || "active";
    const updatedMetricsJson = metrics !== undefined ? (metrics ? JSON.stringify(metrics) : null) : existing.metrics_json;

    await db.run(
      `UPDATE student_concerns_log
       SET title = ?, details = ?, category = ?, metrics_json = ?, status = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [updatedTitle, updatedDetails, updatedCategory, updatedMetricsJson, updatedStatus, id]
    );

    // If updated as achievement, sync with student_achievements
    if (updatedCategory === "achievement" && existing.college_id) {
      try {
        await ensureMigration("student_achievements_table");
        const existingAch = await db.get(
          "SELECT id FROM student_achievements WHERE college_id = ? AND title = ? LIMIT 1",
          [existing.college_id, existing.title]
        );
        if (existingAch) {
          await db.run(
            `UPDATE student_achievements
             SET title = ?, description = ?, achievement_type = ?, proof_url = ?
             WHERE id = ?`,
            [
              updatedTitle,
              updatedDetails,
              metrics?.achievementType || "Academic/Coding",
              metrics?.proofUrl || metrics?.certUrl || "",
              existingAch.id
            ]
          );
        }
      } catch (err: any) {
        console.warn("Achievement sync update note:", err?.message);
      }
    }

    return NextResponse.json({
      success: true,
      message: "Student concern updated successfully",
      log: {
        id,
        title: updatedTitle,
        details: updatedDetails,
        category: updatedCategory,
        status: updatedStatus
      }
    });
  } catch (error: any) {
    console.error("PUT /api/mentor/student-logs error:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// DELETE /api/mentor/student-logs?id=...
export async function DELETE(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { checkCsrf: true, allowedRoles: ["mentor", "cm", "kam", "admin"] });
    if (errorResponse) return errorResponse;

    const db = await getDb();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ success: false, message: "id is required" }, { status: 400 });
    }

    const existing = await db.get("SELECT college_id FROM student_concerns_log WHERE id = ?", [id]);
    if (existing?.college_id && auth?.user) {
      const allowed = await canActOnCollege(db, auth.user, existing.college_id);
      if (!allowed) {
        return NextResponse.json({ success: false, message: "Forbidden: outside your campus scope" }, { status: 403 });
      }
    }

    await db.run("DELETE FROM student_concerns_log WHERE id = ?", [id]);
    return NextResponse.json({ success: true, message: "Log removed successfully" });
  } catch (error: any) {
    console.error("DELETE /api/mentor/student-logs error:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
