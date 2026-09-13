import nodemailer, { type Transporter } from "nodemailer";
import { Resend } from "resend";

export type SendEmailInput = {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  replyTo?: string;
};

const defaultFrom = process.env.EMAIL_FROM ?? "Shopify Clone <no-reply@localhost>";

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

/**
 * Single email entry point. Resend when RESEND_API_KEY is set, otherwise SMTP
 * (Mailpit from the Supabase local stack in development).
 */
export async function sendEmail(input: SendEmailInput): Promise<{ id?: string }> {
  const from = input.from ?? defaultFrom;
  if (process.env.RESEND_API_KEY) {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { data, error } = await resend.emails.send({
      from,
      to: Array.isArray(input.to) ? input.to : [input.to],
      subject: input.subject,
      html: input.html,
      text: input.text,
      replyTo: input.replyTo,
    });
    if (error) throw new Error(`Resend: ${error.message}`);
    return { id: data?.id };
  }
  const info = await smtp().sendMail({
    from,
    to: input.to,
    subject: input.subject,
    html: input.html,
    text: input.text,
    replyTo: input.replyTo,
  });
  return { id: info.messageId };
}
