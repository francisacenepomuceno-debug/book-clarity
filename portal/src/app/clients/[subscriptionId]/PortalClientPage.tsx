import { ContinuationButtons } from "@/app/ace/Forms";
import { notFound } from "next/navigation";
import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { db } from "@/lib/db";
import { STATUS_LABEL } from "@/domain/clientStatus";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { PortalHeader } from "@/app/PortalHeader";
import { CommissionSection } from "./CommissionSection";
import { NotesSection } from "./NotesSection";
import { LinkPackageForm } from "./PriceSection";
import { ImportedIntakeSection, OnboardingSection } from "./OnboardingSection";
import { QuickbooksInviteSection } from "./QuickbooksInviteSection";
import { MergeSection } from "./MergeSection";
import { SuspensionSection } from "./SuspensionSection";
import { DisputeSection } from "./DisputeSection";
import { PauseSection } from "./PauseSection";
import { ContactDetailsForm } from "./ContactSection";
import { canEditDetails } from "@/clients/details";
import { refreshClientStatus } from "@/stripe/clientStatusSync";

/** Page for a client that has no Stripe subscription yet (e.g. a new ACE client), addressed by portal id. */
export async function PortalClientPage({ clientId, viewer }: { clientId: string; viewer: { name: string; role: Role } }) {
  if (!(await db.client.findUnique({ where: { id: clientId }, select: { id: true } }))) notFound();
  await refreshClientStatus(clientId);
  const client = (await db.client.findUnique({ where: { id: clientId } }))!;
  const pkg = client.packageId ? await db.package.findUnique({ where: { id: client.packageId } }) : null;
  const slot = client.aceSlotId ? await db.aceSlot.findUnique({ where: { id: client.aceSlotId } }) : null;
  const ace = can(viewer.role, "ace.manage");
  const packages = ace ? await db.package.findMany({ orderBy: { name: "asc" } }) : [];
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← All clients</a></p>
        <h2 style={{ marginBottom: 4 }}>{client.name}</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          <span className={`badge s-${client.status}`}>{STATUS_LABEL[client.status]}</span>
          {pkg && <> · {pkg.name}{slot?.customMonthlyCents && can(viewer.role, "clients.viewFinancials") ? ` (${formatUsd(slot.customMonthlyCents)}/mo)` : ""}</>}
          {client.type === "ACE" && client.acePrepaidUntil && <> · Prepaid by ACE until {fmtDate(client.acePrepaidUntil)}</>}
          {client.continuationDecision === "CONTINUING" && " · continuing after month 6"}
          {client.continuationDecision === "ENDING" && " · not continuing after month 6"}
          {client.email && can(viewer.role, "clients.viewFinancials") && <> · {client.email}</>}
        </p>
        {canEditDetails(viewer.role, client) && (
          <section className="panel pad" id="contact">
            <h3>Contact details</h3>
            <ContactDetailsForm clientId={client.id} subscriptionId={client.id} name={client.name} email={client.email ?? ""} phone={client.phone ?? ""} companyName={client.companyName ?? ""} sharedWith={0} inOnboarding={client.status === "ONBOARDING"} />
          </section>
        )}
        {ace && slot && <p><a href={`/ace/${slot.batchId}`}>Open the ACE batch</a></p>}
        {ace && client.type === "ACE" && !client.stripeSubscriptionId && client.acePrepaidUntil && client.status !== "ENDED" && (
          <section className="panel pad">
            <h3>After the ACE months</h3>
            <p className="muted">
              {client.continuationDecision === "CONTINUING"
                ? "Marked continuing: waiting for the client to set up autopay. Send them their link if they haven't done it yet."
                : client.continuationDecision === "ENDING"
                  ? "Marked as not continuing: service ends when the prepaid period ends."
                  : `No decision yet. Nothing is billed until someone marks them continuing and they set up autopay.${client.clientAnswer === "YES" ? " The client has said yes." : client.clientAnswer === "NO" ? " The client has said no." : ""}`}
            </p>
            <ContinuationButtons clientId={client.id} decision={client.continuationDecision} />
          </section>
        )}
        {ace && (
          <section className="panel pad" id="price">
            <h3>Package</h3>
            <p className="muted">Which package this client is on. It decides where their commission lines are grouped, and keeps the 12 paid months together when a new subscription starts.</p>
            <LinkPackageForm
              clientId={client.id}
              subscriptionId={client.stripeSubscriptionId ?? ""}
              packageId={client.packageId}
              packages={packages.map((x) => ({ id: x.id, label: x.isCustom ? `${x.name} (Custom)` : `${x.name} · ${formatUsd(x.monthlyPriceCents)}/mo` }))}
            />
          </section>
        )}
        <SuspensionSection clientId={client.id} role={viewer.role} />
        <DisputeSection clientId={client.id} role={viewer.role} />
        <PauseSection clientId={client.id} role={viewer.role} />
        {can(viewer.role, "onboarding.confirm") && <QuickbooksInviteSection clientId={client.id} />}
        <OnboardingSection clientId={client.id} role={viewer.role} />
        <ImportedIntakeSection clientId={client.id} role={viewer.role} />
        <MergeSection clientId={client.id} role={viewer.role} />
        <NotesSection clientId={client.id} role={viewer.role} />
        <CommissionSection clientId={client.id} formKey={client.id} role={viewer.role} />
      </main>
    </>
  );
}
