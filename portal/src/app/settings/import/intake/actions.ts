"use server";

import { revalidatePath } from "next/cache";
import { applyIntakeImport, planIntakeImport, type IntakeProblem, type IntakeReady } from "@/migration/intakeImport";

export type IntakeImportState = { csv?: string; ready?: IntakeReady[]; skipped?: IntakeProblem[]; problems?: IntakeProblem[]; rows?: number; applied?: number; names?: string[]; error?: string };

export async function importIntakeAction(_: IntakeImportState, f: FormData): Promise<IntakeImportState> {
  try {
    const step = String(f.get("step") ?? "preview");
    let csv = String(f.get("csv") ?? "");
    const file = f.get("file");
    if (step !== "apply" && file instanceof File && file.size > 0) {
      if (file.size > 2_000_000) return { error: "That file is too big (2 MB max)." };
      csv = await file.text();
    }
    if (!csv.trim()) return { error: "Choose the CSV file (or paste the rows)." };
    const plan = await planIntakeImport(csv);
    if (plan.error) return { csv, error: plan.error };
    if (step !== "apply") return { csv, ...plan };
    const res = await applyIntakeImport(plan.ready);
    revalidatePath("/clients", "layout");
    return { csv, skipped: plan.skipped, problems: plan.problems, applied: res.applied, names: res.names };
  } catch (e) {
    return { error: (e as Error).message.startsWith("Forbidden") ? "You don't have permission to do that." : (e as Error).message };
  }
}
