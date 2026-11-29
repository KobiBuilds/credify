import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import {
  AppleWalletLogDto,
  RegisterAppleWalletDeviceDto,
  WalletPassService,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/wallet/apple/v1")
@UseGuards(AuthRateLimitGuard)
export class ApplePassWebServiceController {
  constructor(private readonly walletPassService: WalletPassService) {}

  @Post("devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier/:serialNumber")
  @AuthRateLimit({ bucket: "wallet:apple-ws:register", limit: 60, windowSeconds: 60 })
  async registerDevice(
    @Param("deviceLibraryIdentifier") deviceLibraryIdentifier: string,
    @Param("passTypeIdentifier") passTypeIdentifier: string,
    @Param("serialNumber") serialNumber: string,
    @Headers("authorization") authorizationHeader: string | undefined,
    @Body() dto: RegisterAppleWalletDeviceDto,
    @Res() res: Response,
  ): Promise<void> {
    const { created } = await this.walletPassService.registerAppleDevice({
      deviceLibraryIdentifier,
      passTypeIdentifier,
      serialNumber,
      authorizationHeader,
      pushToken: dto.pushToken,
    });

    res.status(created ? HttpStatus.CREATED : HttpStatus.OK).send();
  }

  @Delete("devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier/:serialNumber")
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit({ bucket: "wallet:apple-ws:unregister", limit: 60, windowSeconds: 60 })
  async unregisterDevice(
    @Param("deviceLibraryIdentifier") deviceLibraryIdentifier: string,
    @Param("passTypeIdentifier") passTypeIdentifier: string,
    @Param("serialNumber") serialNumber: string,
    @Headers("authorization") authorizationHeader: string | undefined,
  ): Promise<void> {
    await this.walletPassService.unregisterAppleDevice({
      deviceLibraryIdentifier,
      passTypeIdentifier,
      serialNumber,
      authorizationHeader,
    });
  }

  @Get("devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier")
  @AuthRateLimit({ bucket: "wallet:apple-ws:list", limit: 120, windowSeconds: 60 })
  async listUpdatedPasses(
    @Param("deviceLibraryIdentifier") deviceLibraryIdentifier: string,
    @Param("passTypeIdentifier") passTypeIdentifier: string,
    @Query("passesUpdatedSince") passesUpdatedSince: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.walletPassService.listUpdatedApplePasses({
      deviceLibraryIdentifier,
      passTypeIdentifier,
      passesUpdatedSince,
    });

    if (!result) {
      res.status(HttpStatus.NO_CONTENT).send();
      return;
    }

    res.setHeader("Cache-Control", "no-store");
    res.status(HttpStatus.OK).json(result);
  }

  @Get("passes/:passTypeIdentifier/:serialNumber")
  @AuthRateLimit({ bucket: "wallet:apple-ws:pass", limit: 60, windowSeconds: 60 })
  async getLatestPass(
    @Param("passTypeIdentifier") passTypeIdentifier: string,
    @Param("serialNumber") serialNumber: string,
    @Headers("authorization") authorizationHeader: string | undefined,
    @Headers("if-modified-since") ifModifiedSinceHeader: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.walletPassService.getLatestApplePass({
      passTypeIdentifier,
      serialNumber,
      authorizationHeader,
      ifModifiedSinceHeader,
    });

    res.setHeader("Last-Modified", result.updatedAt.toUTCString());
    res.setHeader("Cache-Control", "no-store");

    if (result.notModified) {
      res.status(HttpStatus.NOT_MODIFIED).send();
      return;
    }

    res.setHeader("Content-Type", "application/vnd.apple.pkpass");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(HttpStatus.OK).send(result.buffer);
  }

  @Post("log")
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit({ bucket: "wallet:apple-ws:log", limit: 30, windowSeconds: 60 })
  recordLogs(@Body() dto: AppleWalletLogDto): { ok: true } {
    this.walletPassService.recordAppleWalletDiagnostics(dto.logs);
    return { ok: true };
  }
}
