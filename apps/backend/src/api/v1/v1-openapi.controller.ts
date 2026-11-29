import { Controller, Get, NotFoundException, UseInterceptors } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import {
  getCachedV1OpenApiDocument,
  type CredifyOpenApiDocument,
} from "../../openapi/v1-openapi.builder.js";

@ApiTags("Meta")
@Controller("v1/openapi.json")
@UseInterceptors(CredifyVersionInterceptor)
export class V1OpenApiController {
  @Get()
  @ApiOperation({ summary: "Retrieve the OpenAPI 3.1 specification for /api/v1/*" })
  getSpec(): CredifyOpenApiDocument {
    const doc = getCachedV1OpenApiDocument();
    if (!doc) {
      throw new NotFoundException("OpenAPI specification has not been initialized.");
    }
    return doc;
  }
}
