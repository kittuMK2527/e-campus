export const maxDuration = 60;

import { NextResponse } from "next/server";
import { getDb, chunkList, type QueryFailure } from "@/lib/db";
import { requireRole, apiAuthErrorResponse } from "@/lib/api-auth";
import { requireAuth } from "@/lib/authGuard";
import { canActOnCollege, resolveKamCollegeIds } from "@/lib/requestScope";
import { fetchWithTimeout, DEFAULT_FETCH_TIMEOUT_MS } from "@/lib/net";

const HIRE_SCORE_API_BASE = "https://hire-score-fawn.vercel.app/api";

const SYNC_SQL = `UPDATE students SET
            hire_score = COALESCE(?, hire_score),
            efset_score = COALESCE(?, efset_score),
            github_id = COALESCE(?, github_id),
            leetcode_link = COALESCE(?, leetcode_link),
            tenth_mark = COALESCE(?, tenth_mark),
            twelfth_mark = COALESCE(?, twelfth_mark),
            updated_at = ?
          WHERE id = ?`;

export async function GET(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { allowedRoles: ["admin", "kam", "cm"] });
    if (errorResponse) return errorResponse;
    const { searchParams } = new URL(request.url);
    const regNo = searchParams.get("regNo") || searchParams.get("registrationNumber");
    let college = searchParams.get("college");

    if (auth?.user?.role === "cm") {
      if (!auth.user.college_id) {
        return NextResponse.json({ success: false, message: "No campus is linked to this account." }, { status: 403 });
      }
      const db = await getDb();
      const own = await db.get("SELECT name FROM colleges WHERE id = ?", [auth.user.college_id]);
      if (college && own?.name && college.trim().toLowerCase() !== String(own.name).trim().toLowerCase()) {
        return NextResponse.json({ success: false, message: "You can only access HireScore data for your own campus." }, { status: 403 });
      }
      if (!regNo && !college && own?.name) {
        college = String(own.name);
      }
    } else if (auth?.user?.role === "kam" && college) {
      const db = await getDb();
      const allowedIds = await resolveKamCollegeIds(db, auth.user);
      if (!allowedIds || allowedIds.length === 0) {
        return NextResponse.json({ success: false, message: "No campuses are linked to this account." }, { status: 403 });
      }
      const rows = await db.all(
        `SELECT name FROM colleges WHERE id IN (${allowedIds.map(() => "?").join(",")})`,
        allowedIds
      );
      const allowedNames = new Set(rows.map((r: any) => String(r.name || "").trim().toLowerCase()));
      if (!allowedNames.has(college.trim().toLowerCase())) {
        return NextResponse.json({ success: false, message: "College is outside your KAM portfolio." }, { status: 403 });
      }
    }

    let url = `${HIRE_SCORE_API_BASE}/students`;
    if (regNo) {
      url = `${HIRE_SCORE_API_BASE}/scores/${encodeURIComponent(regNo)}`;
    } else if (college) {
      url = `${HIRE_SCORE_API_BASE}/students?college=${encodeURIComponent(college)}`;
    }

    const res = await fetchWithTimeout(url, {
      headers: { "Accept": "application/json" },
      next: { revalidate: 60 } // cache for 1 minute
    }).catch(() => null);

    if (!res) {
      return NextResponse.json({ success: false, message: `HireScore API did not respond within ${DEFAULT_FETCH_TIMEOUT_MS}ms.` }, { status: 504 });
    }

    if (!res.ok) {
      // Fallback to fetch all students if single score endpoint 404s
      if (regNo) {
        const allRes = await fetchWithTimeout(`${HIRE_SCORE_API_BASE}/students`).catch(() => null);
        if (allRes && allRes.ok) {
          const allStudents = await allRes.json();
          const target = allStudents.find((s: any) =>
            (s.registrationNumber && s.registrationNumber.toLowerCase() === regNo.toLowerCase()) ||
            (s.id && s.id.toLowerCase() === regNo.toLowerCase()) ||
            (s.email && s.email.toLowerCase() === regNo.toLowerCase())
          );
          if (target) {
            return NextResponse.json({ success: true, student: target });
          }
        }
      }
      return NextResponse.json({ success: false, message: `Failed to fetch from HireScore API: ${res.statusText}` }, { status: res.status });
    }

    const data = await res.json();
    return NextResponse.json({ success: true, data });
  } catch (error: any) {
    console.error("Error fetching HireScore API:", error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { allowedRoles: ["admin", "kam", "cm"] });
    if (errorResponse) return errorResponse;
    const db = await getDb();
    const { searchParams } = new URL(request.url);
    let college_id = searchParams.get("college_id");

    let kamAllowedIds: string[] | null = null;
    if (auth?.user?.role === "cm") {
      if (!auth.user.college_id) {
        return NextResponse.json({ success: false, message: "No campus is linked to this account." }, { status: 403 });
      }
      if (college_id && !(await canActOnCollege(db, auth.user, college_id))) {
        return NextResponse.json({ success: false, message: "You can only sync students for your own campus." }, { status: 403 });
      }
      college_id = auth.user.college_id;
    } else if (auth?.user?.role === "kam") {
      kamAllowedIds = await resolveKamCollegeIds(db, auth.user);
      if (!kamAllowedIds || kamAllowedIds.length === 0) {
        return NextResponse.json({ success: false, message: "No campuses are linked to this account." }, { status: 403 });
      }
      if (college_id && !kamAllowedIds.includes(college_id)) {
        return NextResponse.json({ success: false, message: "College is outside your KAM portfolio." }, { status: 403 });
      }
    }

    // Fetch live master data from HireScore API
    const res = await fetchWithTimeout(`${HIRE_SCORE_API_BASE}/students`, {
      headers: { "Accept": "application/json" },
      cache: "no-store"
    }).catch(() => null);

    if (!res) {
      return NextResponse.json({ success: false, message: `HireScore API did not respond within ${DEFAULT_FETCH_TIMEOUT_MS}ms.` }, { status: 504 });
    }

    if (!res.ok) {
      return NextResponse.json({ success: false, message: "Could not reach HireScore API." }, { status: 502 });
    }

    const hireStudents: any[] = await res.json();
    if (!Array.isArray(hireStudents) || hireStudents.length === 0) {
      return NextResponse.json({ success: false, message: "HireScore API returned empty student list." }, { status: 404 });
    }

    // Fetch local students
    const localStudents = college_id
      ? await db.all("SELECT id, name, roll_number, email, phone, college_id FROM students WHERE college_id = ?", college_id)
      : kamAllowedIds
        ? await db.all(
            `SELECT id, name, roll_number, email, phone, college_id FROM students WHERE college_id IN (${kamAllowedIds.map(() => "?").join(",")})`,
            ...kamAllowedIds
          )
        : await db.all("SELECT id, name, roll_number, email, phone, college_id FROM students");

    let syncedCount = 0;
    const nowStr = new Date().toISOString();
    const updates: { sql: string; params: any[] }[] = [];

    for (const local of localStudents) {
      const sId = (local.id || "").toLowerCase().trim();
      const sRoll = (local.roll_number || "").toLowerCase().trim();
      const sEmail = (local.email || "").toLowerCase().trim();
      const sPhone = (local.phone || "").replace(/\D/g, "");

      const match = hireStudents.find(h => {
        const hReg = (h.registrationNumber || "").toLowerCase().trim();
        const hEmail = (h.email || "").toLowerCase().trim();
        const hPhone = (h.phone || "").replace(/\D/g, "");

        return (
          (hReg && (hReg === sId || hReg === sRoll)) ||
          (hEmail && sEmail && hEmail === sEmail) ||
          (hPhone && sPhone && hPhone.length >= 10 && (sPhone === hPhone || sPhone.endsWith(hPhone) || hPhone.endsWith(sPhone)))
        );
      });

      if (match) {
        // Derive hireScore cleanly (e.g. 673.79 or Math.round)
        const hireScore = match.hireScore !== undefined && match.hireScore !== null ? Math.round(Number(match.hireScore) * 10) / 10 : null;
        
        // Derive EFSET Grade (e.g. "B2", "C1", "B1", "A2", "C2")
        const efsetGrade = match.cefrGrammar || match.efSetReading || match.efSetListening || match.efSetSpeaking || match.efSetWriting || (match.communicationTotal ? `Score ${match.communicationTotal}` : null);

        const githubUrl = match.githubUrl || match.github_id || null;
        const leetcodeUrl = match.leetcodeUrl || match.leetcode_link || null;
        const tenthMark = match.xMarks !== undefined && match.xMarks !== null ? match.xMarks.toString() : null;
        const twelfthMark = match.xiiMarks !== undefined && match.xiiMarks !== null ? match.xiiMarks.toString() : null;

        updates.push({
          sql: SYNC_SQL,
          params: [
            hireScore !== null ? hireScore.toString() : null,
            efsetGrade !== null ? efsetGrade.toString() : null,
            githubUrl,
            leetcodeUrl,
            tenthMark,
            twelfthMark,
            nowStr,
            local.id
          ]
        });
      }
    }

    // Every matched student used to be its own awaited UPDATE. At ~200ms a round trip
    // a thousand-student sync ran for 200s+ against maxDuration=60 and died half-applied.
    const failures: QueryFailure[] = [];
    for (const chunk of chunkList(updates, 200)) {
      await db.multiQuery(chunk, failures);
    }
    syncedCount = updates.length - failures.length;
    if (failures.length > 0) {
      console.error(`[hirescore] ${failures.length}/${updates.length} student updates failed:`, failures[0].error);
    }

    return NextResponse.json({
      success: true,
      message: failures.length > 0
        ? `Synchronized ${syncedCount} of ${localStudents.length} students; ${failures.length} updates failed and can be re-synced.`
        : `Successfully synchronized ${syncedCount} of ${localStudents.length} students with live HireScore and EFSET data.`,
      syncedCount,
      failedCount: failures.length,
      totalLocal: localStudents.length,
      totalHireScoreStudents: hireStudents.length
    });
  } catch (error: any) {
    const authRes = apiAuthErrorResponse(error);
    if (authRes) return authRes;
    console.error("Sync HireScore error:", error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
