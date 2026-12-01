import { SalesOrderDetail } from "../sales-order-detail";

export default async function SalesOrderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <SalesOrderDetail key={id} id={id} />;
}
