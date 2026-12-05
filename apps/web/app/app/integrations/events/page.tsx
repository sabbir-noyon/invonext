import {
  readIntegrationFilters,
  type IntegrationSearch,
} from "../integration-data";
import { IntegrationList } from "../integration-list";

export default async function IntegrationEventsPage({
  searchParams,
}: {
  searchParams: Promise<IntegrationSearch>;
}) {
  return (
    <IntegrationList
      view="events"
      filters={readIntegrationFilters("events", await searchParams)}
    />
  );
}
