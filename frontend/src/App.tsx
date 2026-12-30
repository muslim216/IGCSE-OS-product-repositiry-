import { Navigate, Route, Routes } from "react-router-dom";
import {
  BookOpen,
  ClipboardList,
  FolderOpen,
  Gauge,
  LayoutDashboard,
  Settings as SettingsIcon,
  SlidersHorizontal,
  Home as HomeIcon,
  UserRound,
} from "lucide-react";
import { useAuth } from "./auth/AuthContext";
import type { NavItem } from "./components/AppShell";
import type { TabItem } from "./components/ui";
import LoginPage from "./auth/LoginPage";
import TutorSignupPage from "./auth/TutorSignupPage";
import JoinPage from "./auth/JoinPage";
import ParentJoinPage from "./auth/ParentJoinPage";
import { homePathFor, ProtectedRoute } from "./auth/ProtectedRoute";
import AppShell from "./components/AppShell";
import LandingPage from "./marketing/LandingPage";
import PrivacyPolicyPage from "./legal/PrivacyPolicyPage";
import { NotFoundPage } from "./components/page";
import { usePageScroll } from "./lib/scroll";
import { useAskBeforeLosingWork } from "./lib/unsentWork";
import RedirectKeepQuery from "./components/RedirectKeepQuery";
import WeeklySendPage, { WeeklySendRedirect } from "./components/WeeklySendPage";
import { BrandedLoading } from "./components/brand";
import GroupsPage from "./tutor/GroupsPage";
import GroupLayout from "./tutor/GroupLayout";
import TutorHomeworkPage from "./tutor/HomeworkPage";
import TutorStudentsPage from "./tutor/StudentsPage";
import HomeworkTab from "./tutor/tabs/HomeworkTab";
import StudentsTab from "./tutor/tabs/StudentsTab";
import PlanTab from "./tutor/tabs/PlanTab";
import MaterialsTab from "./tutor/tabs/MaterialsTab";
import PastPapersTab from "./tutor/tabs/PastPapersTab";
import ResultsTab from "./tutor/tabs/ResultsTab";
import SettingsTab from "./tutor/tabs/SettingsTab";
import TestsTab from "./tutor/tabs/TestsTab";
import AssignmentCreatePage from "./tutor/AssignmentCreatePage";
import AssignmentDetailPage from "./tutor/AssignmentDetailPage";
import SubmissionReviewPage from "./tutor/SubmissionReviewPage";
import StudentDetailPage from "./tutor/StudentDetailPage";
import MockEntryPage from "./tutor/MockEntryPage";
import ClassReadinessPage from "./tutor/ClassReadinessPage";
import ReportsPage from "./tutor/ReportsPage";
import ClassReportPage from "./tutor/ClassReportPage";
import TodayDashboard from "./tutor/today/TodayDashboard";
import StartPage from "./tutor/start/StartPage";
import TourPage from "./tutor/tour/TourPage";
import ReviewQueuePage from "./tutor/ReviewQueuePage";
import LibraryPage from "./tutor/LibraryPage";
import MockPage from "./tutor/MockPage";
import MocksPage from "./tutor/MocksPage";
import SubjectSetupPage from "./tutor/SubjectSetupPage";
import SettingsPage from "./tutor/SettingsPage";
import IntegrationCallbackPage from "./tutor/IntegrationCallbackPage";
import TutorPastPapersPage from "./tutor/PastPapersPage";
import BookletsPage from "./tutor/BookletsPage";

import StudentHomePage from "./student/StudentHomePage";
import ProgressPage from "./student/ProgressPage";
import WelcomePage from "./student/WelcomePage";
import HomeworkPage from "./student/HomeworkPage";
import SubmitHomeworkPage from "./student/SubmitHomeworkPage";
import FilesPage from "./student/FilesPage";
import RecordingsPage from "./student/RecordingsPage";
import ExamsPage from "./student/ExamsPage";
import StudentPastPapersPage from "./student/PastPapersPage";
import SitPastPaperPage from "./student/SitPastPaperPage";
import StudentMocksPage from "./student/MocksPage";
import SitMockPage from "./student/SitMockPage";
import SectionTabs from "./student/SectionTabs";
import ParentDashboard from "./parent/ParentDashboard";
import AccountPage from "./components/AccountPage";

function Home() {
  const { user, loading } = useAuth();
  if (loading) return <BrandedLoading />;
  // Signed out, show what the product is rather than bouncing to a login form.
  return user ? <Navigate to={homePathFor(user)} replace /> : <LandingPage />;
}

// What a student does with their work, and what their tutor has shared. Each tab
// is a page of its own; the menu item opens the first (T-042).
const STUDENT_WORK: TabItem[] = [
  { id: "homework", label: "Homework", to: "/student/homework" },
  { id: "past-papers", label: "Past papers", to: "/student/past-papers" },
  { id: "mocks", label: "Mocks", to: "/student/mocks" },
  { id: "exams", label: "Exams", to: "/student/exams" },
];
const STUDENT_MATERIALS: TabItem[] = [
  { id: "files", label: "Files", to: "/student/files" },
  { id: "recordings", label: "Recordings", to: "/student/recordings" },
];

const STUDENT_NAV: NavItem[] = [
  { to: "/student", label: "Home", icon: HomeIcon },
  {
    to: "/student/homework",
    label: "Work",
    icon: ClipboardList,
    also: ["/student/homework", "/student/past-papers", "/student/mocks", "/student/exams"],
  },
  // "Progress", not "Readiness": the destination shows a student their predicted
  // grade beside the average of their marked work and explains the gap. Naming
  // it after the engine that computes one of those numbers described the
  // machinery rather than what the reader gets (UX-25).
  { to: "/student/progress", label: "Progress", icon: Gauge },
  {
    to: "/student/files",
    label: "Materials",
    icon: FolderOpen,
    also: ["/student/recordings"],
  },
];

// The tutor's menu (T-092): Today, Students and Library, then the groups
// (GroupNav, from the groups query), then Subjects and Settings. The twelve-item
// menu before it is gone from the menu but not from the app: every route still
// answers, and each old destination is reached from the page it belongs to
// (Review from Today, Mocks / Past papers / Booklets from Library, Readiness and
// the class report from links on a group's Results tab, Homework from a group,
// Classes from the Groups "All" link).
// Old URLs still land (setup pages redirect into Subject setup, and Settings
// forwards its moved section hashes there), so no bookmark 404s (edge case 20).
// `also` keeps a nested page's parent lit: Students claims its own prefix
// because the exact match alone would drop it on a student's page, Library
// claims the shelves that moved under it, and Subjects claims the old setup
// URLs so it stays lit if one is ever rendered without redirecting. Today is
// exact, so it does not light for every tutor page.
const TUTOR_NAV: NavItem[] = [
  { to: "/tutor", label: "Today", icon: LayoutDashboard },
  { to: "/tutor/students", label: "Students", icon: UserRound, also: ["/tutor/students"] },
  {
    to: "/tutor/library",
    label: "Library",
    icon: BookOpen,
    also: ["/tutor/past-papers", "/tutor/booklets", "/tutor/mocks"],
  },
  {
    to: "/tutor/subject-setup",
    label: "Subjects",
    icon: SlidersHorizontal,
    slot: "bottom",
    also: [
      "/tutor/syllabuses",
      "/tutor/boundaries",
      "/tutor/teaching-guidance",
      "/tutor/marking-rules",
      "/tutor/mistake-categories",
      "/tutor/preferences",
    ],
  },
  {
    to: "/tutor/settings",
    label: "Settings",
    icon: SettingsIcon,
    slot: "bottom",
    // The integrations callback lives under /tutor/settings/..., so Settings stays
    // lit there too.
    also: ["/tutor/settings"],
  },
];

export default function App() {
  usePageScroll();
  useAskBeforeLosingWork();
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/privacy" element={<PrivacyPolicyPage />} />
      <Route path="/signup" element={<TutorSignupPage />} />
      <Route path="/join/:code" element={<JoinPage />} />
      <Route path="/parent-join/:code" element={<ParentJoinPage />} />

      <Route element={<ProtectedRoute roles={["tutor", "admin"]} />}>
        <Route
          element={
            <AppShell
              title="Tutor"
              nav={TUTOR_NAV}
              accountPath="/tutor/settings#account"
              showGroups
            />
          }
        >
          <Route path="/tutor" element={<TodayDashboard />} />
          <Route path="/tutor/start" element={<StartPage />} />
          <Route path="/tutor/tour" element={<TourPage />} />
          <Route path="/tutor/classes" element={<GroupsPage />} />
          <Route path="/tutor/review" element={<ReviewQueuePage />} />
          <Route path="/tutor/library" element={<LibraryPage />} />
          <Route path="/tutor/papers" element={<Navigate to="/tutor/past-papers" replace />} />
          {/* Setup pages became sections of Subjects (first of Settings); the old URLs open
              theirs, on the subject they name. */}
          <Route path="/tutor/subject-setup" element={<SubjectSetupPage />} />
          <Route path="/tutor/readiness" element={<ClassReadinessPage />} />
          <Route path="/tutor/reports" element={<ReportsPage />} />
          <Route path="/tutor/reports/:groupId" element={<ClassReportPage />} />
          <Route
            path="/tutor/boundaries"
            element={<RedirectKeepQuery to="/tutor/subject-setup" hash="#boundaries" />}
          />
          <Route
            path="/tutor/mistake-categories"
            element={<RedirectKeepQuery to="/tutor/subject-setup" hash="#mistake-categories" />}
          />
          <Route
            path="/tutor/syllabuses"
            element={<RedirectKeepQuery to="/tutor/subject-setup" hash="#syllabus" />}
          />
          <Route
            path="/tutor/teaching-guidance"
            element={<RedirectKeepQuery to="/tutor/subject-setup" hash="#teaching-guidance" />}
          />
          <Route
            path="/tutor/marking-rules"
            element={<RedirectKeepQuery to="/tutor/subject-setup" hash="#marking-rules" />}
          />
          <Route
            path="/tutor/preferences"
            element={<RedirectKeepQuery to="/tutor/subject-setup" hash="#preferences" />}
          />
          <Route path="/tutor/mocks" element={<MocksPage />} />
          <Route path="/tutor/mocks/:mockId" element={<MockPage />} />
          <Route path="/tutor/today" element={<Navigate to="/tutor" replace />} />
          <Route path="/tutor/homework" element={<TutorHomeworkPage />} />
          <Route path="/tutor/students" element={<TutorStudentsPage />} />
          {/* Everything belonging to a class renders inside its tabbed layout. */}
          <Route path="/tutor/groups/:groupId" element={<GroupLayout />}>
            <Route index element={<Navigate to="plan" replace />} />
            <Route path="plan" element={<PlanTab />} />
            <Route path="homework" element={<HomeworkTab />} />
            <Route path="tests" element={<TestsTab />} />
            <Route path="materials" element={<MaterialsTab />} />
            <Route path="past-papers" element={<PastPapersTab />} />
            <Route path="students" element={<StudentsTab />} />
            <Route path="results" element={<ResultsTab />} />
            <Route path="settings" element={<SettingsTab />} />
            {/* The tabs before T-090. Reminders, bookmarks and messages already
                sent still name them. */}
            <Route path="schedule" element={<RedirectKeepQuery to="../plan" />} />
            <Route
              path="syllabus"
              element={<RedirectKeepQuery to="../settings" hash="#taught-before" />}
            />
            <Route path="resources" element={<RedirectKeepQuery to="../materials" />} />
            <Route path="analytics" element={<RedirectKeepQuery to="../results" />} />
            <Route path="new-homework" element={<AssignmentCreatePage />} />
            <Route path="mock" element={<MockEntryPage />} />
          </Route>
          <Route path="/tutor/assignments/:assignmentId" element={<AssignmentDetailPage />} />
          <Route path="/tutor/submissions/:submissionId" element={<SubmissionReviewPage />} />
          <Route path="/tutor/students/:studentId" element={<StudentDetailPage />} />
          <Route path="/tutor/settings" element={<SettingsPage />} />
          <Route path="/tutor/weekly/:sendId" element={<WeeklySendPage />} />
          <Route
            path="/tutor/settings/integrations/:provider/callback"
            element={<IntegrationCallbackPage />}
          />
          <Route path="/tutor/past-papers" element={<TutorPastPapersPage />} />
          <Route path="/tutor/booklets" element={<BookletsPage />} />
        </Route>
      </Route>

      <Route element={<ProtectedRoute roles={["student"]} />}>
        <Route
          element={<AppShell title="Student" nav={STUDENT_NAV} accountPath="/student/account" />}
        >
          <Route path="/student" element={<StudentHomePage />} />
          <Route path="/student/welcome" element={<WelcomePage />} />
          <Route path="/student/progress" element={<ProgressPage />} />
          {/* Deleted in 0.4 (AV-100). The old URL lands on Progress rather
              than 404ing a bookmark. */}
          <Route
            path="/student/improvement"
            element={<Navigate to="/student/progress" replace />}
          />
          {/* The old Readiness page's URL still lands — no bookmark 404s. */}
          <Route path="/student/readiness" element={<Navigate to="/student/progress" replace />} />
          <Route element={<SectionTabs label="Materials" items={STUDENT_MATERIALS} />}>
            <Route path="/student/files" element={<FilesPage />} />
            <Route path="/student/recordings" element={<RecordingsPage />} />
          </Route>
          <Route element={<SectionTabs label="Work" items={STUDENT_WORK} />}>
            <Route path="/student/homework" element={<HomeworkPage />} />
            <Route path="/student/past-papers" element={<StudentPastPapersPage />} />
            <Route path="/student/mocks" element={<StudentMocksPage />} />
            <Route path="/student/exams" element={<ExamsPage />} />
          </Route>
          <Route path="/student/homework/:assignmentId" element={<SubmitHomeworkPage />} />
          {/* Deleted in 0.3 (AV-57). The old URL lands on Home. */}
          <Route path="/student/tutor" element={<Navigate to="/student" replace />} />
          <Route path="/student/past-papers/:pastPaperId" element={<SitPastPaperPage />} />
          <Route path="/student/mocks/:mockId" element={<SitMockPage />} />
          <Route path="/student/weekly/:sendId" element={<WeeklySendPage />} />
          <Route path="/student/account" element={<AccountPage />} />
        </Route>
      </Route>

      <Route element={<ProtectedRoute roles={["parent"]} />}>
        <Route element={<AppShell title="Parent" accountPath="/parent/account" />}>
          <Route path="/parent" element={<ParentDashboard />} />
          <Route path="/parent/weekly/:sendId" element={<WeeklySendPage />} />
          <Route path="/parent/account" element={<AccountPage />} />
        </Route>
      </Route>

      {/* The address a WhatsApp or email message carries: it cannot know the
          reader's role, so it forwards to the same send inside their own shell. */}
      <Route element={<ProtectedRoute roles={["tutor", "admin", "student", "parent"]} />}>
        <Route path="/weekly/:sendId" element={<WeeklySendRedirect />} />
      </Route>

      {/* A real 404, not a silent bounce to "/": a mistyped link should say so. */}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
