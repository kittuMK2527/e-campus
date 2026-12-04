"use client";

import { useState, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { DashboardLayout } from "@/components/DashboardLayout";
import { TabPageLoader } from "@/components/TabPageLoader";

const StudentDashboard = dynamic(() => import("@/components/StudentDashboard").then(m => m.StudentDashboard), {
  ssr: false,
  loading: () => <TabPageLoader message="Loading Student Portal…" />
});

const VALID_STUDENT_TABS = [
  "dashboard",
  "schedule",
  "interviews",
  "tracker",
  "exams",
  "materials",
  "library",
  "fees",
  "on_duty",
  "profile",
  "more_menu"
] as const;

type StudentTab = (typeof VALID_STUDENT_TABS)[number];

const normalizeStudentTab = (t?: string): StudentTab => {
  if (t === "marks") return "exams";
  if (t === "tasks" || t === "academic-tracker") return "tracker";
  return VALID_STUDENT_TABS.includes(t as StudentTab) ? (t as StudentTab) : "dashboard";
};

export default function StudentTabPage() {
  const params = useParams();
  const rawTab = params?.tab as string;
  const initialTab: StudentTab = normalizeStudentTab(rawTab);

  const [activeTab, setActiveTab] = useState<StudentTab>(initialTab);

  useEffect(() => {
    if (rawTab) {
      setActiveTab(normalizeStudentTab(rawTab));
    }
  }, [rawTab]);

  useEffect(() => {
    const onPopState = () => {
      const parts = window.location.pathname.split("/").filter(Boolean);
      const rawFromUrl = parts[1] || "dashboard";
      setActiveTab(normalizeStudentTab(rawFromUrl));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const handleTabChange = useCallback((newTab: string) => {
    if (newTab.includes("?")) {
      window.location.href = `/student/${newTab}`;
      return;
    }
    const resolved = normalizeStudentTab(newTab);
    setActiveTab(resolved);
    if (typeof window !== "undefined") {
      const cleanTab = newTab.split("?")[0];
      const targetUrl = `/student/${cleanTab}`;
      if (window.location.pathname !== targetUrl) {
        window.history.pushState(null, "", targetUrl);
      }
    }
  }, []);

  return (
    <DashboardLayout requiredRole="student">
      <StudentDashboard
        activeTab={activeTab}
        onTabChange={handleTabChange}
      />
    </DashboardLayout>
  );
}
