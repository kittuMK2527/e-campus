export const maxDuration = 60;

import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { requireRole, apiAuthErrorResponse } from "@/lib/api-auth";
import { requireAuth } from "@/lib/authGuard";
import { generateId } from "@/lib/id";

const LND_SETTING_KEYS = new Set(["lnd_default_weekly_target", "lnd_mentor_targets"]);
const SME_SETTING_KEYS = new Set(["sme_eval_scoring_criteria"]);

export async function GET(request: Request) {
  try {
    const { auth, errorResponse } = await requireAuth(request, { allowedRoles: ["admin", "L and D", "sme"] });
    if (errorResponse || !auth) return errorResponse!;
    const db = await getDb();
    const { searchParams } = new URL(request.url);
    const requestedKey = searchParams.get("key");

    if (auth.user.role !== "admin") {
      const allowedKeys = auth.user.role === "L and D" ? LND_SETTING_KEYS : SME_SETTING_KEYS;
      if (!requestedKey || !allowedKeys.has(requestedKey)) {
        return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
      }
      const row = await db.get("SELECT key, value, updated_at, updated_by FROM system_settings WHERE key = ?", [requestedKey]);
      return NextResponse.json({ success: true, settings: row ? { [row.key]: row.value } : {} });
    }

    const rows = await db.all("SELECT key, value, updated_at, updated_by FROM system_settings");
    
    // Map settings array to an object
    const settings: Record<string, any> = {
      mailing_enabled: true, // default
      attendance_lock_enabled: true, // default
    };

    rows.forEach((row: any) => {
      if (row.key === "mailing_enabled") {
        settings.mailing_enabled = row.value === "true" || row.value === "1";
      } else if (row.key === "attendance_lock_enabled") {
        settings.attendance_lock_enabled = row.value === "true" || row.value === "1";
      } else {
        settings[row.key] = row.value;
      }
    });

    return NextResponse.json({ success: true, settings });
  } catch (error: any) {
    console.error("API GET settings error:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireRole(request, "admin", "L and D", "head_sme", "sme");
    const body = await request.json();
    const { key, value, updatedBy } = body;

    if (!key || value === undefined) {
      return NextResponse.json({ success: false, message: "Missing key or value" }, { status: 400 });
    }

    if (session.role !== "admin") {
      const allowedKeys = session.role === "L and D" ? LND_SETTING_KEYS : SME_SETTING_KEYS;
      if (!allowedKeys.has(key)) {
        return NextResponse.json({ success: false, message: "Forbidden: setting key not permitted for your role." }, { status: 403 });
      }
    }

    const db = await getDb();
    const strValue = typeof value === "boolean" ? (value ? "true" : "false") : String(value);
    const actorName = updatedBy || "System Admin";

    // Upsert into system_settings
    // MAIL-M09 Fix: Replace NOW() with CURRENT_TIMESTAMP for SQLite/libSQL compatibility
    await db.run(
      `INSERT INTO system_settings (key, value, updated_at, updated_by)
       VALUES (?, ?, CURRENT_TIMESTAMP, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP, updated_by=excluded.updated_by`,
      [key, strValue, actorName]
    );

    // Write audit log entry
    const auditId = generateId("audit");
    const description = key === "mailing_enabled"
      ? `Global Email Delivery toggled ${strValue === "true" ? "ON (Active)" : "OFF (Disabled)"}`
      : key === "attendance_lock_enabled"
      ? `Attendance Mark Lock toggled ${strValue === "true" ? "ON (Strict Period Enforcement)" : "OFF (Flexible / Direct Past Marking Allowed)"}`
      : `System setting '${key}' updated to '${strValue}'`;

    await db.run(
      `INSERT INTO audit_logs (id, type, description, actorName, actorRole, timestamp)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [auditId, "SYSTEM_SETTING", description, actorName, "admin", new Date().toISOString()]
    );

    return NextResponse.json({
      success: true,
      message: `Setting '${key}' updated successfully.`,
      key,
      value: strValue === "true" ? true : strValue === "false" ? false : strValue
    });
  } catch (error: any) {
    const authRes = apiAuthErrorResponse(error);
    if (authRes) return authRes;
    console.error("API POST settings error:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
