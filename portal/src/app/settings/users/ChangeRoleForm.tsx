"use client";

import { useActionState } from "react";
import type { Role } from "@prisma/client";
import { changeRoleAction } from "@/users/actions";
import { ROLES, ROLE_HELP, ROLE_LABEL } from "@/users/roles";

export function ChangeRoleForm({ userId, name, role }: { userId: string; name: string; role: Role }) {
  const [s, action, pending] = useActionState<{ ok?: boolean; error?: string }, FormData>(changeRoleAction, {});
  return (
    <form
      action={action}
      style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}
      onSubmit={(e) => {
        const next = new FormData(e.currentTarget).get("role") as Role;
        if (next === role || !window.confirm(`Change ${name} from ${ROLE_LABEL[role]} to ${ROLE_LABEL[next]} (${ROLE_HELP[next]})? It takes effect on their next click.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="userId" value={userId} />
      <select name="role" defaultValue={role} aria-label={`User type for ${name}`}>
        {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
      </select>
      <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>{pending ? "Saving…" : "Change"}</button>
      {s.ok && <span className="form-ok">Saved</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
