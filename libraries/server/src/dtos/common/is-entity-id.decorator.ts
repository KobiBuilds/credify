import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from "class-validator";
import { isPrefixedId, type EntityIdPrefix } from "@credify/helpers";

export function IsEntityId(
  prefix: EntityIdPrefix,
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      name: "isEntityId",
      target: target.constructor,
      propertyName: String(propertyName),
      constraints: [prefix],
      options: {
        message: `${String(propertyName)} must be a valid ${prefix}_* entity ID.`,
        ...validationOptions,
      },
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          const expectedPrefix = args.constraints[0] as EntityIdPrefix;
          return typeof value === "string" && isPrefixedId(value, expectedPrefix);
        },
      },
    });
  };
}
