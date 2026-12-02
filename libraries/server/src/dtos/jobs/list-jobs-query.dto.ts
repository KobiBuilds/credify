import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import {
  ALL_ASYNC_JOB_STATUSES,
  ALL_ASYNC_JOB_TYPES,
  type AsyncJobStatusValue,
  type AsyncJobTypeValue,
} from "@credify/helpers";

export class ListJobsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsIn(ALL_ASYNC_JOB_TYPES)
  type?: AsyncJobTypeValue;

  @IsOptional()
  @IsIn(ALL_ASYNC_JOB_STATUSES)
  status?: AsyncJobStatusValue;

  @IsOptional()
  @IsIn(["true", "false"])
  isTest?: "true" | "false";

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}
