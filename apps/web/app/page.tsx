import Link from "next/link";
import { ServiceHealth } from "./service-health";

export default function Home() {
  return (
    <main>
      <header>
        <h1>InvoNext</h1>
        <p>Inventory, orders and integrations</p>
        <Link href="/sign-in">Sign in</Link>
      </header>
      <ServiceHealth />
    </main>
  );
}
