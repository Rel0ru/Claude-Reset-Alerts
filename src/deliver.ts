const MAX_ATTEMPTS = 12;

interface Row {
  id: string; subject: string; body: string; attempts: number;
  imessage_only: number; email_at: number | null; imessage_at: number | null; imessage_error: string | null;
}

class Disconnected extends Error {}

async function sendIMessage(env: Env, m: Row): Promise<void> {
  const res = await fetch(`https://inkbox.ai/api/v1/imessage/messages?agent_identity_id=${env.INKBOX_IDENTITY_ID}`, {
    method: "POST",
    headers: {
      "X-API-Key": env.INKBOX_KEY,
      "content-type": "application/json",
      "Idempotency-Key": m.id,
    },
    body: JSON.stringify({ to: env.ALERT_PHONE, text: `${m.subject}\n\n${m.body}` }),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.ok) return;
  const detail = (await res.text()).slice(0, 300);
  // Inkbox drops a link after 14 days without a message. Only a text from the phone restores it.
  if (/imessage_connection_expired|imessage_no_assignment/.test(detail)) throw new Disconnected(detail);
  throw new Error(`Inkbox HTTP ${res.status}: ${detail}`);
}

/** Sends everything in the outbox by iMessage and email. A failed channel is retried on the next run. */
export async function deliver(env: Env, now: number): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM messages
     WHERE attempts < ? AND ((email_at IS NULL AND imessage_only = 0) OR (imessage_at IS NULL AND imessage_error IS NULL))
     ORDER BY created_at LIMIT 20`,
  ).bind(MAX_ATTEMPTS).all<Row>();

  for (const m of results) {
    let { email_at: emailAt, imessage_at: imessageAt, imessage_error: imessageError } = m;
    const errors: string[] = [];

    if (imessageAt === null && imessageError === null) {
      try {
        await sendIMessage(env, m);
        imessageAt = now;
      } catch (e) {
        if (e instanceof Disconnected) imessageError = "disconnected";
        else errors.push(String(e));
      }
    }
    if (emailAt === null && !m.imessage_only) {
      try {
        const trouble = imessageError === "disconnected" ? env.IMESSAGE_RECONNECT : errors[0] && `The text version failed. ${errors[0].slice(0, 120)}`;
        await env.EMAIL.send({
          from: { email: env.EMAIL_FROM, name: "Claude alerts" },
          to: env.ALERT_EMAIL,
          subject: m.subject,
          text: trouble ? `${m.body}\n\n--\n${trouble}` : m.body,
        });
        emailAt = now;
      } catch (e) {
        errors.push(String(e));
      }
    }

    const error = errors.join("; ") || null;
    await env.DB.prepare(
      "UPDATE messages SET email_at = ?, imessage_at = ?, imessage_error = ?, last_error = ?, attempts = attempts + 1 WHERE id = ?",
    ).bind(emailAt, imessageAt, imessageError, error, m.id).run();
    console[error ? "error" : "log"](
      JSON.stringify({ event: "delivery", id: m.id, subject: m.subject, email: emailAt !== null, imessage: imessageError ?? imessageAt !== null, error }),
    );
  }
}
