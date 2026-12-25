import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { Pool } from 'mysql2/promise';

// Mounted behind the same internal authentication as delivery acknowledgement.
// Delete only this opaque reservation: duplicate/late cancellation cannot
// release a newer speaker's slot or fabricate a successful public message.
export function publicChatCancellationRoute(database: () => Pick<Pool, 'execute'>) {
  return new Hono().post('/chat-cancel', zValidator('json', z.object({
    delivery_id: z.string().uuid(),
  })), async c => {
    const { delivery_id } = c.req.valid('json');
    await database().execute('DELETE FROM soul_public_chat_delivery WHERE delivery_id=?', [delivery_id]);
    return c.json({ ok: true });
  });
}
