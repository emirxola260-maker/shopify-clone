import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { suspended } from "@/components/suspended";

export default suspended(async function PlatformIndex() {
  const session = await getSession();
  redirect(session ? "/stores" : "/login");
}, null);
