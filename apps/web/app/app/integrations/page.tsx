import {
  readIntegrationFilters,
  type IntegrationSearch,
} from "./integration-data";
import { IntegrationList } from "./integration-list";

export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams: Promise<IntegrationSearch>;
}) {
  return (
    <IntegrationList
      view="connectors"
      filters={readIntegrationFilters("connectors", await searchParams)}
    />
  );
}
