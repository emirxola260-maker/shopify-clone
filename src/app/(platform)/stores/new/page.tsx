import { requireUserOrRedirect } from "@/server/session";
import { AuthCard } from "@/components/platform/auth-card";
import { CreateStoreForm } from "./create-store-form";
import { CardSkeleton, suspended } from "@/components/suspended";

export const metadata = { title: "Create store" };

export default suspended(async function NewStorePage() {
  await requireUserOrRedirect("/stores/new");
  return (
    <AuthCard title="Create a store" subtitle="You can change these details later in Settings">
      <CreateStoreForm />
    </AuthCard>
  );
}, <CardSkeleton />);
