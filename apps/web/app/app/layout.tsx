import type { ReactNode } from "react";
import { PortalSession } from "./portal-session";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <PortalSession>{children}</PortalSession>;
}
