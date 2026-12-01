"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useWorkspace } from "../../portal-session";
import { canChangeSalesOrders } from "../sales-data";
import { SalesForm } from "../sales-form";

export default function NewSalesOrderPage() {
  const router = useRouter();
  const { session } = useWorkspace();

  return (
    <>
      <h1>New sales order</h1>
      {canChangeSalesOrders(session.role) ? (
        <SalesForm
          onSaved={(order) =>
            router.replace(`/app/sales-orders/${encodeURIComponent(order.id)}`)
          }
          onClose={() => router.replace("/app/sales-orders")}
        />
      ) : (
        <>
          <p role="alert">You do not have permission to create sales orders.</p>
          <Link href="/app/sales-orders">Back to sales orders</Link>
        </>
      )}
    </>
  );
}
