"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { Globe } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { COUNTRIES } from "@/lib/countries";
import { marketPrice } from "@/lib/commerce/markets";
import { currencyName, currencyOptions } from "@/lib/currencies";
import { formatMoney } from "@/lib/money";
import { toHandle } from "@/lib/handle";
import { createMarketAction, deleteMarketAction, setMarketStatusAction, updateMarketAction } from "./actions";
import { namesSentence, unshippedCountries } from "./shipping-gap";

export type MarketCard = {
  id: string;
  name: string;
  handle: string;
  status: "ACTIVE" | "DRAFT";
  isPrimary: boolean;
  priceAdjustmentPercent: number;
  displayCurrencyCode: string | null;
  displayRate: string | null;
  countries: { code: string; name: string }[];
};

type Draft = { name: string; countryCodes: string[]; status: "ACTIVE" | "DRAFT"; percent: string; displayCurrencyCode: string; displayRate: string };

const blank: Draft = { name: "", countryCodes: [], status: "ACTIVE", percent: "0", displayCurrencyCode: "", displayRate: "" };

/** "3 countries: Iceland, Norway, Denmark" — the list, then the count once it stops being readable. */
function countryLine(countries: { name: string }[]) {
  if (countries.length === 0) return "No countries yet";
  const names = countries.map((c) => c.name);
  const shown = names.slice(0, 3).join(", ");
  return `${names.length} ${names.length === 1 ? "country" : "countries"}: ${shown}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
}

const formatAdjustment = (percent: number) => (percent === 0 ? "Base prices" : `${percent > 0 ? "+" : ""}${percent}%`);

/**
 * Settings › Markets: which countries a store prices differently, and what their buyers are shown.
 * The primary market is the catch-all and stays read-only — it *is* the store's own prices.
 */
export function MarketsManager({
  handle,
  markets,
  storeCurrency,
  shipsToCountryCodes,
  canWrite,
}: {
  handle: string;
  markets: MarketCard[];
  storeCurrency: string;
  /** The countries a delivery zone covers, or **null** when the store ships everywhere. */
  shipsToCountryCodes: string[] | null;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<{ market: MarketCard | null; draft: Draft } | null>(null);
  const [removing, setRemoving] = useState<MarketCard | null>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [countryFilter, setCountryFilter] = useState("");
  const [busy, start] = useTransition();

  const primary = markets.find((m) => m.isPrimary) ?? null;
  const others = markets.filter((m) => !m.isPrimary);
  const currencies = useMemo(() => currencyOptions(storeCurrency).filter((c) => c.code !== storeCurrency), [storeCurrency]);

  /**
   * The store's own currency is not on offer — but a market saved before the store currency changed
   * is sitting on it, and a select with no matching option silently reads as "Store currency". Keep
   * whatever the market actually has in the list, so editing its name can't quietly drop its rate.
   */
  const currencyChoices = (current: string) => (current && !currencies.some((c) => c.code === current) ? [{ code: current, name: currencyName(current) }, ...currencies] : currencies);

  /** Which market already holds each country, so the picker can say so instead of failing on save. */
  const heldBy = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of others) for (const c of m.countries) map.set(c.code, m.name);
    return map;
  }, [others]);

  /**
   * A market names the countries it prices; a delivery zone names the countries the store ships to,
   * and nothing keeps the two in step. A country in a market with no zone behind it reads as a market
   * the store serves, right up to the address step of that buyer's checkout. Null is "ships
   * everywhere" — every store with a rest-of-world zone, so most of them — and warns about nothing.
   */
  const shipsTo = useMemo(() => (shipsToCountryCodes ? new Set(shipsToCountryCodes) : null), [shipsToCountryCodes]);
  const unshipped = (market: MarketCard) => unshippedCountries(market.countries, shipsTo);

  // a store currency changed after a market was made leaves that market quoting itself
  const staleCurrency = others.filter((m) => m.displayCurrencyCode === storeCurrency);
  const converting = others.filter((m) => m.displayCurrencyCode && m.displayCurrencyCode !== storeCurrency);

  const open = (market: MarketCard | null) => {
    setErrors({});
    setFormError(null);
    setCountryFilter("");
    setEditing({
      market,
      draft: market
        ? {
            name: market.name,
            countryCodes: market.countries.map((c) => c.code),
            status: market.status,
            percent: String(market.priceAdjustmentPercent),
            displayCurrencyCode: market.displayCurrencyCode ?? "",
            displayRate: market.displayRate ?? "",
          }
        : blank,
    });
  };

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, [key]: value } } : e));

  const save = () =>
    start(async () => {
      if (!editing) return;
      const { market, draft } = editing;
      const input = {
        name: draft.name,
        countryCodes: draft.countryCodes,
        status: draft.status,
        priceAdjustmentPercent: Number(draft.percent.trim().replace(",", ".").replace(/%$/, "")),
        displayCurrencyCode: draft.displayCurrencyCode || null,
        displayRate: draft.displayRate || null,
      };
      const res = market ? await updateMarketAction(handle, market.id, input) : await createMarketAction(handle, input);
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        setFormError(res.fieldErrors ? null : res.error);
        if (!res.fieldErrors) toast.error(res.error);
        return;
      }
      setEditing(null);
      toast.success(market ? "Market saved" : `${res.data.name} added`);
      router.refresh();
    });

  const toggle = (market: MarketCard) =>
    start(async () => {
      const next = market.status === "ACTIVE" ? "DRAFT" : "ACTIVE";
      const res = await setMarketStatusAction(handle, market.id, next);
      if (!res.ok) return void toast.error(res.error);
      toast.success(next === "ACTIVE" ? `${market.name} is live` : `${market.name} is a draft again`);
      router.refresh();
    });

  const remove = () =>
    start(async () => {
      if (!removing) return;
      const res = await deleteMarketAction(handle, removing.id);
      if (!res.ok) return void toast.error(res.error);
      setRemoving(null);
      toast.success(`${res.data.name} removed`);
      router.refresh();
    });

  const addButton = (
    <Button onClick={() => open(null)} disabled={busy}>
      Add market
    </Button>
  );

  return (
    <AdminPage title="Markets" subtitle="Price a group of countries differently, and show their buyers a currency they recognise." actions={canWrite ? addButton : undefined}>
      <div className="space-y-4">
        <Card title="Primary market">
          <div className="space-y-2 text-[13px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{primary?.name ?? "Primary market"}</span>
              <StatusBadge tone="success">Active</StatusBadge>
              <StatusBadge>{storeCurrency}</StatusBadge>
              <StatusBadge>Base prices</StatusBadge>
            </div>
            <p className="text-[var(--p-text-subdued)]">Rest of world — every country you haven&rsquo;t given its own market.</p>
            <p className="text-[var(--p-text-subdued)]">
              It can&rsquo;t be edited, turned off or removed: your product prices <em>are</em> this market&rsquo;s prices, and every other market is a percentage of them.
            </p>
          </div>
        </Card>

        {staleCurrency.length > 0 && (
          <Card title="Check your exchange rates">
            <p className="text-[13px] text-[var(--p-critical)]">
              {staleCurrency.map((m) => m.name).join(", ")} {staleCurrency.length === 1 ? "shows" : "show"} {storeCurrency}, which is now your store&rsquo;s own currency — its rate is being ignored. Edit the market
              to pick another currency or drop the rate.
            </p>
          </Card>
        )}

        {others.length === 0 ? (
          <Card padded={false}>
            <EmptyState
              heading="No other markets yet"
              image={
                <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                  <Globe className="size-6 text-[var(--p-text-subdued)]" />
                </span>
              }
              action={canWrite ? addButton : undefined}
            >
              Add one to charge a group of countries a little more or a little less, and to show them prices in their own currency.
            </EmptyState>
          </Card>
        ) : (
          <Card title="Other markets" padded={false}>
            <ul className="divide-y divide-[var(--p-border)] border-t border-[var(--p-border)]">
              {others.map((market) => {
                const gap = unshipped(market);
                return (
                  <li key={market.id} className="space-y-2 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium">{market.name}</span>
                      {market.status === "ACTIVE" ? <StatusBadge tone="success">Active</StatusBadge> : <StatusBadge tone="info">Draft</StatusBadge>}
                      <StatusBadge tone={market.priceAdjustmentPercent === 0 ? "neutral" : "warning"}>{formatAdjustment(market.priceAdjustmentPercent)}</StatusBadge>
                      <StatusBadge>{market.displayCurrencyCode ? `${market.displayCurrencyCode}, 1 ${storeCurrency} = ${market.displayRate}` : storeCurrency}</StatusBadge>
                      {canWrite && (
                        <span className="ml-auto flex flex-wrap gap-2">
                          <Button variant="outline" size="sm" disabled={busy} onClick={() => open(market)}>
                            Edit
                          </Button>
                          <Button variant="outline" size="sm" disabled={busy} onClick={() => toggle(market)}>
                            {market.status === "ACTIVE" ? "Deactivate" : "Activate"}
                          </Button>
                          <Button variant="ghost" size="sm" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setRemoving(market)}>
                            Delete
                          </Button>
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--p-text-subdued)]">{countryLine(market.countries)}</p>
                    {gap.length > 0 && (
                      <p className="text-xs text-[var(--p-critical)]">
                        {namesSentence(gap)} {gap.length === 1 ? "is" : "are"} in this market, but no shipping zone covers {gap.length === 1 ? "it" : "them"}, so a buyer there can&rsquo;t check out. Add{" "}
                        {gap.length === 1 ? "it" : "them"} to a zone in Settings &rsaquo; Shipping and delivery.
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}

        {converting.length > 0 && (
          <Card title="About the rates you type">
            <p className="text-[13px] text-[var(--p-text-subdued)]">
              Every rate here is quoted per 1 {storeCurrency} and is yours to maintain — Shopcraft never fetches one. Buyers are shown an approximation and told the charge is in {storeCurrency}, so a stale
              rate misprints a catalogue figure and can never mis-charge an order. If you change your store currency in Settings &rsaquo; Store details, come back and retype every rate.
            </p>
          </Card>
        )}
      </div>

      <Dialog open={editing !== null} onOpenChange={(o) => !o && !busy && setEditing(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editing?.market ? "Edit market" : "Add market"}</DialogTitle>
            <DialogDescription>Buyers in these countries pay your product price plus the adjustment, in {storeCurrency}.</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
              <Field label="Name" htmlFor="market-name" error={errors.name?.[0]} help={editing.draft.name ? `Handle: ${toHandle(editing.draft.name) || "market"}` : undefined}>
                <Input id="market-name" value={editing.draft.name} maxLength={60} disabled={busy} onChange={(e) => set("name", e.target.value)} />
              </Field>

              <Field label="Countries" error={errors.countryCodes?.[0]} help="A country belongs to one market. The rest stay in your primary market.">
                <div className="space-y-2">
                  <Input aria-label="Search countries" placeholder="Search countries" value={countryFilter} disabled={busy} onChange={(e) => setCountryFilter(e.target.value)} />
                  <div className="max-h-44 overflow-y-auto rounded-md border border-[var(--p-border)] p-2">
                    {COUNTRIES.filter((c) => c.name.toLowerCase().includes(countryFilter.trim().toLowerCase())).map((c) => {
                      const owner = heldBy.get(c.code);
                      const mine = editing.market ? editing.market.countries.some((x) => x.code === c.code) : false;
                      const blocked = Boolean(owner) && !mine;
                      return (
                        <label key={c.code} className="flex items-center gap-2 py-0.5 text-[13px]">
                          <input
                            type="checkbox"
                            aria-label={c.name}
                            checked={editing.draft.countryCodes.includes(c.code)}
                            disabled={busy || blocked}
                            onChange={(e) => set("countryCodes", e.target.checked ? [...editing.draft.countryCodes, c.code] : editing.draft.countryCodes.filter((x) => x !== c.code))}
                          />
                          <span className={blocked ? "text-[var(--p-text-subdued)]" : undefined}>
                            {c.name} {blocked && <span className="text-xs">— in {owner}</span>}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  {editing.draft.countryCodes.length > 0 && <p className="text-xs text-[var(--p-text-subdued)]">{editing.draft.countryCodes.length} selected</p>}
                </div>
              </Field>

              <Field label="Status" htmlFor="market-status" help="A draft market is configured but nothing is routed to it.">
                <select
                  id="market-status"
                  className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
                  value={editing.draft.status}
                  disabled={busy}
                  onChange={(e) => set("status", e.target.value as Draft["status"])}
                >
                  <option value="ACTIVE">Active</option>
                  <option value="DRAFT">Draft</option>
                </select>
              </Field>

              <Field label="Price adjustment" htmlFor="market-adjustment" error={errors.priceAdjustmentPercent?.[0]} help={<AdjustmentExample percent={editing.draft.percent} currency={storeCurrency} />}>
                <div className="relative">
                  <Input id="market-adjustment" inputMode="decimal" className="pr-8" value={editing.draft.percent} disabled={busy} onChange={(e) => set("percent", e.target.value)} />
                  <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-[var(--p-text-subdued)]">
                    %
                  </span>
                </div>
              </Field>

              <Field label="Display currency" htmlFor="market-currency" error={errors.displayCurrencyCode?.[0]}>
                <select
                  id="market-currency"
                  className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
                  value={editing.draft.displayCurrencyCode}
                  disabled={busy}
                  onChange={(e) => set("displayCurrencyCode", e.target.value)}
                >
                  <option value="">Store currency ({storeCurrency})</option>
                  {currencyChoices(editing.draft.displayCurrencyCode).map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </select>
              </Field>

              {editing.draft.displayCurrencyCode && (
                <Field
                  label={`Exchange rate (1 ${storeCurrency} = ? ${editing.draft.displayCurrencyCode})`}
                  htmlFor="market-rate"
                  error={errors.displayRate?.[0]}
                  help={`A fixed rate you maintain — Shopcraft never fetches one. Buyers see ${currencyName(editing.draft.displayCurrencyCode)} as an approximation and are charged in ${storeCurrency}.`}
                >
                  <Input id="market-rate" inputMode="decimal" placeholder="1.085" value={editing.draft.displayRate} disabled={busy} onChange={(e) => set("displayRate", e.target.value)} />
                </Field>
              )}

              {formError && <p className="text-xs text-[var(--p-critical)]">{formError}</p>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy}>
              {busy ? "Saving…" : editing?.market ? "Save" : "Add market"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && !busy && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing ? `${removing.countries.map((c) => c.name).join(", ") || "Its countries"} go back to your primary market and see your product prices in ${storeCurrency}. Orders already placed keep the prices they were bought at.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {busy ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}

/** "$50.00 → $55.00": the adjustment on a round number, while the merchant types it. */
function AdjustmentExample({ percent, currency }: { percent: string; currency: string }) {
  const value = Number(percent.trim().replace(",", ".").replace(/%$/, ""));
  if (!Number.isFinite(value) || value === 0) return <>Buyers in this market pay your product price.</>;
  const from = 5000;
  // the same function the storefront and the checkout price with, so the preview can't drift from them
  const to = marketPrice(from, Math.round(value * 100));
  return (
    <>
      {formatMoney(from, currency)} → {formatMoney(to, currency)}
    </>
  );
}
