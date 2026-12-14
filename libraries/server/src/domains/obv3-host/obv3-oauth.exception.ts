import { HttpException, HttpStatus } from "@nestjs/common";

export type Obv3OAuthErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "unauthorized_client"
  | "unsupported_grant_type"
  | "unsupported_response_type"
  | "invalid_scope"
  | "access_denied"
  | "invalid_client_metadata"
  | "invalid_redirect_uri"
  | "unsupported_token_type"
  | "server_error";

export class Obv3OAuthProtocolException extends HttpException {
  readonly oauthError: Obv3OAuthErrorCode;
  readonly oauthDescription: string;
  readonly requireBasicChallenge: boolean;

  constructor(
    error: Obv3OAuthErrorCode,
    description: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
    requireBasicChallenge = false,
  ) {
    super(
      {
        error,
        error_description: description,
      },
      status,
    );
    this.oauthError = error;
    this.oauthDescription = description;
    this.requireBasicChallenge = requireBasicChallenge;
  }
}
