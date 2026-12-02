import { EventDetail } from "./event-detail";

export default async function IntegrationEventPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <EventDetail key={id} id={id} />;
}
