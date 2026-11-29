import { IsString, MaxLength, MinLength } from "class-validator";

export class CreateCustomDomainDto {
  @IsString({ message: "hostname must be a string." })
  @MinLength(3, { message: "hostname must be at least 3 characters." })
  @MaxLength(253, { message: "hostname must be at most 253 characters." })
  hostname!: string;
}
