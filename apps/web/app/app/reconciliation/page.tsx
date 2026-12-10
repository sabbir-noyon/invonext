import { ReconciliationWorkspace } from "./workspace";

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { scope, cursor } = await searchParams;
  return (
    <ReconciliationWorkspace
      scope={scope === "integration" ? "integration" : "inventory"}
      cursor={
        typeof cursor === "string" && cursor.length <= 512 ? cursor : undefined
      }
    />
  );
}
