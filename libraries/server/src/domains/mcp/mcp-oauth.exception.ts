import { HttpException, HttpStatus } from "@nestjs/common";

export class McpOAuthProtocolException extends HttpException {
  readonly oauthError: string;
  readonly errorDescription: string;
  readonly wwwAuthenticate?: string;

  constructor(
    oauthError: string,
    errorDescription: string,
    status: number = HttpStatus.BAD_REQUEST,
    wwwAuthenticate?: string,
  ) {
    super(
      {
        error: oauthError,
        error_description: errorDescription,
      },
      status,
    );
    this.oauthError = oauthError;
    this.errorDescription = errorDescription;
    this.wwwAuthenticate = wwwAuthenticate;
  }
}
