import { applyDecorators, Body, Injectable, PipeTransform, Query } from '@nestjs/common';
import { ApiBody, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { z } from 'zod';
import { Errors } from './app-error';

/** Validates and transforms input with a shared Zod schema (DEVELOPMENT_STANDARDS.md §4). */
@Injectable()
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;
    throw Errors.validation(
      result.error.issues.map((i) => ({
        field: i.path.join('.') || '(body)',
        code: i.code,
        message: i.message,
      })),
    );
  }
}

/** JSON Schema (2020-12, as used by OpenAPI 3.1) for a Zod schema. */
export function jsonSchemaOf(schema: z.ZodType, io: 'input' | 'output'): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io, unrepresentable: 'any', target: 'draft-2020-12' }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return json;
}

export const ZBody = (schema: z.ZodType) => Body(new ZodValidationPipe(schema));
export const ZQuery = (schema: z.ZodType) => Query(new ZodValidationPipe(schema));

interface ApiContract {
  summary?: string;
  body?: z.ZodType;
  query?: z.ZodObject;
  response?: z.ZodType;
  status?: number;
}

/** Documents request/response schemas in OpenAPI from the same Zod contracts used for validation. */
export function ApiContract(c: ApiContract): MethodDecorator {
  const decorators: MethodDecorator[] = [];
  if (c.body) decorators.push(ApiBody({ schema: jsonSchemaOf(c.body, 'input') as never }));
  if (c.query) {
    for (const [name, field] of Object.entries(c.query.shape)) {
      const fieldSchema = field as z.ZodType;
      const optional = fieldSchema.safeParse(undefined).success;
      decorators.push(
        ApiQuery({ name, required: !optional, schema: jsonSchemaOf(fieldSchema, 'input') as never }),
      );
    }
  }
  decorators.push(
    ApiResponse({
      status: c.status ?? 200,
      description: c.summary ?? 'Success',
      ...(c.response ? { schema: jsonSchemaOf(c.response, 'output') as never } : {}),
    }),
  );
  return applyDecorators(...decorators);
}
