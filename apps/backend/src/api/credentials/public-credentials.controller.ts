import { Controller, Get, Headers, Param, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import {
  CredentialArtifactService,
  CredentialsService,
  type DownloadArtifactFormat,
} from "@credify/server";

@Controller("public/credentials")
export class PublicCredentialsController {
  constructor(
    private readonly credentialsService: CredentialsService,
    private readonly credentialArtifactService: CredentialArtifactService,
  ) {}

  @Get(":id/download")
  async downloadPublicCredential(
    @Param("id") id: string,
    @Query("format") format: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const resolvedFormat = (format?.trim().toLowerCase() || "pdf") as DownloadArtifactFormat;
    const artifact = await this.credentialArtifactService.loadPublicDownloadArtifact(
      id,
      resolvedFormat,
    );

    res
      .status(200)
      .setHeader("Content-Type", artifact.contentType)
      .setHeader("Content-Disposition", `attachment; filename="${artifact.fileName}"`)
      .setHeader("X-Content-Type-Options", "nosniff")
      .setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      )
      .send(artifact.body);
  }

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
