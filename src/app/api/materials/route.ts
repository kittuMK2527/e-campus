export const maxDuration = 60;

import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { requireAuth } from "@/lib/authGuard";
import { canActOnCollege } from "@/lib/requestScope";
import { generateId } from "@/lib/id";

export async function GET(request: Request) {
  try {
    const { errorResponse } = await requireAuth(request);
    if (errorResponse) return errorResponse;
    const db = await getDb();
    const { searchParams } = new URL(request.url);
    const subject = searchParams.get("subject");
    const unit = searchParams.get("unit");
    const classGroup = searchParams.get("classGroup");
    const collegeId = searchParams.get("collegeId");

    let query = "SELECT * FROM subject_materials WHERE 1=1";
    const params: any[] = [];

    if (subject) {
      query += " AND (LOWER(subject) = LOWER(?) OR LOWER(subject) LIKE LOWER(?))";
      params.push(subject.trim(), `%${subject.trim()}%`);
    }

    if (unit && unit !== "all") {
      const unitNum = parseInt(unit, 10);
      if (!isNaN(unitNum)) {
        query += " AND unit_number = ?";
        params.push(unitNum);
      }
    }

    if (classGroup) {
      query += " AND (class_group IS NULL OR class_group = ? OR class_group = '')";
      params.push(classGroup);
    }

    if (collegeId) {
      query += " AND (college_id IS NULL OR college_id = '' OR LOWER(college_id) = LOWER(?))";
      params.push(collegeId);
    }

    query += " ORDER BY unit_number ASC, created_at DESC";

    const materials = await db.all(query, ...params);
    return NextResponse.json({ success: true, materials });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { allowedRoles: ["mentor", "cm", "admin"] });
    if (errorResponse || !auth) return errorResponse!;
    const db = await getDb();
    const body = await request.json();
    const {
      id,
      subject,
      unit_number,
      title,
      description,
      material_type,
      file_url,
      external_url,
      file_size,
      uploaded_by,
      mentor_id,
      class_group,
      college_id
    } = body;

    if (!subject || !title || !unit_number) {
      return NextResponse.json(
        { success: false, message: "Subject, title, and unit number are required" },
        { status: 400 }
      );
    }

    const effectiveCollegeId = college_id || auth.user.college_id || null;
    if (!(await canActOnCollege(db, auth.user, effectiveCollegeId))) {
      return NextResponse.json(
        { success: false, error: "You can only manage materials for your own campus." },
        { status: 403 }
      );
    }
    if (id) {
      const existing = await db.get("SELECT college_id FROM subject_materials WHERE id = ?", [id]);
      if (existing && !(await canActOnCollege(db, auth.user, existing.college_id))) {
        return NextResponse.json(
          { success: false, error: "You can only update materials belonging to your own campus." },
          { status: 403 }
        );
      }
    }

    const materialId = id || generateId("mat");

    await db.run(
      `INSERT INTO subject_materials (
        id, subject, unit_number, title, description, material_type, file_url, external_url, file_size, uploaded_by, mentor_id, class_group, college_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT (id) DO UPDATE SET
        subject = EXCLUDED.subject,
        unit_number = EXCLUDED.unit_number,
        title = EXCLUDED.title,
        description = EXCLUDED.description,
        material_type = EXCLUDED.material_type,
        file_url = EXCLUDED.file_url,
        external_url = EXCLUDED.external_url,
        file_size = EXCLUDED.file_size,
        uploaded_by = EXCLUDED.uploaded_by,
        mentor_id = EXCLUDED.mentor_id,
        class_group = EXCLUDED.class_group,
        college_id = EXCLUDED.college_id,
        updated_at = CURRENT_TIMESTAMP`,
      [
        materialId,
        subject,
        parseInt(unit_number, 10) || 1,
        title,
        description || null,
        material_type || "notes",
        file_url || null,
        external_url || null,
        file_size || "2.0 MB",
        uploaded_by || "Faculty Mentor",
        mentor_id || null,
        class_group || null,
        effectiveCollegeId
      ]
    );

    const saved = await db.get("SELECT * FROM subject_materials WHERE id = ?", [materialId]);
    return NextResponse.json({ success: true, material: saved });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const { errorResponse } = await requireAuth(request, { allowedRoles: ["mentor", "cm", "admin"] });
    if (errorResponse) return errorResponse;
    const db = await getDb();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ success: false, message: "Material ID is required" }, { status: 400 });
    }

    await db.run("DELETE FROM subject_materials WHERE id = ?", [id]);
    return NextResponse.json({ success: true, message: "Material deleted successfully" });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
