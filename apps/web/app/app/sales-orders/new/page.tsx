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
      <header className="workspace-heading">
        <div>
          <Link href="/app/sales-orders">Back to sales orders</Link>
          <h1>New sales order</h1>
        </div>
      </header>
      {canChangeSalesOrders(session.role) ? (
        <div className="workspace-panel">
          <SalesForm
            onSaved={(order) =>
              router.replace(
                `/app/sales-orders/${encodeURIComponent(order.id)}`,
              )
            }
            onClose={() => router.replace("/app/sales-orders")}
          />
        </div>
      ) : (
        <>
          <p role="alert">You do not have permission to create sales orders.</p>
        </>
      )}
    </>
  );
}
