import { IsIn, IsOptional, IsString, Matches } from "class-validator";
import type { SigningKeyAlgorithm } from "@credify/helpers";

export const KEY_FRAGMENT_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export class RotateOrgKeyDto {
  @IsOptional()
  @IsString({ message: "keyFragment must be a string." })
  @Matches(KEY_FRAGMENT_REGEX, {
    message: "keyFragment must match /^[a-zA-Z0-9_-]{1,64}$/.",
  })
  keyFragment?: string;

  @IsOptional()
  @IsIn(["Ed25519", "P-256"], { message: 'algorithm must be either "Ed25519" or "P-256".' })
  algorithm?: SigningKeyAlgorithm;
}
