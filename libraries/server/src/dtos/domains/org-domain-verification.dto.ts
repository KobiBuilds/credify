import { IsString, MaxLength, MinLength } from "class-validator";

export class InitOrgDomainVerificationDto {
  @IsString({ message: "domain must be a string." })
  @MinLength(3, { message: "domain must be a valid hostname." })
  @MaxLength(253, { message: "domain must be at most 253 characters." })
  domain!: string;
}
