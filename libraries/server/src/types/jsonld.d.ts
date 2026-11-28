declare module "jsonld" {
  export interface JsonLdRemoteDocument {
    contextUrl: string | null;
    documentUrl: string;
    document: Record<string, unknown>;
  }

  export type JsonLdDocumentLoader = (url: string) => Promise<JsonLdRemoteDocument>;

  export interface ToRdfOptions {
    documentLoader?: JsonLdDocumentLoader;
    format?: string;
  }

  const jsonld: {
    toRDF(document: Record<string, unknown>, options?: ToRdfOptions): Promise<string>;
  };

  export default jsonld;
}

declare module "rdf-canonize" {
  export interface CanonizeOptions {
    algorithm: "RDFC-1.0" | "URDNA2015";
    inputFormat?: string;
    format?: string;
  }

  export function canonize(dataset: string, options: CanonizeOptions): Promise<string>;
}
