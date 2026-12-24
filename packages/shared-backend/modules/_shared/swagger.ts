import { z } from 'zod';

type JsonSchema = Record<string, unknown>;

export const okResponseSchema = {} as JsonSchema;

export const idParamsSchema = {
  type: 'object',
  required: ['id'],
  properties: {
    id: { type: 'string', format: 'uuid' },
  },
} satisfies JsonSchema;

export const authSecurity = [{ bearerAuth: [] }] as const;

/**
 * Zod schema'yı Fastify/ajv'nin anlayacağı JSON Schema'ya çevirir.
 * Önceden sadece cast yapıyordu — Fastify schema build patliyordu.
 */
export function fromZodSchema(schema: z.ZodType, _name: string): JsonSchema {
  const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema, { target: 'draft-7', io: 'input', unrepresentable: 'any' });
  return jsonSchema;
}
