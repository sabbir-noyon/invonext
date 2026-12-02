import { IntegrationList } from "../integration-list";

export default async function IntegrationEventsPage({
  searchParams,
}: {
  searchParams: Promise<{ connectorId?: string | string[] }>;
}) {
  const { connectorId } = await searchParams;
  const selected = Array.isArray(connectorId) ? connectorId[0] : connectorId;
  return (
    <IntegrationList
      key={selected ?? "all-connectors"}
      view="events"
      connectorId={selected}
    />
  );
}
