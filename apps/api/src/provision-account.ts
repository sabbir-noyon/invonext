import type { Database } from "./database.js";
import { Role } from "./generated/prisma/enums.js";
import { normalizeAuthEmail } from "./auth/auth-input.js";
import { hashPassword } from "./auth/password.js";

export function readProvisionInput(env: NodeJS.ProcessEnv) {
  const email = normalizeAuthEmail(env.PROVISION_EMAIL);
  const name = env.PROVISION_NAME?.trim() ?? "";
  const password = env.PROVISION_PASSWORD ?? "";
  const slug = env.PROVISION_ORGANIZATION_SLUG?.trim() ?? "";
  const organizationName = env.PROVISION_ORGANIZATION_NAME?.trim() ?? "";
  const role = Object.values(Role).find(
    (value) => value === env.PROVISION_ROLE,
  );
  if (
    !email ||
    name.length === 0 ||
    name.length > 120 ||
    password.length < 12 ||
    Buffer.byteLength(password) > 512 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    slug.length > 64 ||
    organizationName.length === 0 ||
    organizationName.length > 120 ||
    !role
  ) {
    throw new Error(
      "Provide valid local account and organization details using the provisioning environment variables.",
    );
  }
  return { email, name, password, slug, organizationName, role };
}

export async function provisionAccount(
  db: Database,
  input: ReturnType<typeof readProvisionInput>,
) {
  const passwordHash = await hashPassword(input.password);
  return db.$transaction(async (tx) => {
    const organization = await tx.organization.upsert({
      where: { slug: input.slug },
      create: { slug: input.slug, name: input.organizationName },
      update: {},
      select: { id: true, name: true },
    });
    if (organization.name !== input.organizationName) {
      throw new Error(
        "The organization identifier already exists with another name.",
      );
    }
    const user = await tx.user.create({
      data: { email: input.email, name: input.name, passwordHash },
      select: { id: true },
    });
    await tx.membership.create({
      data: {
        organizationId: organization.id,
        userId: user.id,
        role: input.role,
      },
    });
    return { userId: user.id, organizationId: organization.id };
  });
}
