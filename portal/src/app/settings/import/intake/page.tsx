import { requirePermission } from "@/auth/permissions";
import { PortalHeader } from "@/app/PortalHeader";
import { IntakeImportForm } from "./Form";

export const dynamic = "force-dynamic";

export default async function IntakeImportPage() {
  const viewer = await requirePermission("onboarding.manage");
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/onboarding">← Onboarding</a></p>
        <h2>Import client intake answers</h2>
        <section className="panel pad">
          <p>Adds the answers from the "BC Client Intake Form Data" sheet to each client's page. In Google Sheets choose <strong>File → Download → Comma-separated values (.csv)</strong>, then upload it here.</p>
          <ul>
            <li>Each row goes to the client with the same email (the contact's, then the payor's), or else the same business name (ignoring LLC/Inc and spacing). If nothing matches exactly, a similar name or email is tried, and those rows are marked for you to check before saving. If an email belongs to several companies, the business name picks the right one.</li>
            <li>Answers are saved as the client typed them, under the portal's own question wording. Only YES/NO is tidied.</li>
            <li>A client who already filled in the portal's intake form is skipped: their own answers stay.</li>
            <li>Nothing changes in onboarding. Nothing is sent to anyone. Importing the same file again just replaces the saved answers.</li>
            <li>The sheet includes tax ID numbers (EIN). They are shown to the same staff who can already see intake answers.</li>
          </ul>
        </section>
        <section className="panel pad"><IntakeImportForm /></section>
      </main>
    </>
  );
}
