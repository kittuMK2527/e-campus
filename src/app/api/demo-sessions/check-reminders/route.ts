import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { processUpcomingDemoReminders } from "@/lib/demoReminderCheck";
import { requireAuth } from "@/lib/authGuard";

async function verifyAuth(request: Request) {
  const adminKey = process.env.ADMIN_API_KEY || "";
  const cronSecret = process.env.CRON_SECRET || "";
  const reqAdminKey = request.headers.get("x-admin-key") || "";
  const authHeader = request.headers.get("authorization") || "";

  if ((adminKey && reqAdminKey === adminKey) || (cronSecret && (authHeader === `Bearer ${cronSecret}` || reqAdminKey === cronSecret))) {
    return null;
  }

  const { errorResponse } = await requireAuth(request, {
    allowedRoles: ["admin", "L and D", "sme", "kam", "cm"]
  });
  return errorResponse || null;
}

export async function GET(request: Request) {
  try {
    const errorResponse = await verifyAuth(request);
    if (errorResponse) return errorResponse;

    const db = await getDb();
    const result = await processUpcomingDemoReminders(db);
    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    console.error("[check-reminders] Error:", error);
    return NextResponse.json({ success: false, message: "Internal error." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return GET(request);
}
