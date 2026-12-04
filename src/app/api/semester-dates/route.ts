import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { requireAuth } from "@/lib/authGuard";
import { canActOnCollege } from "@/lib/requestScope";
import { generateId } from "@/lib/id";

async function ensureSemesterDatesTable(db: Awaited<ReturnType<typeof getDb>>) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS semester_dates (
      id VARCHAR(255) PRIMARY KEY,
      college_id VARCHAR(255) NOT NULL,
      course_id VARCHAR(255) NOT NULL,
      semester INTEGER NOT NULL,
      academic_year VARCHAR(50) NOT NULL,
      start_date VARCHAR(50) NOT NULL,
      end_date VARCHAR(50) NOT NULL,
      updated_at VARCHAR(100),
      UNIQUE (college_id, course_id, semester, academic_year)
    )
  `);
}

export async function GET(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, {
      allowedRoles: ["admin", "cm", "kam", "L and D", "program_ops", "mentor"]
    });
    if (errorResponse || !auth) return errorResponse!;

    const { searchParams } = new URL(request.url);
    const collegeId = (searchParams.get("college_id") || searchParams.get("collegeId") || "").trim();
    if (!collegeId) {
      return NextResponse.json({ success: false, message: "college_id is required" }, { status: 400 });
    }

    const db = await getDb();
    await ensureSemesterDatesTable(db);

    if (auth.user.role === "cm" || auth.user.role === "kam" || auth.user.role === "mentor") {
      const allowed = await canActOnCollege(db, auth.user, collegeId);
      if (!allowed) {
        return NextResponse.json({ success: false, message: "Forbidden: outside your campus scope" }, { status: 403 });
      }
    }

    const courses = await db.all("SELECT id, name, years FROM courses ORDER BY name ASC");
    const configurations = await db.all(
      "SELECT id, college_id, course_id, semester, academic_year, start_date, end_date FROM semester_dates WHERE college_id = ? ORDER BY academic_year DESC, semester ASC",
      [collegeId]
    );

    return NextResponse.json({ success: true, courses, configurations });
  } catch (error: any) {
    console.error("GET /api/semester-dates error:", error);
    return NextResponse.json({ success: false, message: "Failed to load semester dates" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, {
      allowedRoles: ["admin", "cm", "kam"],
      checkCsrf: true
    });
    if (errorResponse || !auth) return errorResponse!;

    const body = await request.json();
    const { college_id, course_id, semester, academic_year, start_date, end_date } = body;

    if (!college_id || !course_id || !semester || !academic_year || !start_date || !end_date) {
      return NextResponse.json({ success: false, message: "Missing required semester date fields" }, { status: 400 });
    }

    const db = await getDb();
    await ensureSemesterDatesTable(db);

    if (!(await canActOnCollege(db, auth.user, college_id))) {
      return NextResponse.json({ success: false, message: "Forbidden: outside your campus scope" }, { status: 403 });
    }

    const id = generateId("semd");
    const nowIso = new Date().toISOString();
    await db.run(
      `INSERT INTO semester_dates (id, college_id, course_id, semester, academic_year, start_date, end_date, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (college_id, course_id, semester, academic_year)
       DO UPDATE SET start_date = excluded.start_date, end_date = excluded.end_date, updated_at = excluded.updated_at`,
      [id, college_id, course_id, Number(semester), String(academic_year), String(start_date), String(end_date), nowIso]
    );

    return NextResponse.json({ success: true, message: "Semester dates saved" });
  } catch (error: any) {
    console.error("POST /api/semester-dates error:", error);
    return NextResponse.json({ success: false, message: "Failed to save semester dates" }, { status: 500 });
  }
}
