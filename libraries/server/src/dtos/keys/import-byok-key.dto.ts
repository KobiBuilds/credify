import { IsBoolean, IsIn, IsObject, IsOptional, IsString, Matches } from "class-validator";
import type { SigningKeyAlgorithm } from "@credify/helpers";
import { KEY_FRAGMENT_REGEX } from "./rotate-org-key.dto.js";

export class ImportByokKeyDto {
  @IsIn(["jwk", "pem"], { message: 'format must be either "jwk" or "pem".' })
  format!: "jwk" | "pem";

  @IsOptional()
  @IsIn(["Ed25519", "P-256"], { message: 'algorithm must be either "Ed25519" or "P-256".' })
  algorithm?: SigningKeyAlgorithm;

  @IsOptional()
  @IsObject({ message: "privateKeyJwk must be a valid JWK object." })
  privateKeyJwk?: Record<string, unknown>;

  @IsOptional()
  @IsString({ message: "privateKeyPem must be a PKCS#8 PEM string." })
  privateKeyPem?: string;

  @IsOptional()
  @IsString({ message: "keyFragment must be a string." })
  @Matches(KEY_FRAGMENT_REGEX, {
    message: "keyFragment must match /^[a-zA-Z0-9_-]{1,64}$/.",
  })
  keyFragment?: string;

  @IsOptional()
  @IsBoolean({ message: "activateImmediately must be a boolean." })
  activateImmediately?: boolean;
}
