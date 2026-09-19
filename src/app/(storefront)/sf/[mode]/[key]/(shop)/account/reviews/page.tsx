import type { Metadata } from "next";
import { suspended } from "@/components/suspended";
import { myReviews } from "@/server/modules/reviews";
import { AccountShell, AccountSkeleton, AccountsUnavailable } from "@/storefront/account/account-shell";
import { requireCustomer } from "@/storefront/account/gate";
import { ReviewList } from "@/storefront/account/review-list";

export const metadata: Metadata = { title: "Reviews", robots: { index: false } };

/**
 * Account › Reviews: what this customer has written about this store's products, and the two things
 * they may do about it — rewrite one, or take it back.
 *
 * Not themed, unlike the orders page: the account template is the order history's, and a customer's
 * own reviews are a list of their words rather than a page a merchant would want to decorate. The
 * shell around it is the same one every other account page uses.
 *
 * Dates cross to the client as ISO strings rather than `Date`s, so the row formats the same moment in
 * UTC wherever it renders — the same rule the storefront's review list follows.
 */
export default suspended(async function AccountReviewsPage({ params }: PageProps<"/sf/[mode]/[key]/account/reviews">) {
  const ctx = await requireCustomer(params, "/account/reviews");
  if (!ctx.available) return <AccountsUnavailable base={ctx.sf.base} />;
  const { sf, customer } = ctx;
  const reviews = await myReviews(sf.store.id, customer.id);

  return (
    <AccountShell base={sf.base} active="reviews" title="Reviews" customer={customer}>
      <ReviewList
        base={sf.base}
        reviews={reviews.map((r) => ({
          id: r.id,
          rating: r.rating,
          title: r.title,
          body: r.body,
          // the name this review is signed with — the store's record of who wrote it, and not the
          // profile name, which a customer may change afterwards without the review following
          authorName: r.authorName,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
          product: r.product,
        }))}
      />
    </AccountShell>
  );
}, <AccountSkeleton />);
