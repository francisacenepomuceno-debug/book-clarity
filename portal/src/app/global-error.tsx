"use client";

/** Last-resort page when the whole layout fails to render; it must bring its own <html> and <body>. */
export default function GlobalError() {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: 480, margin: "80px auto", padding: "0 16px" }}>
        <h1>Something went wrong</h1>
        <p>The portal hit an error. Try again in a moment, and tell the Super Admin if it keeps happening.</p>
        <p><a href="/">Back to the dashboard</a></p>
      </body>
    </html>
  );
}
