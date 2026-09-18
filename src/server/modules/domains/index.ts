import "server-only";
import { promises as dns } from "node:dns";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { classifyHost, ROOT_DOMAIN } from "@/lib/hosts";
import { domainHostSchema } from "@/lib/schemas/domain";
import { actorEventColumns, actorLabel, type ActorInput } from "@/server/modules/staff/actor";

/**
 * Custom domains (docs/PLAN.md A.18). A merchant points their own domain at the platform, proves it
 * is theirs with a TXT record, and one of their domains is the primary one every other address
 * redirects to. On Vercel the domain is added to the project and Vercel's own check is used as
 * well; anywhere else the DNS records are checked directly, which is all a merchant can act on.
 */

export const TXT_PREFIX = "_shopcraft-challenge";
const A_RECORD = process.env.PLATFORM_IP ?? "76.76.21.21";
const MAX_DOMAINS = 20;

/** What the merchant has to put in their DNS, in the order the admin lists it. */
export function dnsRecords(host: string, token: string) {
  const apex = host.split(".").length === 2;
  return [
    { type: "TXT", name: `${TXT_PREFIX}.${host}`, value: token, purpose: "Proves the domain is yours" },
    apex
      ? { type: "A", name: host, value: A_RECORD, purpose: "Points the domain at your store" }
      : { type: "CNAME", name: host, value: `cname.${ROOT_DOMAIN.split(":")[0]}`, purpose: "Points the domain at your store" },
  ];
}

export async function listDomains(storeId: string) {
  const domains = await db.domain.findMany({ where: { storeId }, orderBy: [{ isPrimary: "desc" }, { host: "asc" }] });
  return domains.map((d) => ({ ...d, records: dnsRecords(d.host, d.verificationToken) }));
}

export const getDomain = (storeId: string, id: string) => db.domain.findFirst({ where: { id, storeId } });

/** The address every other one redirects to, when the merchant has chosen one. */
export async function primaryDomain(storeId: string) {
  return db.domain.findFirst({ where: { storeId, isPrimary: true, verificationStatus: "VERIFIED" }, select: { host: true, redirectToPrimary: true } });
}

export async function addDomain(storeId: string, rawHost: unknown, actor: ActorInput = null) {
  const host = domainHostSchema.parse(rawHost);
  if (classifyHost(host).kind !== "custom-domain") throw new UserError(`${host} belongs to the platform. Connect a domain you own.`);
  const taken = await db.domain.findUnique({ where: { host }, select: { storeId: true } });
  if (taken) throw new UserError(taken.storeId === storeId ? `${host} is already connected to this store` : `${host} is connected to another store`);
  if ((await db.domain.count({ where: { storeId } })) >= MAX_DOMAINS) throw new UserError(`A store can have ${MAX_DOMAINS} domains. Remove one you no longer use.`);

  const domain = await db.domain.create({ data: { storeId, host, isPrimary: false } });
  const { addToVercel, vercelConfigured } = await import("./vercel");
  if (vercelConfigured()) {
    const added = await addToVercel(host);
    if (added.ok) await db.domain.update({ where: { id: domain.id }, data: { vercelDomainAdded: true } });
  }
  await logDomainEvent(storeId, "domain_added", `${actorLabel(actor) ?? "Someone"} connected the domain ${host}`, actor);
  return domain;
}

/**
 * Check the domain now: the TXT record has to carry this domain's token, and — on Vercel — the
 * project has to be serving it. A domain that passes is the store's primary one if it is the first.
 */
export async function verifyDomain(storeId: string, id: string, actor: ActorInput = null) {
  const domain = await db.domain.findFirst({ where: { id, storeId } });
  if (!domain) throw new UserError("Domain not found");

  const txtFound = await hasChallengeRecord(domain.host, domain.verificationToken);
  let note: string | null = txtFound ? null : `No ${TXT_PREFIX} TXT record with this domain's value was found. DNS changes can take a while to spread.`;
  let serving = true;

  const { checkVercel, vercelConfigured } = await import("./vercel");
  if (txtFound && vercelConfigured()) {
    const vercel = await checkVercel(domain.host);
    serving = vercel.verified;
    if (!serving) note = vercel.misconfigured ? "The TXT record is there, but the domain isn't pointing here yet." : (vercel.note ?? "Vercel hasn't finished checking this domain.");
  }

  const verified = txtFound && serving;
  const first = verified && !(await db.domain.findFirst({ where: { storeId, isPrimary: true, verificationStatus: "VERIFIED" }, select: { id: true } }));
  const updated = await db.domain.update({
    where: { id: domain.id },
    data: {
      verificationStatus: verified ? "VERIFIED" : "FAILED",
      sslEnabled: verified,
      ...(first ? { isPrimary: true } : {}),
    },
  });
  if (verified && domain.verificationStatus !== "VERIFIED") await logDomainEvent(storeId, "domain_verified", `${actorLabel(actor) ?? "Someone"} verified the domain ${domain.host}`, actor);
  invalidate(tags.store(storeId));
  return { domain: updated, verified, note };
}

/** One primary domain per store: the others keep working and (unless turned off) redirect to it. */
export async function setPrimaryDomain(storeId: string, id: string, actor: ActorInput = null) {
  const domain = await db.domain.findFirst({ where: { id, storeId } });
  if (!domain) throw new UserError("Domain not found");
  if (domain.verificationStatus !== "VERIFIED") throw new UserError("Verify the domain before making it your primary address");
  await db.$transaction([
    db.domain.updateMany({ where: { storeId, isPrimary: true }, data: { isPrimary: false } }),
    db.domain.update({ where: { id: domain.id }, data: { isPrimary: true } }),
  ]);
  await logDomainEvent(storeId, "domain_primary", `${actorLabel(actor) ?? "Someone"} made ${domain.host} the primary domain`, actor);
  invalidate(tags.store(storeId));
  return domain;
}

export async function setRedirectToPrimary(storeId: string, id: string, redirect: boolean) {
  const domain = await db.domain.findFirst({ where: { id, storeId }, select: { id: true } });
  if (!domain) throw new UserError("Domain not found");
  const updated = await db.domain.update({ where: { id: domain.id }, data: { redirectToPrimary: redirect } });
  invalidate(tags.store(storeId));
  return updated;
}

export async function removeDomain(storeId: string, id: string, actor: ActorInput = null) {
  const domain = await db.domain.findFirst({ where: { id, storeId } });
  if (!domain) throw new UserError("Domain not found");
  const { removeFromVercel, vercelConfigured } = await import("./vercel");
  if (domain.vercelDomainAdded && vercelConfigured()) await removeFromVercel(domain.host);
  await db.domain.delete({ where: { id: domain.id } });
  await logDomainEvent(storeId, "domain_removed", `${actorLabel(actor) ?? "Someone"} removed the domain ${domain.host}`, actor);
  invalidate(tags.store(storeId));
  return { host: domain.host };
}

/** True when the domain's TXT challenge carries this domain's token. */
async function hasChallengeRecord(host: string, token: string) {
  try {
    const records = await dns.resolveTxt(`${TXT_PREFIX}.${host}`);
    return records.some((parts) => parts.join("").trim() === token);
  } catch {
    return false;
  }
}

function logDomainEvent(storeId: string, action: string, message: string, actor: ActorInput) {
  return db.event.create({
    data: { storeId, subjectType: "STORE", subjectId: storeId, action, message, ...actorEventColumns(actor) },
  });
}
