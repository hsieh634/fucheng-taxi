import { z, type ZodTypeAny } from 'zod';
import { badRequest } from './errors.js';

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const first = r.error.issues[0];
    const where = first?.path.length ? `（${first.path.join('.')}）` : '';
    throw badRequest(`資料格式不正確${where}：${first?.message ?? ''}`, 'validation');
  }
  return r.data;
}

export const idParam = z.object({ id: z.coerce.number().int().positive() });

export const placeSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  address: z.string().trim().min(1).max(200),
});

export const paymentSchema = z.enum(['cash', 'card', 'line_pay', 'jko']);
