import { redirect } from "next/navigation";
import { getSession } from "@/server/session";

export default async function PlatformIndex() {
  const session = await getSession();
  redirect(session ? "/stores" : "/login");
}
