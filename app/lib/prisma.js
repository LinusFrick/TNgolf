import { PrismaClient } from '@prisma/client';

// En enda PrismaClient för hela appen. Varje ny klient öppnar en egen anslutningspool,
// vilket snabbt tömmer Supabase på anslutningar (och i dev skapas en ny vid varje hot reload).
const globalForPrisma = globalThis;

export const prisma = globalForPrisma.__prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__prisma = prisma;
}
