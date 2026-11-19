import type { ReactNode } from "react";

export interface CertificateProps {
  width?: number;
  height?: number;
  children?: ReactNode;
}

export function Certificate({ width = 1200, height = 850, children }: CertificateProps) {
  return (
    <div data-credify-certificate="" style={{ width, height }}>
      {children}
    </div>
  );
}
