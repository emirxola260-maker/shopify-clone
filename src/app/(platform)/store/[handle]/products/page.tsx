import Link from "next/link";
import { Package } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listProducts, type ProductListQuery } from "@/server/modules/products";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { ProductsIndex } from "./products-index";

export const metadata = { title: "Products" };

const STATUS = { active: "ACTIVE", draft: "DRAFT", archived: "ARCHIVED" } as const;
const SORTS = ["title-asc", "title-desc", "created-desc", "created-asc", "updated-desc", "inventory-asc", "inventory-desc"] as const;

export default suspended(async function ProductsPage({ params, searchParams }: PageProps<"/store/[handle]/products">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const tab = str("status") as keyof typeof STATUS | undefined;
  const sort = SORTS.find((s) => s === str("sort"));
  const query: ProductListQuery = {
    status: tab ? STATUS[tab] : undefined,
    q: str("q"),
    vendor: str("vendor"),
    productType: str("type"),
    tag: str("tag"),
    sort,
    page: Number(str("page") ?? 1) || 1,
  };
  const result = await listProducts(store.id, query);
  const totalAll = Object.values(result.statusCounts).reduce((a, b) => a + (b ?? 0), 0);

  if (totalAll === 0) {
    return (
      <AdminPage title="Products">
        <Card padded={false}>
          <EmptyState
            heading="Add your products"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Package className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={
              <Button asChild>
                <Link href={`/store/${handle}/products/new`}>Add product</Link>
              </Button>
            }
          >
            Start by stocking your store with products your customers will love.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Products"
      actions={
        <Button asChild>
          <Link href={`/store/${handle}/products/new`}>Add product</Link>
        </Button>
      }
    >
      <ProductsIndex
        handle={handle}
        currency={store.currencyCode}
        rows={result.rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }))}
        total={result.total}
        page={result.page}
        pageSize={result.pageSize}
        statusCounts={{ all: totalAll, ...result.statusCounts }}
        tab={tab ?? "all"}
        q={query.q ?? ""}
        sort={sort ?? "title-asc"}
      />
    </AdminPage>
  );
});
