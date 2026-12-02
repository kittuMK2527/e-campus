export const maxDuration = 60;

import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { requireAuth } from "@/lib/authGuard";
import { processUpcomingDemoReminders } from "@/lib/demoReminderCheck";
import { processAllUpcomingReminders } from "@/lib/upcomingReminders";

async function authorizeCronOrAdmin(request: Request): Promise<NextResponse | null> {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization") || "";
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
    return null;
  }
  const { errorResponse } = await requireAuth(request, { allowedRoles: ["admin"] });
  return errorResponse ?? null;
}

export async function GET(request: Request) {
  const denied = await authorizeCronOrAdmin(request);
  if (denied) return denied;

  try {
    const db = await getDb();
    const [demo5m, upcoming] = await Promise.all([
      processUpcomingDemoReminders(db),
      processAllUpcomingReminders(db),
    ]);

    return NextResponse.json({
      success: true,
      demo5m,
      upcoming,
    });
  } catch (error: any) {
    console.error("[cron/reminders] error:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return GET(request);
}
