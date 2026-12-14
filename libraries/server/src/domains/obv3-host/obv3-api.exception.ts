import { HttpException, HttpStatus } from "@nestjs/common";
import type { Obv3ImsxStatusInfoDto } from "@credify/helpers";

export class Obv3ApiException extends HttpException {
  readonly statusInfo: Obv3ImsxStatusInfoDto;
  readonly wwwAuthenticate?: string;

  constructor(
    status: HttpStatus,
    description: string,
    options?: {
      codeMajor?: "failure" | "unsupported";
      severity?: "error" | "warning";
      minorCode?: string;
      minorFieldName?: string;
      wwwAuthenticate?: string;
    },
  ) {
    const statusInfo: Obv3ImsxStatusInfoDto = {
      imsx_codeMajor: options?.codeMajor ?? "failure",
      imsx_severity: options?.severity ?? "error",
      imsx_description: description,
      ...(options?.minorCode
        ? {
            imsx_codeMinor: {
              imsx_codeMinorField: [
                {
                  imsx_codeMinorFieldName: options.minorFieldName ?? "TargetEndSystem",
                  imsx_codeMinorFieldValue: options.minorCode,
                },
              ],
            },
          }
        : {}),
    };
    super(statusInfo, status);
    this.statusInfo = statusInfo;
    this.wwwAuthenticate = options?.wwwAuthenticate;
  }
}
