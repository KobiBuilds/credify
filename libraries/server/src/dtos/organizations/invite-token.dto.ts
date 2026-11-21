import { IsNotEmpty, IsString } from "class-validator";

export class InviteTokenDto {
  @IsString({ message: "Invite token must be a string." })
  @IsNotEmpty({ message: "Invite token is required." })
  token!: string;
}
