import { requireStoreOrRedirect } from "@/server/session";
import { customerTagSuggestions } from "@/server/modules/customers";
import { suspended } from "@/components/suspended";
import { CustomerForm } from "./customer-form";

export const metadata = { title: "New customer" };

export default suspended(async function NewCustomerPage({ params }: PageProps<"/store/[handle]/customers/new">) {
  const { handle } = await params;
  // creating customers needs the write permission (the action re-checks it)
  const { store } = await requireStoreOrRedirect(handle, { customers: ["write"] });
  const tagSuggestions = await customerTagSuggestions(store.id);
  return <CustomerForm handle={handle} defaultCountry={store.countryCode ?? "US"} tagSuggestions={tagSuggestions} />;
});
