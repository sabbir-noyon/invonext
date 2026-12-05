import {
  readIntegrationFilters,
  readIntegrationPage,
  type IntegrationSearch,
} from "../../integration-data";
import { EventDetail } from "./event-detail";

export default async function IntegrationEventPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<IntegrationSearch>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  return (
    <EventDetail
      key={id}
      id={id}
      returnFilters={readIntegrationFilters("events", search)}
      attemptPage={readIntegrationPage(search.attemptPage)}
    />
  );
}
