import type { ReactNode } from "react";
import { PublicHostShell } from "../../components/public-host-shell";

export default async function PublicLayout({ children }: { children: ReactNode }) {
  return <PublicHostShell showStaticFooter={true}>{children}</PublicHostShell>;
}
