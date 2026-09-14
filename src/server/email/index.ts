import nodemailer, { type Transporter } from "nodemailer";
import { Resend } from "resend";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PLATFORM_NAME } from "@/lib/brand";

export type SendEmailInput = {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  replyTo?: string;
};

const defaultFrom = process.env.EMAIL_FROM ?? `${PLATFORM_NAME} <no-reply@localhost>`;

/**
 * Transport selection (EMAIL_TRANSPORT):
 *  - "resend": Resend API (production; needs RESEND_API_KEY)
 *  - "smtp":   SMTP, e.g. Mailpit from the Supabase local stack
 *  - "file":   write each email to .data/mail/*.json, readable at /dev/mail (default in development)
 */
function transport(): "resend" | "smtp" | "file" {
  const t = process.env.EMAIL_TRANSPORT;
  if (t === "resend" || t === "smtp" || t === "file") return t;
  if (process.env.RESEND_API_KEY) return "resend";
  return process.env.NODE_ENV === "production" ? "smtp" : "file";
}

let transporter: Transporter | null = null;
function smtp() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST ?? "127.0.0.1",
      port: Number(process.env.SMTP_PORT ?? 54325),
      secure: false,
      ignoreTLS: true,
    });
  }
  return transporter;
}

export const DEV_MAIL_DIR = path.join(process.cwd(), ".data", "mail");

/** Single email entry point for the whole platform. */
export async function sendEmail(input: SendEmailInput): Promise<{ id?: string }> {
  const from = input.from ?? defaultFrom;
  const to = Array.isArray(input.to) ? input.to : [input.to];
  const mode = transport();

  if (mode === "resend") {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { data, error } = await resend.emails.send({ from, to, subject: input.subject, html: input.html, text: input.text, replyTo: input.replyTo });
    if (error) throw new Error(`Resend: ${error.message}`);
    return { id: data?.id };
  }

  if (mode === "smtp") {
    const info = await smtp().sendMail({ from, to, subject: input.subject, html: input.html, text: input.text, replyTo: input.replyTo });
    return { id: info.messageId };
  }

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await mkdir(DEV_MAIL_DIR, { recursive: true });
  await writeFile(path.join(DEV_MAIL_DIR, `${id}.json`), JSON.stringify({ id, from, to, subject: input.subject, html: input.html, text: input.text, sentAt: new Date().toISOString() }, null, 2));
  console.log(`[email:file] to=${to.join(",")} subject="${input.subject}" → /dev/mail`);
  return { id };
}
