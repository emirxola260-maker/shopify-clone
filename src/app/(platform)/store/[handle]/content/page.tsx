import { redirect } from "next/navigation";
import { suspended } from "@/components/suspended";

export default suspended(async function ContentIndex({ params }: PageProps<"/store/[handle]/content">) {
  const { handle } = await params;
  redirect(`/store/${handle}/content/files`);
}, null);
