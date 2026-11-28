import { ServiceHealth } from "./service-health";

export default function Home() {
  return (
    <main>
      <header>
        <h1>InvoNext</h1>
        <p>Inventory, orders and integrations</p>
      </header>
      <ServiceHealth />
    </main>
  );
}
