import { BadRequestException, Injectable, type PipeTransform } from "@nestjs/common";
import { isPrefixedId, type EntityIdPrefix } from "@credify/helpers";

@Injectable()
export class ParseEntityIdPipe implements PipeTransform<string, string> {
  constructor(private readonly prefix: EntityIdPrefix) {}

  transform(value: string): string {
    if (typeof value !== "string" || !isPrefixedId(value, this.prefix)) {
      throw new BadRequestException({
        code: "INVALID_ENTITY_ID",
        message: `Path parameter must be a valid ${this.prefix}_* entity ID.`,
      });
    }
    return value;
  }
}
