import type { ReactNode } from "react";
import { PublicHostShell } from "../../components/public-host-shell";

export default async function PortalLayout({ children }: { children: ReactNode }) {
  return <PublicHostShell showStaticFooter={false}>{children}</PublicHostShell>;
}
