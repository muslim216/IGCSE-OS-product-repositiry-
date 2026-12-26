import { Link, Navigate, useLocation } from "react-router-dom";
import TimezoneSetting from "./TimezoneSetting";
import CustomCriteriaSetting from "./CustomCriteriaSetting";
import IntegrationsSetting from "./IntegrationsSetting";
import WeeklySendSetting from "./WeeklySendSetting";
import MessagesSetting from "./MessagesSetting";
import MyTimezoneSetting from "../components/MyTimezoneSetting";
import ChangePasswordForm from "../components/ChangePasswordForm";
import { PageHeader } from "../components/page";
import SetupState from "./SetupState";
import { hashTarget, PlainSection, SectionedLayout } from "./SectionedPage";
import { SUBJECT_SETUP_SECTIONS } from "./SubjectSetupPage";

/**
 * The tutor's account settings, as sections of one page. It used to be five
 * separate pages parked on the Library shelf beside the teaching material; the
 * coherence pass folded them into this page, composing each in whole rather
 * than rewriting it (EmbeddedPageContext turns a PageHeader into a section
 * heading).
 *
 * Everything that belongs to a subject (teaching guidance, marking rules, grade
 * boundaries, mistake categories, preferences) then moved to Subject setup
 * (9.3a, owner decision 2026-10-05), leaving what belongs to the tutor: the
 * messages Avora sends and the account half. A link to one of the moved
 * sections (`/tutor/settings#boundaries`, from two days of bookmarks and the
 * old redirects) is forwarded there, so it still lands.
 *
 * This was `ClassroomSettingsPage` until 0.5 (AV-58) hid the Google Classroom
 * surface; the account half (time zones, criteria, integrations) stays last.
 *
 * One section is open at a time, as on Subjects (T-138), so a link about the
 * account half must name it: `/tutor/settings#account`.
 */
export const SETTINGS_SECTIONS = [
  { id: "messages", label: "Messages" },
  { id: "account", label: "Account and integrations" },
] as const;

const MOVED_TO_SUBJECT_SETUP = new Set<string>(SUBJECT_SETUP_SECTIONS.map((s) => s.id));

export default function SettingsPage() {
  const { hash, search } = useLocation();

  const moved = hashTarget(hash);
  if (MOVED_TO_SUBJECT_SETUP.has(moved)) {
    return <Navigate to={{ pathname: "/tutor/subject-setup", search, hash }} replace />;
  }

  return (
    <div>
      <PageHeader
        title="Settings"
        description="The messages Avora sends you, and the time zones, criteria and integrations behind your account. What belongs to a subject is in Subjects."
      />
      {/* The server's word on whether weekday, hour and AI language are still on
          Avora's defaults; nothing is shown while that is unknown. */}
      <div className="mb-6 flex flex-wrap items-center gap-2 text-sm text-ink-500 empty:hidden">
        <SetupState account prefix="Weekly send day and AI language" />
      </div>
      <p className="mb-6 text-sm">
        <Link to="/tutor/tour" className="font-medium text-brand-600 hover:text-brand-700">
          Take the tour again
        </Link>{" "}
        <span className="text-ink-500">A short look round, on a sample class.</span>
      </p>
      <SectionedLayout label="Settings sections" sections={SETTINGS_SECTIONS}>
        <PlainSection id="messages" label="Messages">
          <div className="space-y-6">
            <WeeklySendSetting />
            <MessagesSetting />
          </div>
        </PlainSection>
        <PlainSection id="account" label="Account and integrations">
          <div className="space-y-6">
            <TimezoneSetting />
            <MyTimezoneSetting />
            <ChangePasswordForm />
            <CustomCriteriaSetting />
            <IntegrationsSetting />
          </div>
        </PlainSection>
      </SectionedLayout>
    </div>
  );
}
