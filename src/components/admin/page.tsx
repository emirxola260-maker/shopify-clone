import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";

/** Polaris "Page": title, optional back link, subtitle, primary + secondary actions. */
export function AdminPage({
  title,
  subtitle,
  backHref,
  actions,
  children,
  narrow,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  backHref?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  narrow?: boolean;
}) {
  return (
    <div className={cn("mx-auto w-full px-4 py-5 sm:px-6", narrow ? "max-w-3xl" : "max-w-6xl")}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {backHref && (
            <Link href={backHref} className="grid size-7 place-items-center rounded-md hover:bg-[var(--p-surface-hover)]" aria-label="Back">
              <ArrowLeft className="size-4" />
            </Link>
          )}
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold tracking-tight">{title}</h1>
            {subtitle && <div className="text-sm text-[var(--p-text-subdued)]">{subtitle}</div>}
          </div>
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function Card({ title, actions, children, className, padded = true }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; padded?: boolean }) {
  return (
    <section className={cn("p-card", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {actions}
        </header>
      )}
      <div className={cn(padded && "px-4 pb-4", padded && !title && "pt-4")}>{children}</div>
    </section>
  );
}

export function EmptyState({ heading, children, action, image }: { heading: string; children?: React.ReactNode; action?: React.ReactNode; image?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      {image}
      <h3 className="text-base font-semibold">{heading}</h3>
      {children && <div className="max-w-md text-sm text-[var(--p-text-subdued)]">{children}</div>}
      {action && <div className="mt-2 flex gap-2">{action}</div>}
    </div>
  );
}
