import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { appearanceCookie, readAppearance } from "./appearance";
import "./styles.css";
import { AppearanceProvider } from "./theme";

export const metadata: Metadata = {
  title: "InvoNext",
  description: "Inventory, orders and integrations.",
  icons: { icon: "data:," },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  const appearance = readAppearance(
    (await cookies()).get(appearanceCookie)?.value,
  );
  return (
    <html lang="en" data-theme={appearance}>
      <body>
        <AppearanceProvider initialAppearance={appearance}>
          {children}
        </AppearanceProvider>
      </body>
    </html>
  );
}
