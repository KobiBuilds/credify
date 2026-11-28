import { IsObject } from "class-validator";

export class VerifyCredentialDto {
  @IsObject({ message: "credential must be a JSON object." })
  credential!: Record<string, unknown>;
}
