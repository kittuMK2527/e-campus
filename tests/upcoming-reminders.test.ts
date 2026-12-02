import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const notifications: any[] = [];
  const emails: any[] = [];
  const seenKeys = new Set<string>();
  return { notifications, emails, seenKeys };
});

vi.mock("@/lib/notifications", () => ({
  dispatchSystemNotification: async (_db: any, opts: any) => {
    const key = opts.dedupeKey || `no-key-${state.notifications.length}`;
    if (state.seenKeys.has(key)) {
      return { success: true, count: 0, notificationIds: [], recipientUserIds: [] };
    }
    state.seenKeys.add(key);
    state.notifications.push(opts);
    const recipientUserIds = opts.userIds && opts.userIds.length > 0 ? opts.userIds : ["role_recipient"];
    return {
      success: true,
      count: recipientUserIds.length,
      notificationIds: ["notif_1"],
      recipientUserIds,
    };
  },
}));

vi.mock("@/lib/mailAsync", () => ({
  dispatchMail: async (job: any) => {
    state.emails.push(job);
  },
}));

const { processAllUpcomingReminders } = await import("@/lib/upcomingReminders");
const { renderUpcomingReminderEmail } = await import("@/lib/mail");

function makeMockDb() {
  return {
    all: async (sql: string) => {
      if (sql.includes("FROM demo_sessions")) {
        return [{ id: "demo_1", mentorId: "m1", mentorName: "Alice", smeId: "s1", smeName: "Bob", subject: "Python", dateStr: "2026-12-03", timeSlot: "10:00 AM - 11:00 AM" }];
      }
      if (sql.includes("FROM student_interview_slots")) {
        return [{ id: "slot_1", interview_id: "iv_1", student_id: "st_1", mentor_id: "m1", mentor_name: "Alice", subject: "DSA", target_date: "2026-12-03", slot_start_time: "09:00 AM", slot_end_time: "09:30 AM" }];
      }
      if (sql.includes("FROM student_interviews")) {
        return [{ id: "iv_1", subject: "DSA", class_group: "BCA", origin_college_id: "col_1", target_date: "2026-12-03", preferred_start_time: "09:00 AM" }];
      }
      if (sql.includes("FROM exam_schedules")) {
        return [{ id: "ex_1", college_id: "col_1", department: "BCA", semester: "II", exam_type: "CIA", subject_name: "SQL", exam_date: "2026-12-03", start_time: "10:00 AM", end_time: "12:00 PM" }];
      }
      if (sql.includes("FROM student_fees")) {
        return [{ id: "fee_1", student_id: "st_1", college_id: "col_1", term_name: "Sem II", amount: 15000, paid_amount: 5000, due_date: "2026-12-05" }];
      }
      if (sql.includes("FROM approved_handovers")) {
        return [{ id: "ah_1", coverStaffId: "m2", course: "Java", dateStr: "2026-12-03" }];
      }
      if (sql.includes("FROM handover_requests")) {
        return [{ id: "hr_1", requestorName: "Alice", targetStaffId: "m2", course: "Java", dateStr: "2026-12-03", time: "11:00 AM" }];
      }
      if (sql.includes("FROM demo_swap_requests")) {
        return [{ id: "sw_1", proposedMentorId: "m3", subject: "React", dateStr: "2026-12-03", timeSlot: "02:00 PM - 03:00 PM" }];
      }
      if (sql.includes("FROM faculty_leave_requests")) {
        return [{ id: "fl_1", college_id: "col_1", mentor_name: "Alice", leave_category: "Casual", start_date: "2026-12-03" }];
      }
      if (sql.includes("FROM cm_leave_requests")) {
        return [{ id: "cl_1", college_id: "col_1", request_type: "Leave", start_date: "2026-12-03" }];
      }
      if (sql.includes("FROM leave_requests")) {
        return [{ id: "sl_1", college_id: "col_1", mentor_id: "m1", studentName: "Ravi", classGroup: "BCA", type: "OD", dateStr: "2026-12-03" }];
      }
      if (sql.includes("FROM academic_events")) {
        return [{ id: "ev_1", college_id: "col_1", name: "Hackathon", category: "Tech", date: "2026-12-03", venue: "Auditorium" }];
      }
      if (sql.includes("FROM kam_tasks")) {
        return [{ id: "kt_1", collegeId: "col_1", title: "Submit Monthly Report", priority: "high", dueDate: "2026-12-03" }];
      }
      if (sql.includes("FROM mentor_weekly_plans")) {
        return [{ id: "wp_1", mentor_id: "m1", subject: "SQL", class_group: "BCA", week_number: 4, start_date: "2026-12-03" }];
      }
      if (sql.includes("FROM slots")) {
        return [{ college_id: "col_1" }];
      }
      if (sql.includes("FROM users")) {
        return [
          { id: "m1", email: "m1@example.com", name: "Alice" },
          { id: "s1", email: "s1@example.com", name: "Bob" },
          { id: "st_1", email: "st1@example.com", name: "Ravi" },
        ];
      }
      return [];
    },
    get: async () => null,
  };
}

describe("Upcoming Before-Date Reminder Engine", () => {
  beforeEach(() => {
    state.notifications.length = 0;
    state.emails.length = 0;
    state.seenKeys.clear();
  });

  it("dispatches reminders across all future-dated modules and deduplicates repeats", async () => {
    const db = makeMockDb();
    const opts = { todayStr: "2026-12-02", tomorrowStr: "2026-12-03", plus3DaysStr: "2026-12-05", sendEmails: true };

    const first = await processAllUpcomingReminders(db, opts);
    expect(first.success).toBe(true);
    expect(first.byModule.demos).toBe(2);
    expect(first.byModule.interviews).toBeGreaterThanOrEqual(3);
    expect(first.byModule.exams).toBe(1);
    expect(first.byModule.fees).toBe(1);
    expect(first.byModule.handovers).toBe(3);
    expect(first.byModule.leaves).toBe(3);
    expect(first.byModule.eventsAndTasks).toBe(3);
    expect(first.byModule.dayConfigs).toBe(1);
    expect(state.emails.length).toBeGreaterThan(0);

    // Second run on the same day must be idempotent (0 new notifications, 0 new emails)
    const emailCountAfterFirst = state.emails.length;
    const second = await processAllUpcomingReminders(db, opts);
    expect(second.totalNotifications).toBe(0);
    expect(state.emails.length).toBe(emailCountAfterFirst);
  });

  it("renders the upcoming reminder email template cleanly", () => {
    const html = renderUpcomingReminderEmail({
      recipientName: "Ravi",
      eventType: "Student Interview",
      title: "Interview Scheduled Tomorrow",
      dateStr: "2026-12-03",
      timeStr: "09:00 AM - 09:30 AM",
    });
    expect(html).toContain("Interview Scheduled Tomorrow");
    expect(html).toContain("Ravi");
    expect(html).toContain("2026-12-03");
  });
});
