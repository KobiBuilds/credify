import { createHash, createPrivateKey, sign, verify, X509Certificate } from "node:crypto";

const OID_DATA = "1.2.840.113549.1.7.1";
const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_SIGNING_TIME = "1.2.840.113549.1.9.5";
const OID_SHA256 = "2.16.840.1.101.3.4.2.1";
const OID_RSA_ENCRYPTION = "1.2.840.113549.1.1.1";
const OID_ECDSA_WITH_SHA256 = "1.2.840.10045.4.3.2";

/**
 * Normalizes a PEM secret or certificate from environment variables:
 * supports literal multiline PEM, `\n`-escaped single-line PEM, or base64-encoded PEM.
 */
export function normalizePemEnvValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  const unescaped = trimmed
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .trim();
  if (unescaped.includes("-----BEGIN ")) {
    return unescaped;
  }
  const compact = unescaped.replace(/\s+/g, "");
  if (/^[A-Za-z0-9+/=]+$/.test(compact) && compact.length >= 32) {
    const decoded = Buffer.from(compact, "base64").toString("utf8").replace(/\r\n/g, "\n").trim();
    if (decoded.includes("-----BEGIN ")) {
      return decoded;
    }
  }
  return unescaped;
}

function encodeDerLength(length: number): Buffer {
  if (length < 0x80) {
    return Buffer.from([length]);
  }
  const octets: number[] = [];
  let rem = length;
  while (rem > 0) {
    octets.unshift(rem & 0xff);
    rem >>= 8;
  }
  return Buffer.from([0x80 | octets.length, ...octets]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeDerLength(content.length), content]);
}

function derSequence(items: readonly Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: readonly Buffer[]): Buffer {
  // DER SET OF requires elements sorted lexicographically by encoded bytes (X.690 §11.6)
  const sorted = [...items].sort((a, b) => Buffer.compare(a, b));
  return derTag(0x31, Buffer.concat(sorted));
}

function derIntegerSmall(value: number): Buffer {
  if (value < 0 || value > 127) {
    throw new Error(`Unsupported small DER integer: ${value}`);
  }
  return derTag(0x02, Buffer.from([value]));
}

function derOctetString(data: Buffer): Buffer {
  return derTag(0x04, data);
}

function derNull(): Buffer {
  return Buffer.from([0x05, 0x00]);
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map((segment) => Number.parseInt(segment, 10));
  if (parts.length < 2 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    throw new Error(`Invalid OID: ${oid}`);
  }
  const bytes: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i]!;
    if (val === 0) {
      bytes.push(0);
      continue;
    }
    const encoded: number[] = [];
    while (val > 0) {
      encoded.unshift(val & 0x7f);
      val >>= 7;
    }
    for (let j = 0; j < encoded.length - 1; j += 1) {
      encoded[j] = encoded[j]! | 0x80;
    }
    bytes.push(...encoded);
  }
  return derTag(0x06, Buffer.from(bytes));
}

function derUtcTime(date: Date): Buffer {
  const yy = String(date.getUTCFullYear() % 100).padStart(2, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
}

interface DerNode {
  tag: number;
  headerLength: number;
  contentLength: number;
  totalLength: number;
  raw: Buffer;
  content: Buffer;
}

function readDerNode(buf: Buffer, offset = 0): DerNode {
  if (offset >= buf.length) {
    throw new Error("Unexpected end of DER buffer.");
  }
  const tag = buf[offset]!;
  if (offset + 1 >= buf.length) {
    throw new Error("Truncated DER length.");
  }
  const firstLen = buf[offset + 1]!;
  let contentLength: number;
  let headerLength: number;
  if ((firstLen & 0x80) === 0) {
    contentLength = firstLen;
    headerLength = 2;
  } else {
    const count = firstLen & 0x7f;
    if (count === 0 || count > 4 || offset + 2 + count > buf.length) {
      throw new Error("Invalid or indefinite DER length.");
    }
    contentLength = 0;
    for (let i = 0; i < count; i += 1) {
      contentLength = (contentLength << 8) | buf[offset + 2 + i]!;
    }
    headerLength = 2 + count;
  }

  const totalLength = headerLength + contentLength;
  if (offset + totalLength > buf.length) {
    throw new Error("DER element exceeds buffer bounds.");
  }

  return {
    tag,
    headerLength,
    contentLength,
    totalLength,
    raw: buf.subarray(offset, offset + totalLength),
    content: buf.subarray(offset + headerLength, offset + totalLength),
  };
}

function readDerChildren(content: Buffer): DerNode[] {
  const children: DerNode[] = [];
  let pos = 0;
  while (pos < content.length) {
    const child = readDerNode(content, pos);
    children.push(child);
    pos += child.totalLength;
  }
  return children;
}

function extractIssuerAndSerialFromCertDer(certDer: Buffer): {
  issuerRaw: Buffer;
  serialNumberRaw: Buffer;
} {
  const certSeq = readDerNode(certDer, 0);
  if (certSeq.tag !== 0x30) {
    throw new Error("X.509 certificate must start with DER SEQUENCE.");
  }
  const certChildren = readDerChildren(certSeq.content);
  const tbsCert = certChildren[0];
  if (!tbsCert || tbsCert.tag !== 0x30) {
    throw new Error("X.509 tbsCertificate SEQUENCE missing.");
  }
  const tbsChildren = readDerChildren(tbsCert.content);

  // X.509 v3 certificates begin with [0] EXPLICIT version (tag 0xA0); v1 omits it.
  let idx = 0;
  if (tbsChildren[0]?.tag === 0xa0) {
    idx = 1;
  }

  const serialNumberNode = tbsChildren[idx];
  const issuerNode = tbsChildren[idx + 2];
  if (!serialNumberNode || serialNumberNode.tag !== 0x02) {
    throw new Error("X.509 serialNumber INTEGER missing.");
  }
  if (!issuerNode || issuerNode.tag !== 0x30) {
    throw new Error("X.509 issuer Name SEQUENCE missing.");
  }

  return {
    serialNumberRaw: serialNumberNode.raw,
    issuerRaw: issuerNode.raw,
  };
}

export interface DetachedPkcs7SignInput {
  manifestBytes: Buffer;
  signerCertPem: string;
  signerKeyPem: string;
  wwdrCertPem: string;
  signingTime?: Date;
}

/**
 * Produces a DER-encoded RFC 5652 / PKCS#7 CMS `SignedData` detached signature
 * compatible with Apple PassKit `.pkpass` verification using pure TypeScript + `node:crypto`
 * (zero `openssl` subprocesses, CONSTITUTION.md Laws #6 & #9).
 */
export function createDetachedPkcs7Signature(input: DetachedPkcs7SignInput): Buffer {
  const signerCert = new X509Certificate(normalizePemEnvValue(input.signerCertPem));
  const wwdrCert = new X509Certificate(normalizePemEnvValue(input.wwdrCertPem));
  const privateKey = createPrivateKey(normalizePemEnvValue(input.signerKeyPem));

  const signerCertDer = Buffer.from(signerCert.raw);
  const wwdrCertDer = Buffer.from(wwdrCert.raw);
  const { issuerRaw, serialNumberRaw } = extractIssuerAndSerialFromCertDer(signerCertDer);

  const manifestSha256 = createHash("sha256").update(input.manifestBytes).digest();
  const signingDate = input.signingTime ?? new Date();

  const attrContentType = derSequence([derOid(OID_CONTENT_TYPE), derSet([derOid(OID_DATA)])]);
  const attrSigningTime = derSequence([
    derOid(OID_SIGNING_TIME),
    derSet([derUtcTime(signingDate)]),
  ]);
  const attrMessageDigest = derSequence([
    derOid(OID_MESSAGE_DIGEST),
    derSet([derOctetString(manifestSha256)]),
  ]);

  const sortedAttrs = [attrContentType, attrSigningTime, attrMessageDigest].sort((a, b) =>
    Buffer.compare(a, b),
  );
  const signedAttrsContent = Buffer.concat(sortedAttrs);

  // RFC 5652 §5.4: digest & sign the DER SET OF encoding (tag 0x31), encode in SignerInfo with [0] IMPLICIT (tag 0xA0)
  const signedAttrsForSigning = derTag(0x31, signedAttrsContent);
  const signedAttrsImplicit = derTag(0xa0, signedAttrsContent);

  const keyType = privateKey.asymmetricKeyType;
  let signatureAlgId: Buffer;
  if (keyType === "rsa" || keyType === "rsa-pss") {
    signatureAlgId = derSequence([derOid(OID_RSA_ENCRYPTION), derNull()]);
  } else if (keyType === "ec") {
    signatureAlgId = derSequence([derOid(OID_ECDSA_WITH_SHA256)]);
  } else {
    throw new Error(`Unsupported Apple Wallet signing key type: ${String(keyType)}`);
  }

  const signatureBytes = sign("sha256", signedAttrsForSigning, privateKey);

  const digestAlgSha256 = derSequence([derOid(OID_SHA256), derNull()]);
  const issuerAndSerial = derSequence([issuerRaw, serialNumberRaw]);

  const signerInfo = derSequence([
    derIntegerSmall(1),
    issuerAndSerial,
    digestAlgSha256,
    signedAttrsImplicit,
    signatureAlgId,
    derOctetString(signatureBytes),
  ]);

  const encapContentInfo = derSequence([derOid(OID_DATA)]);
  const certificatesImplicit = derTag(0xa0, Buffer.concat([signerCertDer, wwdrCertDer]));

  const signedData = derSequence([
    derIntegerSmall(1),
    derSet([digestAlgSha256]),
    encapContentInfo,
    certificatesImplicit,
    derSet([signerInfo]),
  ]);

  const contentInfo = derSequence([derOid(OID_SIGNED_DATA), derTag(0xa0, signedData)]);
  return contentInfo;
}

export interface VerifiedPkcs7Result {
  valid: boolean;
  certificateCount: number;
  signerSubject: string;
  wwdrIncluded: boolean;
}

/**
 * Cryptographically verifies a DER-encoded PKCS#7 detached signature against `manifestBytes`
 * using `node:crypto` (validates CMS structure, embedded certs, SHA-256 `messageDigest`, and RSA/ECDSA signature).
 */
export function verifyDetachedPkcs7Signature(
  manifestBytes: Buffer,
  signatureDer: Buffer,
  expectedWwdrCertPem?: string,
): VerifiedPkcs7Result {
  const contentInfo = readDerNode(signatureDer, 0);
  if (contentInfo.tag !== 0x30) {
    return { valid: false, certificateCount: 0, signerSubject: "", wwdrIncluded: false };
  }
  const ciChildren = readDerChildren(contentInfo.content);
  const signedDataOid = derOid(OID_SIGNED_DATA);
  if (!ciChildren[0] || !ciChildren[0].raw.equals(signedDataOid)) {
    return { valid: false, certificateCount: 0, signerSubject: "", wwdrIncluded: false };
  }
  const explicitSignedData = ciChildren[1];
  if (!explicitSignedData || explicitSignedData.tag !== 0xa0) {
    return { valid: false, certificateCount: 0, signerSubject: "", wwdrIncluded: false };
  }

  const signedData = readDerNode(explicitSignedData.content, 0);
  const sdChildren = readDerChildren(signedData.content);
  const certsNode = sdChildren.find((node) => node.tag === 0xa0);
  const signerInfosNode = sdChildren[sdChildren.length - 1];
  if (!certsNode || !signerInfosNode || signerInfosNode.tag !== 0x31) {
    return { valid: false, certificateCount: 0, signerSubject: "", wwdrIncluded: false };
  }

  const certNodes = readDerChildren(certsNode.content);
  const certs = certNodes.map((n) => new X509Certificate(n.raw));
  if (certs.length === 0) {
    return { valid: false, certificateCount: 0, signerSubject: "", wwdrIncluded: false };
  }

  const signerCert = certs[0]!;
  let wwdrIncluded = certs.length >= 2;
  if (expectedWwdrCertPem) {
    const expectedWwdr = new X509Certificate(normalizePemEnvValue(expectedWwdrCertPem));
    wwdrIncluded = certs.some((cert) => cert.fingerprint256 === expectedWwdr.fingerprint256);
  }

  const signerInfoNodes = readDerChildren(signerInfosNode.content);
  const signerInfo = signerInfoNodes[0];
  if (!signerInfo || signerInfo.tag !== 0x30) {
    return {
      valid: false,
      certificateCount: certs.length,
      signerSubject: signerCert.subject,
      wwdrIncluded,
    };
  }

  const siChildren = readDerChildren(signerInfo.content);
  const signedAttrsNode = siChildren.find((n) => n.tag === 0xa0);
  const signatureOctets = siChildren[siChildren.length - 1];
  if (!signedAttrsNode || !signatureOctets || signatureOctets.tag !== 0x04) {
    return {
      valid: false,
      certificateCount: certs.length,
      signerSubject: signerCert.subject,
      wwdrIncluded,
    };
  }

  // Verify messageDigest attribute equals SHA-256(manifestBytes)
  const expectedDigest = createHash("sha256").update(manifestBytes).digest();
  const messageDigestOid = derOid(OID_MESSAGE_DIGEST);
  let digestMatched = false;
  for (const attrNode of readDerChildren(signedAttrsNode.content)) {
    const attrParts = readDerChildren(attrNode.content);
    if (attrParts[0]?.raw.equals(messageDigestOid) && attrParts[1]?.tag === 0x31) {
      const valueNodes = readDerChildren(attrParts[1].content);
      if (valueNodes[0]?.tag === 0x04 && valueNodes[0].content.equals(expectedDigest)) {
        digestMatched = true;
      }
    }
  }
  if (!digestMatched) {
    return {
      valid: false,
      certificateCount: certs.length,
      signerSubject: signerCert.subject,
      wwdrIncluded,
    };
  }

  // Re-tag [0] IMPLICIT signedAttrs as SET OF (0x31) and cryptographically verify signature
  const signedAttrsAsSet = derTag(0x31, signedAttrsNode.content);
  const signatureValid = verify(
    "sha256",
    signedAttrsAsSet,
    signerCert.publicKey,
    signatureOctets.content,
  );

  return {
    valid: signatureValid,
    certificateCount: certs.length,
    signerSubject: signerCert.subject,
    wwdrIncluded,
  };
}
