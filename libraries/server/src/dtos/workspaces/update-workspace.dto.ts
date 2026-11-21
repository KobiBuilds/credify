import { IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import { SLUG_REGEX } from "../organizations/create-org.dto.js";

export class UpdateWorkspaceDto {
  @IsOptional()
  @IsString({ message: "Workspace name must be a string." })
  @MinLength(1, { message: "Workspace name must not be empty." })
  @MaxLength(120, { message: "Workspace name must be at most 120 characters." })
  name?: string;

  @IsOptional()
  @IsString({ message: "Workspace slug must be a string." })
  @Matches(SLUG_REGEX, {
    message:
      "Slug must be 3 to 63 lowercase alphanumeric characters or hyphens, starting and ending with an alphanumeric character.",
  })
  slug?: string;
}
