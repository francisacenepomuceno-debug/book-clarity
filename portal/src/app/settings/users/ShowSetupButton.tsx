"use client";

import { useActionState, useEffect, useState } from "react";
import QRCode from "qrcode";
import { showSetupAction, type SetupState } from "@/users/actions";

export function ShowSetupButton({ userId }: { userId: string }) {
  const [state, action, pending] = useActionState<SetupState, FormData>(showSetupAction, {});
  const [qr, setQr] = useState<string | null>(null);
  const url = state.setup?.otpauthUrl;
  useEffect(() => {
    if (url) QRCode.toDataURL(url).then(setQr);
  }, [url]);
  return (
    <>
      <form action={action} style={{ display: "inline" }}>
        <input type="hidden" name="userId" value={userId} />
        <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>Show authenticator</button>
        {state.error && <span className="form-error"> {state.error}</span>}
      </form>
      {state.setup && (
        <div className="creds">
          <p>Authenticator setup for {state.setup.name}. Share it privately.</p>
          <dl>
            <dt>Email</dt><dd><code>{state.setup.email}</code></dd>
            <dt>Authenticator key</dt><dd><code>{state.setup.totpSecret}</code></dd>
          </dl>
          {qr && (
            <>
              <p>Scan with Google Authenticator, Microsoft Authenticator or 1Password:</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qr} alt="Authenticator QR code" width={180} height={180} />
            </>
          )}
        </div>
      )}
    </>
  );
}
