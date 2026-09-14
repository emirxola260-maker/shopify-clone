import * as z from "zod";
import { RESOURCE_ACTIONS, ROLE_NAME_MAX, STAFF_RESOURCES, type ResourceAction, type StaffResource } from "./roles";

/** Server action inputs for Settings › Users and permissions and Settings › Roles. */

export const idSchema = z.string().trim().min(1).max(128);

/** A role name as chosen from the role picker (built-in or custom; existence is checked against the store). */
export const roleChoiceSchema = z.string().trim().min(1, "Choose a role").max(ROLE_NAME_MAX);

export const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().max(254, "Email is too long").pipe(z.email("Enter a valid email address")),
  role: roleChoiceSchema,
});

const actionSchema = z.enum(["read", "write", "refund"]);

export const roleFormSchema = z.object({
  name: z.string().trim().min(1, "Enter a role name").max(ROLE_NAME_MAX, `Use ${ROLE_NAME_MAX} characters or fewer`),
  permissions: z
    .partialRecord(z.enum(STAFF_RESOURCES), z.array(actionSchema).max(3))
    .refine(
      (p) => Object.entries(p).every(([resource, actions]) => (actions ?? []).every((a) => RESOURCE_ACTIONS[resource as StaffResource].includes(a as ResourceAction))),
      "One of the permissions isn't available for that area",
    ),
});

export type RoleFormInput = z.infer<typeof roleFormSchema>;
