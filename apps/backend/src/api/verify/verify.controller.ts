import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { VerificationResultDto } from "@credify/helpers";
import { VerifierService, VerifyCredentialDto, VerifyFileBodyDto } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

const MAX_VERIFY_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

@Controller("verify")
export class VerifyController {
  constructor(private readonly verifierService: VerifierService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public-verify-json", limit: 60, windowSeconds: 60 })
  async verifyJson(@Body() dto: VerifyCredentialDto): Promise<VerificationResultDto> {
    return this.verifierService.verifyCredential(dto.credential, {
      ...(dto.skipRefresh !== undefined ? { skipRefresh: dto.skipRefresh } : {}),
      ...(dto.recipientIdentifier ? { recipientIdentifier: dto.recipientIdentifier } : {}),
      ...(dto.recipientIdentifierType
        ? { recipientIdentifierType: dto.recipientIdentifierType }
        : {}),
    });
  }

  @Post("file")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public-verify-file", limit: 30, windowSeconds: 60 })
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: MAX_VERIFY_FILE_BYTES },
    }),
  )
  async verifyFile(
    @UploadedFile() file?: Express.Multer.File,
    @Body() body?: VerifyFileBodyDto,
  ): Promise<VerificationResultDto> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Multipart form field "file" is required.');
    }
    return this.verifierService.verifyBakedFile(file.buffer, file.mimetype, {
      ...(body?.skipRefresh !== undefined ? { skipRefresh: body.skipRefresh === "true" } : {}),
      ...(body?.recipientIdentifier ? { recipientIdentifier: body.recipientIdentifier } : {}),
      ...(body?.recipientIdentifierType
        ? { recipientIdentifierType: body.recipientIdentifierType }
        : {}),
    });
  }
}
