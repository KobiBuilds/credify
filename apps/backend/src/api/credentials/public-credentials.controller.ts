import { Controller, Get, Headers, Param, Res } from "@nestjs/common";
import type { Response } from "express";
import { CredentialsService } from "@credify/server";

@Controller("public/credentials")
export class PublicCredentialsController {
  constructor(private readonly credentialsService: CredentialsService) {}

  @Get(":id")
  async getPublicCredential(
    @Param("id") id: string,
    @Headers("accept") accept: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const credential = await this.credentialsService.getPublicCredential(id);
    const wantsJsonLd =
      typeof accept === "string" &&
      (accept.includes("application/vc+ld+json") || accept.includes("application/ld+json"));

    if (wantsJsonLd) {
      res
        .status(200)
        .setHeader("Content-Type", "application/vc+ld+json; charset=utf-8")
        .send(JSON.stringify(credential.signedPayloadJson));
      return;
    }

    res.status(200).json({ credential });
  }
}
