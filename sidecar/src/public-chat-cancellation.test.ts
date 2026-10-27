import { test, expect } from 'bun:test';
import { Hono } from 'hono';
import type { Pool } from 'mysql2/promise';
import { publicChatCancellationRoute } from './public-chat-cancellation.ts';
import { createSidecarAuthMiddleware } from './security.ts';

test('cancellation is authenticated, UUID-scoped, idempotent and cannot acknowledge delivery', async () => {
  const old='11111111-1111-4111-8111-111111111111', fresh='22222222-2222-4222-8222-222222222222';
  const slots=new Set([old]); const writes: string[]=[];
  const db={execute:async(sql:string,args:unknown[])=>{
    writes.push(sql); slots.delete(args[0] as string); return [{affectedRows:1},[]];
  }} as unknown as Pick<Pool,'execute'>;
  const app=new Hono().use('*',createSidecarAuthMiddleware('test-internal-token'));
  app.route('/playerbot',publicChatCancellationRoute(()=>db));
  const send=(id:string,authorized=true)=>app.request('/playerbot/chat-cancel',{method:'POST',
    headers:{'Content-Type':'application/json',...(authorized?{Authorization:'Bearer test-internal-token'}:{})},
    body:JSON.stringify({delivery_id:id})});
  expect((await send(old,false)).status).toBe(401);
  expect((await send('not-a-uuid')).status).toBe(400);
  expect(writes).toHaveLength(0);
  expect((await send(old)).status).toBe(200);
  expect(slots.has(old)).toBe(false);
  slots.add(fresh);
  expect((await send(old)).status).toBe(200);
  expect(slots.has(fresh)).toBe(true);
  expect(writes).toEqual(Array(2).fill('DELETE FROM soul_public_chat_delivery WHERE delivery_id=?'));
});
