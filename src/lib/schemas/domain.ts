import * as z from "zod";

/** A host a merchant can connect: "shop.example.com", never a URL, a port or a path. */
export const domainHostSchema = z
  .string()
  .trim()
  .min(1, "Enter a domain")
  .max(253, "That domain is too long")
  .transform((v) =>
    v
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
      .replace(/\.$/, ""),
  )
  .refine((v) => !v.includes(":"), "Leave the port out")
  .refine((v) => /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v), "Enter a domain like shop.example.com");

export const domainInputSchema = z.object({ host: domainHostSchema });
export type DomainInput = z.infer<typeof domainInputSchema>;
